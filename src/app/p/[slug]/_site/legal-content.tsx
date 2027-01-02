import { SOLE_PROPRIETOR } from "@/lib/imprint";
import { LINK_TTL_DAYS } from "@/lib/patient-link";
import { PORTAL_DAYS } from "@/lib/portal";
import { PORTAL_COOKIE, PORTAL_SESSION_SECONDS } from "@/lib/portal-session";
import { OFFER_TTL_HOURS } from "@/lib/waitlist";
import type { PracticeLegal } from "@/server/website";

type Legal = Omit<PracticeLegal, "websitePublished" | "slug" | "organizationId">;

/**
 * Aufbewahrung der Server-Protokolle von PodoHero (Container-Logs, deploy/log-retention.sh) – bei Änderung dort
 * mitziehen. Gilt nicht für einen vorgeschalteten Webserver des Hosts (docs/BETRIEB.md 4.4) – der Text trennt das.
 */
export const SERVER_LOG_RETENTION_DAYS = 7;

/**
 * Impressum (§ 5 DDG): Stammdaten aus Einstellungen → Praxis inkl. strukturierter Pflichtangaben (src/lib/imprint.ts),
 * danach optional der Freitext der Praxis (Einstellungen → Website). Kein Platzhaltertext: Fehlen Pflichtangaben,
 * ist die Online-Buchung gesperrt und die App warnt. Keine Steuernummer (nicht vorgeschrieben, nur USt-IdNr./W-IdNr.).
 */
export function ImprintContent({ site }: { site: Legal }) {
  const i = site.imprintInfo;
  const sole = i.legalForm === SOLE_PROPRIETOR;
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <h1 className="font-display text-3xl font-semibold">Impressum</h1>
      <h2 className="mt-6 font-semibold">Angaben gemäß § 5 DDG</h2>
      <p className="mt-2 leading-relaxed">
        {site.legalName ?? site.name}<br />
        {site.street ? <>{site.street}<br />{site.zip} {site.city}<br /></> : null}
      </p>
      {i.legalForm && !sole ? <p className="mt-2 leading-relaxed">Rechtsform: {i.legalForm}</p> : null}
      {i.owner ? <p className="mt-2 leading-relaxed">{sole ? "Inhaberin/Inhaber" : "Vertretungsberechtigte Person"}: {i.owner}</p> : null}
      <h2 className="mt-6 font-semibold">Kontakt</h2>
      <p className="mt-2 leading-relaxed">
        {site.phone ? <>Telefon: {site.phone}<br /></> : null}
        {site.email ? <>E-Mail: {site.email}</> : null}
      </p>
      {i.registerCourt || i.registerNumber ? (
        <>
          <h2 className="mt-6 font-semibold">Registereintrag</h2>
          <p className="mt-2 leading-relaxed">
            {i.registerCourt ? <>Registergericht: {i.registerCourt}<br /></> : null}
            {i.registerNumber ? <>Registernummer: {i.registerNumber}</> : null}
          </p>
        </>
      ) : null}
      {i.profession ? (
        <>
          <h2 className="mt-6 font-semibold">Berufsbezeichnung und berufsrechtliche Regelungen</h2>
          <p className="mt-2 leading-relaxed">
            Berufsbezeichnung: {i.profession} (verliehen in {i.professionState})
            {i.regulations ? <><br />Berufsrechtliche Regelungen: {i.regulations}</> : null}
          </p>
        </>
      ) : null}
      {i.licence ? (
        <>
          <h2 className="mt-6 font-semibold">Heilpraktikererlaubnis</h2>
          <p className="mt-2 leading-relaxed">{i.licence}</p>
        </>
      ) : null}
      {i.authority ? (
        <>
          <h2 className="mt-6 font-semibold">Zuständige Aufsichtsbehörde</h2>
          <p className="mt-2 whitespace-pre-line leading-relaxed">{i.authority}</p>
        </>
      ) : null}
      {site.vatId || i.economicId ? (
        <>
          <h2 className="mt-6 font-semibold">Steuerangaben</h2>
          <p className="mt-2 leading-relaxed">
            {site.vatId ? <>Umsatzsteuer-Identifikationsnummer: {site.vatId}{i.economicId ? <br /> : null}</> : null}
            {i.economicId ? <>Wirtschafts-Identifikationsnummer: {i.economicId}</> : null}
          </p>
        </>
      ) : null}
      {i.dpo ? (
        <>
          <h2 className="mt-6 font-semibold">Datenschutzbeauftragte:r</h2>
          <p className="mt-2 whitespace-pre-line leading-relaxed">{i.dpo}</p>
        </>
      ) : null}
      {site.imprint ? <p className="mt-6 whitespace-pre-line leading-relaxed">{site.imprint}</p> : null}
    </article>
  );
}

