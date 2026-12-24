import type { Metadata } from "next";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { BookingLegalFooter } from "@/app/buchen/[slug]/_legal/shell";
import { publicLinkInfo } from "@/server/anamnesis";
import { patientPageLegal, patientPagesUse } from "@/server/website";
import { OnlineAnamnesisForm, PracticeExitLink } from "./online-form";

// Token steht in der URL: nicht indexieren, nicht als Referrer weitergeben
export const metadata: Metadata = { title: "Anamnesebogen", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * Öffentlicher Online-Anamnesebogen (Einmal-Link). Zeigt vom Patienten nur den Vornamen.
 * Hinweis: '/anamnese' muss in src/proxy.ts zur PUBLIC-Liste hinzugefügt werden.
 */
export default async function OnlineAnamnesisPage(props: PageProps<"/anamnese/[token]">) {
  const { token } = await props.params;
  const sp = await props.searchParams;
  // Übergabe-Modus in der Praxis: Gerät gehört der Praxis – nach dem Absenden Rückgabe-Hinweis, Abbruch nur mit PIN
  const onSite = sp["vor-ort"] === "1";
  const info = await publicLinkInfo(token);
  const legal = info ? await patientPageLegal(info.organizationId) : null;
  // WhatsApp nur anbieten, wenn die Praxis die Schnittstelle eingerichtet hat
  const whatsapp = info ? (await patientPagesUse(info.organizationId)).whatsappConnected : false;
  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-8">
      <header className="mb-8 flex items-center justify-between">
        <Logo />
        <ThemeToggle />
      </header>
      {info ? (
        <>
          <p className="text-muted">{info.practiceName}</p>
          <h1 className="font-display text-3xl font-semibold">Anamnesebogen</h1>
          <p className="mt-3">
            {info.firstName ? `Hallo ${info.firstName}, ` : "Hallo, "}bitte beantworten Sie vor Ihrem Termin ein paar Fragen zu Ihrer Gesundheit.
            So können wir Sie sicher behandeln (z. B. bei Diabetes oder blutverdünnenden Medikamenten). Das dauert etwa 5 Minuten.
          </p>
          <p className="mt-3 rounded-xl bg-info-soft p-4 text-sm text-info-soft-text">
            Ihre Angaben werden verschlüsselt übertragen und nur in Ihrer Patientenakte gespeichert. Der Link funktioniert nur einmal.
            Wenn Sie etwas nicht wissen, lassen Sie das Feld einfach leer.
          </p>
          <OnlineAnamnesisForm token={token} onSite={onSite} whatsapp={whatsapp} privacyHref={legal?.links.privacy ?? null} />
          {onSite ? (
            <p className="mt-8 flex justify-center">
              <PracticeExitLink />
            </p>
          ) : null}
          {/* neuer Tab: eingetragene Angaben im Bogen bleiben erhalten */}
          {legal ? <div className="-mx-4 mt-10"><BookingLegalFooter links={legal.links} name={legal.name} newTab /></div> : null}
        </>
      ) : (
        <>
          <h1 className="font-display text-3xl font-semibold">Link nicht gültig</h1>
          <p className="mt-3">Dieser Link ist abgelaufen, wurde bereits verwendet oder ist ungültig. Bitte wenden Sie sich an Ihre Praxis – wir schicken Ihnen gern einen neuen Link.</p>
          {onSite ? <p className="mt-6"><PracticeExitLink /></p> : null}
        </>
      )}
    </main>
  );
}
