import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Empty } from "@/components/ui";
import { practiceLegalLinks, type PracticeLegal } from "@/server/website";

/** Schlanke Hülle für Impressum/Datenschutz der Online-Buchung und der Patientenseiten (Praxen ohne Website) */
export function BookingLegalShell({ legal, children }: { legal: PracticeLegal & { legalRef: string | null }; children: React.ReactNode }) {
  const links = practiceLegalLinks(legal);
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-border bg-bg">
        <div className="mx-auto flex min-h-16 max-w-3xl items-center gap-3 py-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
          {legal.onlineBooking ? (
            <Link href={`/buchen/${legal.slug}`} className="inline-flex min-h-11 min-w-0 items-center gap-1.5 font-semibold hover:text-primary">
              <ArrowLeft size={18} aria-hidden className="shrink-0" />
              <span className="truncate">Termin buchen · {legal.name}</span>
            </Link>
          ) : (
            <span className="min-w-0 truncate font-semibold">{legal.name}</span>
          )}
          <span className="ml-auto shrink-0"><ThemeToggle /></span>
        </div>
      </header>
      <main id="inhalt" className="flex-1">{children}</main>
      <BookingLegalFooter links={links} name={legal.name} />
    </div>
  );
}

/** Zu viele Aufrufe von einer Adresse (Drosselung in load.ts) */
export function LegalRateLimited() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <Empty titleAs="h1" title="Zu viele Aufrufe">Bitte versuchen Sie es in einigen Minuten erneut.</Empty>
    </main>
  );
}

/**
 * Fußzeile mit Impressum und Datenschutzhinweisen der Praxis (Online-Buchung, Portal, Anamnesebogen, Angebot).
 * `newTab`: in neuem Tab öffnen – auf Seiten mit Formular, damit eingetragene Angaben nicht verloren gehen.
 */
export function BookingLegalFooter({ links, name, newTab }: { links: { imprint: string; privacy: string }; name: string; newTab?: boolean }) {
  const cls = "inline-flex min-h-11 items-center font-medium hover:text-primary";
  const tab = newTab ? { target: "_blank", rel: "noopener" } : {};
  const hint = newTab ? <span className="sr-only"> (öffnet in neuem Tab)</span> : null;
  return (
    <footer className="border-t border-border">
      <nav aria-label={`Rechtliches ${name}`} className="mx-auto flex max-w-3xl flex-wrap gap-x-6 py-4 text-sm pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
        <Link href={links.imprint} prefetch={false} className={cls} {...tab}>Impressum{hint}</Link>
        <Link href={links.privacy} prefetch={false} className={cls} {...tab}>Datenschutz{hint}</Link>
      </nav>
    </footer>
  );
}
