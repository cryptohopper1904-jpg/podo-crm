/**
 * Kindprozess für aufblaehung.test.ts: baut eine kleine, bösartige Excel-Datei und liest sie wie der Import.
 * Eigener Prozess mit begrenztem Speicher, weil der Fehler sonst den ganzen Testlauf beendet. Nur erfundene Daten.
 */
import JSZip from "jszip";
import { xlsxPrecheck } from "../uebernahme/detect";
import { buildZip } from "../uebernahme/zip";
import { parseWorkbook } from "./parse";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const HEAD = `<row r="1">${cell("A1", "ID")}${cell("B1", "Name")}${cell("C1", "Vorname")}</row>`;
const PERSON = `<row r="2"><c r="A2"><v>1</v></c>${cell("B2", "Musterfrau")}${cell("C2", "Erika")}</row>`;

type Parts = { before?: string; rows?: string; after?: string; workbook?: string; styles?: string; strings?: string; sheetRels?: string; extra?: Record<string, string> };

const many = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("");

const CASES: Record<string, () => Parts> = {
  normal: () => ({}),
  mergeCells: () => ({ after: `<mergeCells count="1"><mergeCell ref="A3:XFD5000"/></mergeCells>` }),
  "mergeCells-viele": () => ({ after: `<mergeCells>${many(200, (i) => `<mergeCell ref="A${3 + i * 5000}:XFD${5002 + i * 5000}"/>`)}</mergeCells>` }),
  // vorhandene, breite Zeilen und ein Verbund über alles: Obergrenze greift
  "mergeCells-gefuellt": () => ({
    rows: many(5000, (i) => `<row r="${i + 3}">${cell(`SF${i + 3}`, "x")}</row>`),
    after: `<mergeCells>${many(50, () => `<mergeCell ref="A1:XFD1048576"/>`)}</mergeCells>`,
  }),
  // viele kleine Verbünde und viele Zeilen: darf nicht je Verbund alle Zeilen durchsuchen
  "mergeCells-kleine": () => ({
    rows: many(50_000, (i) => `<row r="${i + 3}">${cell(`B${i + 3}`, "Muster")}</row>`),
    after: `<mergeCells>${many(50_000, (i) => `<mergeCell ref="C${i + 3}:D${i + 3}"/>`)}</mergeCells>`,
  }),
  // Verbünde rechts der Tabelle: keine Zelle zu füllen, trotzdem dürfen nicht je Bereich alle Zeilen durchlaufen werden
  "mergeCells-rechts": () => ({ rows: many(90_000, (i) => `<row r="${i + 3}"/>`), after: `<mergeCells>${`<mergeCell ref="Z1:Z99999"/>`.repeat(50_000)}</mergeCells>` }),
  "mergeCells-anzahl": () => ({ rows: many(90_000, (i) => `<row r="${i + 3}"/>`), after: `<mergeCells>${`<mergeCell ref="Z1:Z99999"/>`.repeat(600_000)}</mergeCells>` }),
  "mergeCells-verdreht": () => ({ rows: many(90_000, (i) => `<row r="${i + 3}"/>`), after: `<mergeCells>${`<mergeCell ref="C1:A99999"/>`.repeat(50_000)}</mergeCells>` }),
  // eine Spalte, überlappende Bereiche: jede besuchte Zeile zählt
  "mergeCells-einspaltig": () => ({ rows: many(90_000, (i) => `<row r="${i + 3}"/>`), after: `<mergeCells>${`<mergeCell ref="A1:A99999"/>`.repeat(50_000)}</mergeCells>` }),
  "mergeCells-ueberlappend": () => ({ rows: many(90_000, (i) => `<row r="${i + 3}"/>`), after: `<mergeCells>${many(50_000, (i) => `<mergeCell ref="A${i + 1}:B99999"/>`)}</mergeCells>` }),
  // nur die oberste Zeile vorhanden: Bereich je Zeile einmal
  "mergeCells-eine-zeile": () => ({ after: `<mergeCells>${`<mergeCell ref="A2:A2"/>`.repeat(99_000)}</mergeCells>` }),
  // nur die Spalte ganz rechts: exceljs legt je Zeile 16.384 Plätze an
  "spalte-xfd": () => ({ rows: many(50_000, (i) => `<row r="${i + 3}"><c r="XFD${i + 3}"><v>1</v></c></row>`) }),
  "viele-zeilen": () => ({ rows: many(500_000, (i) => `<row r="${i + 3}"/>`) }),
  "viele-zellen": () => ({ rows: many(900, (i) => `<row r="${i + 3}">${many(1200, () => `<c r="A${i + 3}"><v>1</v></c>`)}</row>`) }),
  "leere-zellen": () => ({ rows: `<row r="3">${`<c r="A3"/>`.repeat(2_200_000)}</row>` }),
  "viele-texte": () => ({ strings: `<sst ${NS}>${"<si><t>a</t></si>".repeat(1_400_000)}</sst>` }),
  // echte Größenordnung: 20.000 Personen mit 20 gefüllten Spalten – muss weiter laufen
  "praxis-20000": () => ({
    strings: `<sst ${NS}>${many(200, (i) => `<si><t>Muster ${i}</t></si>`)}</sst>`,
    rows: many(20_000, (i) => `<row r="${i + 3}"><c r="A${i + 3}"><v>${i + 2}</v></c>${many(19, (c) => `<c r="${String.fromCharCode(66 + c)}${i + 3}" t="s"><v>${(i + c) % 200}</v></c>`)}</row>`),
  }),
  definedNames: () => ({ workbook: `<definedNames><definedName name="x">Patienten!$A$1:$XFD$5000</definedName></definedNames>` }),
  cols: () => ({ before: `<cols><col min="1" max="2000000000" width="9"/></cols>` }),
  dimension: () => ({ before: `<dimension ref="A1:XFD1048576"/>` }),
  dataValidations: () => ({ after: `<dataValidations count="1"><dataValidation type="whole" sqref="A1:XFD1048576"><formula1>1</formula1></dataValidation></dataValidations>` }),
  conditionalFormatting: () => ({ after: `<conditionalFormatting sqref="A1:XFD1048576"><cfRule type="expression" priority="1"><formula>1</formula></cfRule></conditionalFormatting>` }),
  "zeile-1048576": () => ({ rows: `<row r="1048576">${cell("B1048576", "Mustermann")}</row>` }),
  "zeile-riesig": () => ({ rows: `<row r="4000000000"><c r="B3"><v>1</v></c></row>` }),
  "text-geteilt": () => ({
    strings: `<sst ${NS}><si><t>${"ä ".repeat(500_000)}</t></si></sst>`,
    rows: many(20_000, (i) => `<row r="${i + 3}"><c r="B${i + 3}" t="s"><v>0</v></c><c r="C${i + 3}" t="s"><v>0</v></c></row>`),
  }),
  "text-formatiert": () => ({
    strings: `<sst ${NS}><si>${many(20_000, () => `<r><t>x</t></r>`)}</si></sst>`,
    rows: many(20_000, (i) => `<row r="${i + 3}"><c r="B${i + 3}" t="s"><v>0</v></c></row>`),
  }),
  zahlenformat: () => ({
    styles: `<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="200" formatCode="${"[".repeat(400_000)}"/></numFmts><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="200" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    rows: `<row r="3"><c r="A3" s="1"><v>2</v></c></row>`,
  }),
  tableParts: () => ({ after: "<tableParts>".repeat(60_000) + "</tableParts>".repeat(60_000), extra: { "xl/tables/table1.xml": "<table/>" } }),
  relationship: () => ({ sheetRels: `<Relationships><Relationship Id="${"&lt;Relationship ".repeat(5)}"/></Relationships><!--${"<Relationship ".repeat(150_000)}-->`, extra: { "xl/tables/table1.xml": "<table/>" } }),
};

const RELS = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
const BIG = 300 * 1024 * 1024;

/** ZIP selbst präpariert (nicht nur der Inhalt): Teile, die die Vorprüfung übersehen könnte, exceljs/JSZip aber liest */
const RAW: Record<string, () => Uint8Array> = {
  // übergroße Punktdatei: 300 MB entpackt
  "zip-punktdatei": () => buildZip([{ path: "xl/workbook.xml", data: "<workbook/>" }, { path: "_rels/.rels", data: Buffer.concat([Buffer.from(RELS), Buffer.alloc(BIG, 32)]) }]),
  // 300-MB-Blatt im Verzeichnis, aber nicht in der angegebenen Anzahl
  "zip-anzahl": () => {
    const d = buildZip([{ path: "_rels/.rels", data: RELS }, { path: "xl/workbook.xml", data: "<workbook/>" }, { path: "xl/worksheets/sheet1.xml", data: Buffer.alloc(BIG, 32) }]);
    const v = new DataView(d.buffer, d.byteOffset);
    v.setUint16(d.length - 14, 2, true);
    v.setUint16(d.length - 12, 2, true);
    return d;
  },
};

async function build(p: Parts): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
  zip.file("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<workbook ${NS}><sheets><sheet name="Patienten" sheetId="1" r:id="rId1"/></sheets>${p.workbook ?? ""}</workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", `<worksheet ${NS}>${p.before ?? ""}<sheetData>${HEAD}${PERSON}${p.rows ?? ""}</sheetData>${p.after ?? ""}</worksheet>`);
  if (p.styles) zip.file("xl/styles.xml", p.styles);
  if (p.strings) zip.file("xl/sharedStrings.xml", p.strings);
  if (p.sheetRels) zip.file("xl/worksheets/_rels/sheet1.xml.rels", p.sheetRels);
  for (const [k, v] of Object.entries(p.extra ?? {})) zip.file(k, v);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } });
}

async function main() {
  const name = process.argv[2];
  const data = RAW[name] ? RAW[name]() : await build(CASES[name]());
  const direct = await parseWorkbook(RAW[name] ? data : new Uint8Array()); // auch ohne Vorprüfung geschützt
  const t = performance.now();
  const rejected = xlsxPrecheck(data);
  const r = rejected ? null : await parseWorkbook(data);
  const out = { name, direct: RAW[name] ? direct.report.warnings[0]?.message : undefined, bytes: data.length, ms: Math.round(performance.now() - t), rejected, patients: r?.patients.length ?? null, warnings: r?.report.warnings.slice(0, 2).map((w) => w.message.slice(0, 200)) ?? [] };
  console.log(JSON.stringify(out));
}
if (process.argv[2]) void main();
