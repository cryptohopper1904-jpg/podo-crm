import Link from "next/link";
import { Notice } from "@/components/ui";

/** Automatische Erinnerungen oder die Warteliste sind in Gebrauch, aber es ist kein E-Mail-Konto der Praxis verbunden. */
export function MailBlockedNotice({ canConnect }: { canConnect: boolean }) {
  return (
    <Notice tone="accent">
      <strong>E-Mails an deine Patient:innen gehen gerade nicht raus.</strong> Das betrifft Erinnerungen und Angebote der Warteliste. Dafür braucht deine Praxis ein eigenes E-Mail-Konto.{" "}
      {canConnect ? (
        <Link href="/einstellungen/schnittstellen#email_imap" className="font-semibold underline">E-Mail-Konto verbinden</Link>
      ) : (
        "Bitte die Inhaber:in, es unter Einstellungen → Schnittstellen → E-Mail zu verbinden."
      )}
    </Notice>
  );
}
