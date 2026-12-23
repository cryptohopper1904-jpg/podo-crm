import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { salesLeadEvents, salesLeads } from "@/db/schema";
import { isEmail, type MailPort } from "@/integrations/mail/mail";
import { audit } from "@/lib/audit";
import { berlinDateIso } from "@/lib/format";
import { anfrageMeta, anfrageZeilen, KONTAKT_SOURCE, type Anfrage } from "@/lib/kontakt/anfrage";
import { log } from "@/lib/log";
import { createRateLimiter } from "@/lib/rate-limit";
import { DELETE_MONTHS, deleteAfterFor } from "@/lib/vertrieb/dsgvo";
import { assertBlocklistKey, isBlocked } from "./blocklist";
import { platformMailPort } from "./mail";

/**
 * Kontaktformular der Website (/kontakt) → Lead im Vertriebstool (sales_leads), ohne Anmeldung.
 * - Die Praxis meldet sich selbst: Quelle „Kontaktformular Website“, Abrufdatum = heute, Status „Interessiert“.
 *   Die Antwort auf die Anfrage stützt sich auf Art. 6 Abs. 1 lit. b DSGVO und ist KEINE Werbe-Einwilligung.
 * - Das Formular setzt NIE eine Werbe-Einwilligung und hebt keinen Widerruf auf: Das Kästchen „Neuigkeiten“ ist ohne
 *   Bestätigungslink nicht nachweisbar. Es steht nur mit Wortlaut und Zeitpunkt im Verlaufseintrag (meta.werbung) und
 *   verlängert die Speicherdauer nicht.
 * - Eine Telefonnummer steht nur im Verlaufseintrag der Anfrage (Zweckbindung: Antwort auf diese Anfrage), nie im
 *   Telefonfeld des Leads.
 * - Gleiche E-Mail = derselbe Lead: nur ein neuer Verlaufseintrag. Der bestehende Eintrag (Name, Telefon,
 *   Ansprechperson, Status, Einwilligung, Löschdatum) bleibt unverändert – das Formular ist nicht angemeldet. Im
 *   Vertriebstool fällt die Anfrage über den Schnellfilter „Anfragen“ auf (letzter Verlaufseintrag „inquiry“).
 * - Sperrliste (Widerspruch/Abmeldung): kein Lead. Die Anfrage geht dann nur als E-Mail an den Betreiber (falls
 *   eingerichtet); ohne Versand bleibt nur eine Warnung im Protokoll (ohne Adresse).
 * - Kein Konto, keine E-Mail an die anfragende Person. Benachrichtigung an den Betreiber (PUBLIC_CONTACT_EMAIL) über
 *   den Plattform-Versand, falls eingerichtet – ohne Angaben der Praxis, nur mit Verweis auf den Eintrag.
 * Der Aufrufer (Server Action) prüft vorher Honeypot, Ausfüllzeit, Drosselung und die Felder (parseAnfrage) und ruft
 * `notify` erst nach der Antwort auf (after()): Die Antwort hängt weder inhaltlich noch zeitlich vom Mailversand ab.
 */

const HOUR = 3600_000;
/** Je Anschluss (IP, IPv6 je /64): höchstens 6 angenommene Anfragen je Stunde, ohne verlässliche IP die Hälfte */
export const kontaktLimiter = createRateLimiter({ windowMs: HOUR, max: 6 });
/** Zusätzlich je IPv6-/48 (Kunden bekommen oft ein ganzes /48 oder /56): höchstens 12 Anfragen je Stunde */
export const kontaktNetLimiter = createRateLimiter({ windowMs: HOUR, max: 12 });
/** Insgesamt höchstens 300 gespeicherte Anfragen je Stunde (Schutz vor verteiltem Fluten des Vertriebstools) */
export const kontaktGlobalLimiter = createRateLimiter({ windowMs: HOUR, max: 300 });
/** Höchstens 10 Benachrichtigungen je Stunde an den Betreiber (die Anfragen selbst werden trotzdem gespeichert) */
export const kontaktMailLimiter = createRateLimiter({ windowMs: HOUR, max: 10 });
export const KONTAKT_GLOBAL_KEY = "alle";

/** Warnungen über ausgelöste Gesamtgrenzen: höchstens eine je Art und Stunde (sonst flutet ein Angriff das Protokoll) */
const warnLimiter = createRateLimiter({ windowMs: HOUR, max: 1 });
export function warnLimitOnce(event: "kontakt.gesamtlimit" | "kontakt.maillimit") {
  if (warnLimiter.exceeded(event)) return;
  warnLimiter.limited(event);
  log.warn(event);
}

export type KontaktResult = {
  /** created = neuer Lead, merged = Verlaufseintrag am bestehenden Lead, blocked = Adresse auf der Sperrliste (kein Lead) */
  outcome: "created" | "merged" | "blocked";
  leadId: string | null;
  /** Betreiber per E-Mail benachrichtigen (nach der Antwort aufrufen); true = versendet. Wirft nie. */
  notify: () => Promise<boolean>;
};

