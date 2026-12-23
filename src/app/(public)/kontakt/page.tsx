import Link from "next/link";
import { connection } from "next/server";
import { formToken } from "@/lib/kontakt/form-token";
import { Breadcrumbs } from "../_content/faq-list";
import { breadcrumbLd, JsonLd } from "../_content/json-ld";
import { contactEmail, pageMeta } from "../_content/site";
import { KontaktForm } from "./kontakt-form";
import { KONTAKT_DESCRIPTION, KONTAKT_H1, KONTAKT_INTRO, KONTAKT_PILOT, KONTAKT_PRIVACY, KONTAKT_TITLE } from "./texte";

/**
 * Kontakt- und Demo-Seite: Anfrage für Testzugang, Vorführung oder Rückruf. Speichert die Anfrage als Lead im
 * Vertriebstool (src/server/kontakt.ts) – ohne Konto, ohne Fremddienst (kein Captcha, kein Kalenderdienst).
 * Spamschutz: verstecktes Feld, Mindest-Ausfüllzeit (signierter Zeitstempel), Drosselung je Anschluss, Längengrenzen.
 */
export const metadata = pageMeta({ title: KONTAKT_TITLE, description: KONTAKT_DESCRIPTION, path: "/kontakt" });

const TRAIL = [{ name: "Kontakt", path: "/kontakt" }] as const;

export default async function KontaktPage() {
  // Zeitstempel und PUBLIC_CONTACT_EMAIL zur Laufzeit (nicht beim Build)
  await connection();
  const mail = contactEmail();
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <JsonLd data={breadcrumbLd(TRAIL)} />
      <Breadcrumbs trail={TRAIL} />
      <h1 className="mt-4 font-display text-4xl font-bold tracking-tight">{KONTAKT_H1}</h1>
      <p className="mt-4 text-lg text-muted">{KONTAKT_INTRO}</p>
      <p className="mt-2 text-sm text-muted">{KONTAKT_PILOT}</p>

      <div className="mt-8 rounded-[var(--radius-card)] border border-border bg-surface p-5 sm:p-7">
        <KontaktForm token={formToken()} />
      </div>

      <section aria-labelledby="kontakt-datenschutz" className="mt-6 text-sm text-muted">
        <h2 id="kontakt-datenschutz" className="font-semibold text-text">Datenschutzhinweis</h2>
        {KONTAKT_PRIVACY.map((p) => (
          <p key={p} className="mt-2">{p}</p>
        ))}
        <p className="mt-2">
          Einzelheiten und Ihre Rechte stehen in der{" "}
          <Link href="/datenschutz" className="font-semibold text-primary underline">Datenschutzerklärung</Link> (Abschnitt 6), der Verantwortliche im{" "}
          <Link href="/impressum" className="font-semibold text-primary underline">Impressum</Link>.
        </p>
      </section>

      {mail ? (
        <p className="mt-6 text-sm text-muted">
          Lieber per E-Mail? Schreiben Sie uns an{" "}
          <a href={`mailto:${mail}`} className="font-semibold text-primary underline">{mail}</a>.
        </p>
      ) : null}
    </div>
  );
}