/** Verantwortliche Stelle aus den Stammdaten (Name, Anschrift, Kontakt) */
const controllerOf = (site: Legal) =>
  [site.legalName ?? site.name, site.street, [site.zip, site.city].filter(Boolean).join(" "), site.email, site.phone].filter(Boolean).join(", ");

const SMS_RECIPIENT = "Für Nachrichten per SMS nutzt die Praxis einen Anbieter mit Sitz in Deutschland.";

/** Garantie für Übermittlungen außerhalb der EU (Art. 13 Abs. 1 lit. f DSGVO) */
const TRANSFER_SAFEGUARD =
  "stützt sich auf einen Angemessenheitsbeschluss (Art. 45 DSGVO) oder Standardvertragsklauseln nach Art. 46 Abs. 2 lit. c DSGVO; eine Kopie der Garantien erhalten Sie bei der Praxis.";

const mailRecipient = (viaPlatform: boolean) =>
  viaPlatform ? "E-Mails verschickt PodoHero im Auftrag der Praxis über seinen E-Mail-Dienstleister." : "Für E-Mails gilt ergänzend der E-Mail-Anbieter der Praxis.";

function RightsParagraph({ withdrawal }: { withdrawal?: boolean }) {
  return (
    <p className="mt-3">
      <strong>Ihre Rechte:</strong> Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit, Widerspruch (Art. 15–21 DSGVO) sowie
      Beschwerde bei einer Datenschutz-Aufsichtsbehörde (Art. 77 DSGVO).
      {withdrawal ? " Freiwillige Einwilligungen können Sie jederzeit mit Wirkung für die Zukunft in der Praxis widerrufen (Art. 7 Abs. 3 DSGVO)." : null}
    </p>
  );
}

/**
 * Hinweise zu den Patientenseiten mit persönlichem Link (Art. 13 DSGVO): Portal samt Cookie, Online-Anamnesebogen und
 * Warteliste. Jeder Abschnitt erscheint nur, wenn die Praxis die Seite nutzt (src/server/website.ts, patientPagesUse).
 * Laufzeiten kommen aus den Konstanten im Code. Entwurf, vor dem Einsatz anwaltlich prüfen.
 */
