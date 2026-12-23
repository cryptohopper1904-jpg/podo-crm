import "server-only";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { salesLeadEvents, salesLeads } from "@/db/schema";
import { isEmail, type MailPort } from "@/integrations/mail/mail";
import { audit } from "@/lib/audit";
import { berlinDateIso, dateDe } from "@/lib/format";
import { anfrageMeta, anfrageZeilen, KONTAKT_SOURCE, WERBUNG_WORTLAUT, type Anfrage } from "@/lib/kontakt/anfrage";
import { log } from "@/lib/log";
import { createRateLimiter } from "@/lib/rate-limit";
import { CHANNEL_LABEL, CONSENT_KIND_LABEL, DELETE_MONTHS, deleteAfterFor, emailConsentValid } from "@/lib/vertrieb/dsgvo";
import { assertBlocklistKey, isBlocked } from "./blocklist";
import { platformMailPort } from "./mail";

/**
 * Kontaktformular der Website (/kontakt) → Lead im Vertriebstool (sales_leads), ohne Anmeldung.
 * - Die Praxis meldet sich selbst: Quelle „Kontaktformular Website“, Abrufdatum = heute, Status „Interessiert“.
 *   Die Antwort auf die Anfrage stützt sich auf Art. 6 Abs. 1 lit. b DSGVO und ist KEINE Werbe-Einwilligung.
 * - E-Mail-Einwilligung (§ 7 Abs. 2 Nr. 2 UWG) nur bei gesetztem Kästchen: Erteilungsweg „formular“, Wortlaut als Nachweis.
 *   Eine Telefonnummer steht nur im Verlaufseintrag der Anfrage (Rückrufbitte) – nie als Telefon-Einwilligung.
 * - Gleiche E-Mail = derselbe Lead: neuer Verlaufseintrag statt Dublette. Bestehende Angaben (Praxisname usw.) werden
 *   NICHT überschrieben (das Formular ist nicht angemeldet), nur leere Felder ergänzt.
 * - Sperrliste (Widerspruch/Abmeldung): kein Lead, keine Einwilligung. Die Anfrage geht dann nur als E-Mail an den
 *   Betreiber (falls eingerichtet); sonst meldet der Aufrufer, dass sie nicht angenommen wurde.
 * - Kein Konto, keine E-Mail an die anfragende Person. Benachrichtigung an den Betreiber (PUBLIC_CONTACT_EMAIL) über
 *   den Plattform-Versand, falls eingerichtet – ohne Angaben der Praxis, nur mit Verweis auf den Eintrag.
 * Der Aufrufer (Server Action) prüft vorher Honeypot, Ausfüllzeit, Drosselung und die Felder (parseAnfrage).
 */

/** Je Anschluss (IP, IPv6 je /64): höchstens 6 angenommene Anfragen je Stunde, ohne verlässliche IP die Hälfte */
export const kontaktLimiter = createRateLimiter({ windowMs: 3600_000, max: 6 });
/** Insgesamt höchstens 60 Anfragen je Stunde (Schutz vor verteiltem Fluten des Vertriebstools) */
export const kontaktGlobalLimiter = createRateLimiter({ windowMs: 3600_000, max: 60 });
export const KONTAKT_GLOBAL_KEY = "alle";

export type KontaktResult = {
  /** created = neuer Lead, merged = Verlaufseintrag am bestehenden Lead, blocked = Adresse auf der Sperrliste (kein Lead) */
  outcome: "created" | "merged" | "blocked";
  leadId: string | null;
  /** Betreiber per E-Mail benachrichtigt */
  notified: boolean;
};

type Deps = { now?: Date; env?: Record<string, string | undefined>; port?: MailPort };