type Deps = { now?: Date; env?: Record<string, string | undefined>; port?: MailPort };

export async function submitContactRequest(a: Anfrage, deps: Deps = {}): Promise<KontaktResult> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? process.env;
  const meta = anfrageMeta(a, now);
  // fail-closed: ohne prüfbare Sperrliste keine Annahme (BlocklistKeyError → Aufrufer zeigt die neutrale Fehlermeldung)
  await assertBlocklistKey();

  const r = await db.transaction(async (tx) => {
    // Anfragen nacheinander: zwei gleichzeitige Absendungen derselben Adresse ergeben einen Lead mit zwei Einträgen
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('podo:kontakt:anfrage'))`);
    const [existing] = await tx.select({ id: salesLeads.id }).from(salesLeads).where(sql`lower(${salesLeads.email}) = ${a.email}`).for("update");
    // Sperrliste erst hier prüfen: Eine gleichzeitige Abmeldung hält die Zeile des Leads; nach dem Warten auf „for update“
    // ist ihr Sperreintrag sichtbar – sonst entstünde die eben gelöschte Praxis neu
    if (await isBlocked(a.email, tx)) {
      await audit({ action: "kontakt.anfrage_gesperrt", entity: "sales_lead", meta: { wunsch: a.wunsch }, withoutIp: true }, tx);
      return null;
    }
    let id = existing?.id;
    if (!id) {
      const [row] = await tx
        .insert(salesLeads)
        .values({
          name: a.praxis,
          contactPerson: a.name,
          email: a.email,
          source: KONTAKT_SOURCE,
          sourceRetrievedAt: berlinDateIso(now),
          status: "interessiert",
          createdAt: now,
          updatedAt: now,
          deleteAfter: deleteAfterFor(now, DELETE_MONTHS.default),
        })
        .returning({ id: salesLeads.id });
      id = row.id;
    }
    await tx.insert(salesLeadEvents).values({ leadId: id, kind: "inquiry", text: a.nachricht, meta: { ...meta, merged: !!existing }, createdAt: now });
    // ohne Angaben der Praxis (nur Art der Anfrage)
    await audit({ action: "kontakt.anfrage", entity: "sales_lead", entityId: id, meta: { merged: !!existing, wunsch: a.wunsch, neuigkeiten: a.werbung }, withoutIp: true }, tx);
    return { id, merged: !!existing };
  });

  if (!r) {
    const text = [
      "Über das Kontaktformular der Website kam eine Anfrage von einer Adresse, die auf der Sperrliste steht (früherer Widerspruch oder Abmeldung).",
      "Sie wurde NICHT im Vertriebstool gespeichert. Bitte nur diese Anfrage beantworten und keine Werbung senden.",
      "Diese E-Mail löschen, sobald die Anfrage erledigt ist, spätestens nach 12 Monaten.",
      "",
      `E-Mail: ${a.email}`,
      ...anfrageZeilen(meta, { ohneNeuigkeiten: true }),
      ...(a.nachricht ? ["", "Nachricht:", a.nachricht] : []),
    ].join("\n");
    return {
      outcome: "blocked",
      leadId: null,
      notify: async () => {
        const sent = await notifyOperator(text, env, deps.port);
        // die Anfrage liegt dann nirgends vor – für den Betreiber sichtbar machen, ohne Adresse
        if (!sent) log.warn("kontakt.gesperrt_ohne_versand");
        return sent;
      },
    };
  }

  const base = (env.PUBLIC_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  const text = [`Neue Anfrage über das Kontaktformular der Website (Wunsch: ${meta.wunschLabel}).`, "", `Im Vertriebstool ansehen: ${base}/plattform/vertrieb/${r.id}`].join("\n");
  return { outcome: r.merged ? "merged" : "created", leadId: r.id, notify: () => notifyOperator(text, env, deps.port) };
}

/**
 * Hinweis an den Betreiber (PUBLIC_CONTACT_EMAIL) über den Plattform-Versand. Ohne Adresse oder ohne eingerichteten
 * Versand still (false), ebenso über der Grenze von 10 E-Mails je Stunde – die Anfrage steht dann nur im Vertriebstool. Fehler werden ohne Inhalte protokolliert.
 */
async function notifyOperator(text: string, env: Record<string, string | undefined>, port?: MailPort): Promise<boolean> {
  const to = env.PUBLIC_CONTACT_EMAIL?.trim();
  if (!to || !isEmail(to)) return false;
  if (kontaktMailLimiter.limited(KONTAKT_GLOBAL_KEY)) {
    warnLimitOnce("kontakt.maillimit");
    return false;
  }
  try {
    await (port ?? platformMailPort(env)).send({ to, subject: "PodoHero: neue Anfrage über das Kontaktformular", text });
    return true;
  } catch (e) {
    log.warn("kontakt.benachrichtigung_fehlgeschlagen", { status: e instanceof Error ? e.name : "unbekannt" });
    return false;
  }
}