export function PatientPagesPrivacyBlock({ site }: { site: Legal }) {
  const { portal, anamnesis, offer, sms, whatsapp, mailViaPlatform } = site.patientPages;
  if (!portal && !anamnesis && !offer) return null;
  const dpo = site.imprintInfo.dpo;
  return (
    <section className="mt-6 leading-relaxed">
      <h2 className="font-display text-xl font-semibold">Seiten für Patientinnen und Patienten</h2>
      <p className="mt-3">
        Einzelne Seiten öffnen Sie über einen persönlichen Link Ihrer Praxis. Verantwortlich für die Verarbeitung ist {controllerOf(site)}.
        Bitte geben Sie den Link nicht weiter.
      </p>
      {dpo && !site.onlineBooking ? <p className="mt-3 whitespace-pre-line"><strong>Datenschutzbeauftragte:r:</strong> {dpo}</p> : null}
      {portal ? (
        <>
          <h3 className="mt-5 font-semibold">Patientenportal</h3>
          <p className="mt-2">
            Im Portal sehen Sie Ihren Vornamen, Ihre nächsten Termine, offene Rechnungen und Gutscheine. Sie können Termine buchen, verschieben
            und absagen. Befunde und Behandlungsunterlagen zeigt das Portal nicht. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO; soweit sich
            daraus Gesundheitsbezüge ergeben, Art. 9 Abs. 2 lit. h DSGVO i. V. m. § 22 Abs. 1 Nr. 1 lit. b BDSG. Wenn Sie online bezahlen, öffnet
            sich die Seite des Zahlungsanbieters der Praxis; dort gelten dessen Datenschutzhinweise.
          </p>
          <p className="mt-2">
            <strong>Cookie:</strong> Beim Öffnen Ihres Links setzen wir das Cookie „{PORTAL_COOKIE}“. Es hält Ihre Sitzung im Portal offen, gilt nur
            für das Portal und läuft nach spätestens {PORTAL_SESSION_SECONDS / 3600} Stunden ab. Ohne dieses Cookie funktioniert das Portal nicht
            (§ 25 Abs. 2 Nr. 2 TDDDG). Der persönliche Link selbst gilt höchstens {PORTAL_DAYS} Tage.
          </p>
        </>
      ) : null}
      {anamnesis ? (
        <>
          <h3 className="mt-5 font-semibold">Online-Anamnesebogen</h3>
          <p className="mt-2">
            Im Anamnesebogen fragen wir Angaben zu Ihrer Gesundheit ab, die wir für eine sichere Behandlung brauchen (z. B. Diabetes, Medikamente,
            Allergien). Sie werden in Ihrer Patientenakte gespeichert. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO und für
            Gesundheitsdaten Art. 9 Abs. 2 lit. h DSGVO i. V. m. § 22 Abs. 1 Nr. 1 lit. b BDSG; die freiwilligen Punkte am Ende beruhen auf Ihrer Einwilligung (Art. 6 Abs. 1 lit. a, Art. 9 Abs. 2 lit. a DSGVO). Zum
            Nachweis speichern wir, wann und von welcher IP-Adresse der Bogen abgesendet wurde (Art. 6 Abs. 1 lit. f DSGVO: Nachweis und
            Schutz vor Missbrauch; für Einwilligungen auch Art. 7 Abs. 1 DSGVO). Die IP-Adresse bleibt gespeichert, solange dieser Nachweis
            gebraucht wird. Der Link gilt höchstens {LINK_TTL_DAYS} Tage und
            nur einmal. Sie müssen den Bogen nicht online ausfüllen – Sie können die Fragen auch in der Praxis beantworten.
          </p>
        </>
      ) : null}
      {offer ? (
        <>
          <h3 className="mt-5 font-semibold">Warteliste</h3>
          <p className="mt-2">
            Stehen Sie auf der Warteliste, speichern wir Ihre Terminwünsche. Wird ein passender Termin frei, können wir Ihnen
            einen Link mit dem Angebot schicken – nur auf einem Weg, dem Sie zugestimmt haben, und nicht, wenn Sie keine Nachricht möchten. Er gilt höchstens {OFFER_TTL_HOURS} Stunden. Rechtsgrundlage ist Art. 6
            Abs. 1 lit. b DSGVO und, soweit Sie eingewilligt haben, Art. 6 Abs. 1 lit. a DSGVO. Die Praxis streicht Sie auf Wunsch jederzeit von
            der Warteliste. Nehmen Sie ein Angebot an, merkt sich Ihr Browser das bis zum Schließen des Tabs, damit die Seite die richtige
            Bestätigung zeigt.
          </p>
        </>
      ) : null}
      <h3 className="mt-5 font-semibold">Nachrichten</h3>
      <p className="mt-2">
        Automatische Terminerinnerungen und Hinweise auf fällige Folgetermine schicken wir Ihnen nur, wenn Sie eingewilligt haben, und nur auf den
        Wegen, denen Sie zugestimmt haben. Zweck ist, dass Sie Termine nicht versäumen und an fällige Folgetermine denken. Die Texte enthalten keine
        Gesundheitsangaben. Rechtsgrundlage ist Ihre Einwilligung (Art. 6 Abs. 1 lit. a DSGVO; soweit sich ein Gesundheitsbezug ergibt, Art. 9 Abs. 2
        lit. a DSGVO). Sie können sie jederzeit in der Praxis widerrufen. Der Widerruf gilt für die Zukunft; was bis dahin geschehen ist, bleibt
        rechtmäßig.
      </p>
      <p className="mt-3">
        <strong>Empfänger:</strong> Die Praxis nutzt die Praxissoftware PodoHero als Auftragsverarbeiter nach Art. 28 DSGVO; die Daten werden auf
        Servern in Deutschland gespeichert. {sms ? `${SMS_RECIPIENT} ` : null}
        {whatsapp ? `Nachrichten per WhatsApp erhalten Sie nur mit Ihrer Einwilligung; sie laufen über den Dienst WhatsApp von Meta, dabei können Daten auch außerhalb der EU verarbeitet werden, z. B. in den USA. Diese Übermittlung ${TRANSFER_SAFEGUARD} ` : null}
        {mailRecipient(mailViaPlatform)}
      </p>
      <p className="mt-3">
        <strong>Speicherdauer:</strong> Angaben in Ihrer Patientenakte bewahrt die Praxis 10 Jahre nach Abschluss der Behandlung auf (§ 630f Abs. 3
        BGB), Rechnungen nach den steuerlichen Fristen. Alles andere löscht die Praxis, sobald es nicht mehr gebraucht wird.
      </p>
      <RightsParagraph withdrawal />
    </section>
  );
}