export async function submitContactRequest(a: Anfrage, deps: Deps = {}): Promise<KontaktResult> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? process.env;
  const meta = anfrageMeta(a);
  // fail-closed: ohne prüfbare Sperrliste keine Annahme (BlocklistKeyError → Aufrufer zeigt die neutrale Fehlermeldung)
  await assertBlocklistKey();
  if (await isBlocked(a.email)) {
    await audit({ action: "kontakt.anfrage_gesperrt", entity: "sales_lead", meta: { wunsch: a.wunsch }, withoutIp: true });
    const notified = await notifyOperator(
      [
        "Über das Kontaktformular der Website kam eine Anfrage von einer Adresse, die auf der Sperrliste steht (früherer Widerspruch oder Abmeldung).",
        "Sie wurde NICHT im Vertriebstool gespeichert. Bitte nur diese Anfrage beantworten und keine Werbung senden.",
        "",
        `E-Mail: ${a.email}`,
        ...anfrageZeilen({ ...meta, werbung: false }).slice(0, -1),
        ...(a.nachricht ? ["", "Nachricht:", a.nachricht] : []),
      ].join("\n"),
      env,
      deps.port,
    );
    return { outcome: "blocked", leadId: null, notified };
  }

  const r = await db.transaction(async (tx) => {
    // Anfragen nacheinander: zwei gleichzeitige Absendungen derselben Adresse ergeben einen Lead mit zwei Einträgen
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('podo:kontakt:anfrage'))`);
    const [existing] = await tx.select().from(salesLeads).where(sql`lower(${salesLeads.email}) = ${a.email}`).for("update");
    let id: string;
    let consentBefore = false;
    if (existing) {
      id = existing.id;
      consentBefore = emailConsentValid(existing);
      const status = existing.status === "kunde" || existing.status === "interessiert" ? existing.status : "interessiert";
      await tx
        .update(salesLeads)
        .set({
          ...(existing.contactPerson?.trim() ? {} : { contactPerson: a.name }),
          ...(existing.phone?.trim() || !a.telefon ? {} : { phone: a.telefon }),
          status,
          updatedAt: now,
        })
        .where(eq(salesLeads.id, id));
      if (status !== existing.status) await tx.insert(salesLeadEvents).values({ leadId: id, kind: "status", meta: { from: existing.status, to: status, via: "kontaktformular" }, createdAt: now });
    } else {
      const [row] = await tx
        .insert(salesLeads)
        .values({
          name: a.praxis,
          contactPerson: a.name,
          email: a.email,
          phone: a.telefon,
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
    const consent = a.werbung && !consentBefore;
    if (consent) {
      const note = `Kästchen im Kontaktformular der Website gesetzt am ${dateDe(now)} (ohne Bestätigungs-E-Mail). Wortlaut: „${WERBUNG_WORTLAUT}“`.slice(0, 500);
      await tx.update(salesLeads).set({ consentEmailAt: now, consentEmailNote: note, consentEmailKind: "formular", consentEmailRevokedAt: null }).where(eq(salesLeads.id, id));
      await tx.insert(salesLeadEvents).values({
        leadId: id,
        kind: "consent",
        text: note,
        meta: { channel: "email", channelLabel: CHANNEL_LABEL.email, kind: "formular", kindLabel: CONSENT_KIND_LABEL.formular, date: now.toISOString() },
        // nach dem Anfrage-Eintrag einsortieren
        createdAt: new Date(now.getTime() + 1),
      });
    }
    // ohne Angaben der Praxis (nur Art der Anfrage)
    await audit({ action: "kontakt.anfrage", entity: "sales_lead", entityId: id, meta: { merged: !!existing, wunsch: a.wunsch, consent }, withoutIp: true }, tx);
    return { id, merged: !!existing };
  });

  const base = (env.PUBLIC_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  const notified = await notifyOperator(
    [`Neue Anfrage über das Kontaktformular der Website (Wunsch: ${meta.wunschLabel}).`, "", `Im Vertriebstool ansehen: ${base}/plattform/vertrieb/${r.id}`].join("\n"),
    env,
    deps.port,
  );
  return { outcome: r.merged ? "merged" : "created", leadId: r.id, notified };
}

/**
 * Hinweis an den Betreiber (PUBLIC_CONTACT_EMAIL) über den Plattform-Versand. Ohne Adresse oder ohne eingerichteten
 * Versand still (false) – die Anfrage steht dann nur im Vertriebstool. Fehler werden ohne Inhalte protokolliert.
 */
async function notifyOperator(text: string, env: Record<string, string | undefined>, port?: MailPort): Promise<boolean> {
  const to = env.PUBLIC_CONTACT_EMAIL?.trim();
  if (!to || !isEmail(to)) return false;
  try {
    await (port ?? platformMailPort(env)).send({ to, subject: "PodoHero: neue Anfrage über das Kontaktformular", text });
    return true;
  } catch (e) {
    log.warn("kontakt.benachrichtigung_fehlgeschlagen", { status: e instanceof Error ? e.name : "unbekannt" });
    return false;
  }
}
