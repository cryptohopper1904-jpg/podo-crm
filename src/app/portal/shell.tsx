import { BookingLegalFooter } from "@/app/buchen/[slug]/_legal/shell";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import type { PatientPageLegal } from "@/server/website";

/**
 * Hülle der Patientenseiten (Portal, Angebot). `legal`: Impressum und Datenschutzhinweise der Praxis in der Fußzeile;
 * null, wenn die Praxis nicht bekannt ist (ungültiger Link, abgelaufene Sitzung).
 */
export function PortalShell({ children, legal }: { children: React.ReactNode; legal: PatientPageLegal | null }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-6 pt-6 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
      <header className="flex items-center justify-between">
        <Logo />
        <ThemeToggle />
      </header>
      <main id="inhalt" className="flex flex-1 flex-col gap-6 pb-6">{children}</main>
      {legal ? (
        <div className="-mx-4">
          <BookingLegalFooter links={legal.links} name={legal.name} />
        </div>
      ) : null}
    </div>
  );
}