/**
 * Pflichtinformationen zur Online-Terminanfrage (Art. 13 DSGVO), aus den Stammdaten erzeugt – stehen VOR dem
 * Freitext der Praxis, nur solange die Online-Buchung erreichbar ist. Empfänger: Drittland-Satz je nach Schalter
 * „KI-Antwortvorschläge“ (Anbieter und Land aus den Einstellungen; Garantie-Satz nur bei Drittland). Speicherdauer
 * „6 Monate nach Eingang“ nur, wenn der Löschlauf für die Praxis aktiv ist (AVV ab RETENTION_MIN_AVV akzeptiert,
 * src/server/online-request-retention.ts), sonst ohne festen Zeitraum; Datensicherungen: spätestens 30 Tage
 * (lokal 14 Tage, Zweitkopie höchstens 30 Tage – deploy/offsite-backup.example.sh, AVV § 10 Nr. 2).
 */
export function BookingPrivacyBlock({ site }: { site: Legal }) {
  const controller = controllerOf(site);
  const dpo = site.imprintInfo.dpo;
  // KI-Antwortvorschläge der Praxis (Einstellungen → Praxis): Anbieter/Land nur, wenn eingeschaltet (src/lib/ai-replies.ts)
  const ai = site.aiReplies;
  return (
    <section className="mt-6 leading-relaxed">
      <h2 className="font-display text-xl font-semibold">Online-Terminanfrage</h2>
      <p className="mt-3">Verantwortlich für die Verarbeitung Ihrer Terminanfrage ist {controller}.</p>
      {dpo ? <p className="mt-3 whitespace-pre-line"><strong>Datenschutzbeauftragte:r:</strong> {dpo}</p> : null}
      <p className="mt-3">
        <strong>Zweck und Rechtsgrundlage:</strong> Wir verarbeiten Ihren Namen, Ihre Telefonnummer, optional Ihre E-Mail-Adresse und Ihre Nachricht,
        um Ihre Terminanfrage zu bearbeiten und Sie zur Bestätigung zu kontaktieren (Art. 6 Abs. 1 lit. b DSGVO; soweit sich aus der Anfrage
        Gesundheitsbezüge ergeben, Art. 9 Abs. 2 lit. h DSGVO i. V. m. § 22 Abs. 1 Nr. 1 lit. b BDSG). Bitte geben Sie im Freitext keine Diagnosen an.
      </p>
      <p className="mt-3">
        <strong>Empfänger:</strong> Die Praxis nutzt die Praxissoftware PodoHero als Auftragsverarbeiter nach Art. 28 DSGVO; die Daten werden auf
        Servern in Deutschland gespeichert.{" "}
        {site.patientPages.sms ? `${SMS_RECIPIENT} ` : null}
        {ai ? (
          <>
            Für Antwortvorschläge auf Ihre Nachricht nutzt die Praxis den KI-Dienst {ai.provider} ({ai.country}) als Auftragsverarbeiter. Dabei wird
            der Inhalt Ihrer Nachricht an {ai.provider} {ai.countryIn} übermittelt. Ihr Name, Ihre Telefonnummer und Ihre E-Mail-Adresse werden
            vorher automatisch entfernt. Namen oder andere persönliche Angaben, die Sie selbst in den Nachrichtentext schreiben, können dabei nicht in
            jedem Fall erkannt werden.
            {ai.thirdCountry ? (
              <>
                {" "}Die Übermittlung in dieses Land außerhalb der EU bzw. des EWR {TRANSFER_SAFEGUARD}
              </>
            ) : null}
          </>
        ) : (
          "PodoHero übermittelt Ihre Daten nicht in Länder außerhalb der EU bzw. des EWR."
        )}{" "}
        {site.patientPages.mailViaPlatform ? mailRecipient(true) : "Antwortet die Praxis per E-Mail, gilt dafür ergänzend der E-Mail-Anbieter der Praxis."}
      </p>
      <p className="mt-3">
        <strong>Speicherdauer:</strong>{" "}
        {site.onlineRequestRetention
          ? "Anfragen, die nicht zu einem Termin oder einer Behandlung geführt haben, löschen wir 6 Monate nach Eingang automatisch."
          : "Anfragen, die nicht zu einem Termin oder einer Behandlung geführt haben, löscht die Praxis, sobald sie für die Bearbeitung Ihrer Anfrage nicht mehr erforderlich sind."}{" "}
        Kopien in verschlüsselten Datensicherungen werden spätestens 30 Tage danach überschrieben. Kommt es zur
        Behandlung, gelten die gesetzlichen Aufbewahrungsfristen (10 Jahre nach § 630f Abs. 3 BGB).
      </p>
      <RightsParagraph />
      <p className="mt-3">
        <strong>Bereitstellung:</strong> Name und Telefonnummer sind für die Terminanfrage erforderlich; ohne sie kann die Anfrage nicht bearbeitet werden.
      </p>
    </section>
  );
}

