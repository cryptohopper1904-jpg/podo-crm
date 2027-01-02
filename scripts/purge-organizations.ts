/**
 * Löschlauf für gekündigte Praxen (Betreiber-Werkzeug).
 *
 *   DATABASE_MIGRATION_URL=postgres://<eigentümer>@…/podo pnpm exec tsx scripts/purge-organizations.ts            # Probelauf (Standard)
 *   DATABASE_MIGRATION_URL=…                          pnpm exec tsx scripts/purge-organizations.ts --execute  # endgültig löschen
 *   … --org <uuid>   nur diese Praxis (muss ebenfalls fällig sein)
 *   … --platform     nur Anträge aus der Plattform-Konsole ohne Stripe-Konto (nächtlicher Lauf, deploy/update.sh --auto)
 *   … --count        nur die Anzahl fälliger Praxen ausgeben
 *
 * Fällig = organizations.deletion_requested_at älter als 30 Tage (src/lib/org-deletion.ts).
 * Benötigt die EIGENTÜMER-Rolle der Tabellen (nicht die App-Rolle): Nur der Eigentümer darf die
 * Unveränderbarkeits-Trigger innerhalb der Lösch-Transaktion aussetzen (Details: src/server/purge-organization.ts).
 * Löscht anschließend <STORAGE_DIR>/<org-id>/. Verschlüsselte Backups laufen nach ihrer Frist aus (Server 14 Tage, zweiter
 * Standort höchstens 30 Tage, docs/BETRIEB.md Abschnitt 7).
 * Automatische Löschanträge (Ende des Nur-Lesen-Modus, Grund „auto_readonly_expiry“) werden nur ausgeführt, wenn die
 * Praxis weiterhin keinen Tarif hat, die Ankündigung zugestellt ist (E-Mail versendet oder Vermerk in der Plattform-Konsole),
 * der angekündigte Termin erreicht ist und bei Stripe kein Abo mehr läuft. Der Probelauf zeigt den Zustellstatus.
 * Buchhaltung: VOR dem Lauf mit --execute die Stripe-Rechnungen der Praxis exportieren (docs/BETRIEB.md Abschnitt 9);
 * der Probelauf meldet offene Rechnungen und nicht abgerechnete Positionen.
 * Stripe: Vorher wird ein noch laufendes Abo sofort beendet und der Stripe-Kunde gelöscht (STRIPE_SECRET_KEY nötig,
 * sobald eine Praxis eine Stripe-ID hat – sonst wird sie übersprungen und der Lauf endet mit Fehlercode).
 */
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { getBillingPort } from "../src/integrations/stripe";
import { assertTableOwner, findDueOrganizations, purgeErrorKind, purgeOrganization } from "../src/server/purge-organization";
import { scrubDbError } from "../src/db/scrub-errors";

