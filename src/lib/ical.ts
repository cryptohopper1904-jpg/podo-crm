/** Minimaler iCalendar-Writer (RFC 5545): Escaping, Zeilenfaltung, UTC-Zeitstempel. */

export interface IcsEvent {
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  description?: string;
  location?: string;
  status?: "CONFIRMED" | "TENTATIVE" | "CANCELLED";
}

/** Text maskieren; jeder Zeilenumbruch (CRLF, LF, auch einzelnes CR) wird „\n“, übrige Steuerzeichen entfallen – so lässt sich keine eigene Zeile einschleusen. */
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** Faltet Zeilen > 75 Oktette (UTF-8-sicher). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > 75) {
      out.push(cur);
      cur = " " + ch;
      bytes = 1 + b;
    } else {
      cur += ch;
      bytes += b;
    }
  }
  out.push(cur);
  return out.join("\r\n");
}

export function buildIcs(calName: string, events: IcsEvent[], now = new Date(), opts: { refreshHours?: number } = {}): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PodoHero//DE", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${esc(calName)}`, "X-WR-TIMEZONE:Europe/Berlin"];
  // Abos: gewünschter Abrufabstand (RFC 7986 bzw. Outlook) – verbindlich ist er für die Kalender-Apps nicht
  if (opts.refreshHours) lines.push(`REFRESH-INTERVAL;VALUE=DURATION:PT${opts.refreshHours}H`, `X-PUBLISHED-TTL:PT${opts.refreshHours}H`);
  for (const e of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(e.start)}`,
      `DTEND:${stamp(e.end)}`,
      `SUMMARY:${esc(e.summary)}`,
    );
    if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.location) lines.push(`LOCATION:${esc(e.location)}`);
    if (e.status) lines.push(`STATUS:${e.status}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** „Erika Beispiel“ → „E. B.“ */
export function initials(firstName: string | null | undefined, lastName: string | null | undefined): string {
  return [firstName, lastName]
    .filter((x): x is string => !!x && x.trim() !== "")
    .map((x) => `${x.trim()[0].toUpperCase()}.`)
    .join(" ");
}