/** Datenschutz: technische Hinweise, Pflichtblöcke zur Online-Terminanfrage und zu den Patientenseiten, danach optional der Text der Praxis. */
export function PrivacyContent({ site }: { site: Legal }) {
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <h1 className="font-display text-3xl font-semibold">Datenschutz</h1>
      <section className="mt-6 rounded-xl bg-surface-2 p-4 text-[15px] leading-relaxed">
        <h2 className="font-semibold">Technische Hinweise zu dieser Website</h2>
        <p className="mt-2">
          Diese Website setzt keine Cookies{site.patientPages.portal ? " (Ausnahme: das Patientenportal, siehe unten)" : null}, verwendet keine Analyse- oder Tracking-Werkzeuge und bindet keine Inhalte von Drittanbietern ein
          (Karten werden nur als Link geöffnet). Beim Aufruf verarbeitet der Server durch PodoHero als Auftragsverarbeiter der Praxis technisch
          notwendige Verbindungsdaten (z. B. IP-Adresse, Zeitpunkt), um die Seite auszuliefern und vor Missbrauch zu schützen. Eine gewählte
          Hell-/Dunkel-Darstellung wird nur lokal in Ihrem Browser gespeichert.
        </p>
        <p className="mt-2">
          Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO (sicherer Betrieb der Website); die Protokolldaten von PodoHero werden nach {SERVER_LOG_RETENTION_DAYS} Tagen gelöscht.
          Protokolle eines vorgeschalteten Webservers bleiben nur so lange gespeichert, wie es für Betrieb und Sicherheit nötig ist.
        </p>
      </section>
      {site.onlineBooking ? <BookingPrivacyBlock site={site} /> : null}
      <PatientPagesPrivacyBlock site={site} />
      {site.privacy ? <div className="mt-6 whitespace-pre-line leading-relaxed">{site.privacy}</div> : null}
    </article>
  );
}