/** Ablage-Ordner ohne Praxis; `purgedOnly`: nur von Praxen, deren Löschung protokolliert ist */
async function orphanDirs(client: PoolClient, storageRoot: string, purgedOnly: boolean): Promise<string[]> {
  const dirs = await readdir(storageRoot, { withFileTypes: true }).catch(() => []);
  const ids = dirs.filter((d) => d.isDirectory() && /^[0-9a-f-]{36}$/.test(d.name)).map((d) => d.name);
  if (!ids.length) return [];
  const { rows } = await client.query<{ id: string }>("select id::text from organizations where id = any($1::uuid[])", [ids]);
  const existing = new Set(rows.map((r) => r.id));
  const orphans = ids.filter((x) => !existing.has(x));
  if (!purgedOnly || !orphans.length) return orphans;
  const purged = await client.query<{ id: string }>("select entity_id as id from audit_log where action = 'platform.org_purged' and entity_id = any($1::text[])", [orphans]);
  return purged.rows.map((r) => r.id);
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const platformOnly = args.includes("--platform");
  const orgArg = args.includes("--org") ? args[args.indexOf("--org") + 1] : null;
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error("DATABASE_MIGRATION_URL (Eigentümer-Rolle) fehlt – mit der App-Rolle ist keine Löschung möglich.");
  const storageRoot = process.env.STORAGE_DIR ?? path.join(process.cwd(), "data", "storage");

  const billing = getBillingPort();
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await assertTableOwner(client);
    const due = (await findDueOrganizations(client)).filter((o) => !platformOnly || (o.platform && !o.hasStripe));
    // Protokoll des nächtlichen Laufs bleibt Wochen liegen: dort nur die ID, nicht das Kürzel (enthält den Praxisnamen)
    if (platformOnly) for (const o of due) o.slug = "Praxis";
    const orphans = orgArg ? [] : await orphanDirs(client, storageRoot, platformOnly);
    if (args.includes("--count")) return console.log(`FAELLIG=${due.length + orphans.length}`);
    const targets = orgArg ? due.filter((o) => o.id === orgArg) : due;
    if (orgArg && !targets.length) throw new Error(`Praxis ${orgArg} ist nicht zur Löschung fällig.`);
    console.log(`${execute ? "LÖSCHLAUF" : "PROBELAUF (nichts wird gelöscht, --execute zum Ausführen)"} · ${targets.length} fällige Praxis(en) · Ablage: ${storageRoot}`);
    let failed = 0;
    for (const o of targets) {
      if (o.autoNotice) {
        // automatische Löschung (Ende des Nur-Lesen-Modus): Zustellung der Ankündigung zeigen – ohne Zustellung bricht der Lauf ab
        const n = o.autoNotice;
        console.log(
          `${o.slug} (${o.id}): automatische Löschung (Ende Nur-Lesen-Modus) · angekündigt ${n.noticeSentAt ?? "–"} · E-Mail: ${n.noticeMail ?? "–"} · Vermerk von Hand: ${n.manualNoticeAt ?? "–"} · angekündigter Termin: ${n.deletionAt ?? "–"}${n.noticeMail !== "sent" && !n.manualNoticeAt ? " · ACHTUNG: Ankündigung NICHT zugestellt – wird nicht gelöscht" : ""}`,
        );
      }
      try {
        const r = await purgeOrganization(client, o.id, { execute, storageRoot, billing, log: (l) => console.log(l) });
        const total = Object.values(r.rows).reduce((a, b) => a + b, 0);
        console.log(
          `${execute ? "gelöscht" : "würde löschen"}: ${o.slug} (${o.id}), beantragt ${o.deletionRequestedAt.toISOString()} · ${total} Zeilen · ${r.users} Benutzer${r.usersKept ? ` (${r.usersKept} behalten)` : ""} · Stripe-Abo: ${r.stripe.subscription}, Stripe-Kunde: ${r.stripe.customer}`,
        );
        if (r.stripe.subscription === "unchecked" || r.stripe.customer === "unchecked") {
          console.log("    Stripe ungeprüft: STRIPE_SECRET_KEY fehlt – mit --execute würde diese Praxis übersprungen.");
        }
        if (r.stripe.refundCheck) {
          console.log(
            `    ACHTUNG: Erstattung prüfen – nach dem Löschantrag wurde eine neue Abo-Periode abgerechnet, das Abo ist nicht monatlich oder der Kunde hat ein Guthaben bzw. Gutschriften (Praxis ${o.id}, Abo ${r.stripe.subscriptionId ?? "?"}). Erstattung als Rechnungskorrektur (Credit Note) im Stripe-Dashboard, nicht als bloße Rückzahlung.`,
          );
        }
        const open = r.stripe.openItems;
        if (open?.openInvoices) console.log(`    ACHTUNG: ${open.openInvoices} offene Stripe-Rechnung(en) über ${(open.openInvoiceCents / 100).toFixed(2)} € (Abo-Status ${r.stripe.subscriptionStatus ?? "?"}) – vor dem Löschen klären (Forderung/Ausbuchung).`);
        // Beträge ohne Vorzeichen: Gutschriften und Guthaben sind als solche bezeichnet (Buchhaltung BK-4)
        const eur = (c: number) => `${(c / 100).toFixed(2)} €`;
        if (open?.pendingItems) {
          console.log(
            `    ACHTUNG: ${open.pendingItems} nicht abgerechnete Position(en): Belastungen ${eur(open.pendingChargeCents)}, Gutschriften ${eur(Math.abs(open.pendingCreditCents))} – werden beim sofortigen Beenden nicht mehr abgerechnet (invoice_now=false).`,
          );
        }
        if (open && open.customerBalanceCents !== null && open.customerBalanceCents !== 0) {
          console.log(
            open.customerBalanceCents < 0
              ? `    ACHTUNG: Guthaben der Praxis bei Stripe ${eur(-open.customerBalanceCents)} – verfällt mit dem Löschen des Kunden; Erstattung prüfen (Credit Note/Rückzahlung, Steuerberatung).`
              : `    ACHTUNG: Kundensaldo bei Stripe ${eur(open.customerBalanceCents)} (würde der nächsten Rechnung zugeschlagen) – Forderung klären.`,
          );
        }
        if (open?.truncated) console.log("    Hinweis: mehr als 1000 offene Posten – Zahlen sind Untergrenzen, bitte im Stripe-Dashboard prüfen.");
        if (r.stripe.customerId) console.log(`    Buchhaltung: Stripe-Rechnungen des Kunden ${r.stripe.customerId} vor dem Löschen exportieren (Lexoffice/Steuerberatung).`);
        if (!execute) for (const [t, n] of Object.entries(r.rows)) if (n) console.log(`    ${t.padEnd(26)} ${n}`);
      } catch (e) {
        failed++;
        console.error(`FEHLER bei ${o.slug} (${o.id}): ${platformOnly ? purgeErrorKind(e) : (scrubDbError(e) as Error).message}`);
      }
    }
    // Verwaiste Ablage-Ordner (Praxis existiert nicht mehr, z. B. weil das Löschen der Dateien nach dem DB-Commit
    // fehlschlug) werden bei jedem Lauf erneut erkannt und – mit --execute – entfernt.
    for (const id of orphans) {
      if (execute) {
        try {
          await rm(path.join(storageRoot, id), { recursive: true, force: true });
          console.log(`verwaiste Ablage entfernt: ${id}`);
        } catch (e) {
          failed++;
          console.error(`FEHLER beim Entfernen der Ablage ${id}: ${(scrubDbError(e) as Error).message}`);
        }
      } else console.log(`würde verwaiste Ablage entfernen: ${id}`);
    }
    if (failed) process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  scrubDbError(e);
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
