import Link from "next/link";
import { Notice } from "@/components/ui";

/** Automatische Erinnerungen sind an, aber es ist kein E-Mail-Konto der Praxis verbunden. */
export function MailBlockedNotice({ canConnect }: { canConnect: boolean }) {
  return (
    <Notice tone="accent">
      <strong>E-Mail-Erinnerungen gehen gerade nicht raus.</strong> Dafür braucht deine Praxis ein eigenes E-Mail-Konto.{" "}
      {canConnect ? (
        <Link href="/einstellungen/schnittstellen" className="font-semibold underline">E-Mail-Konto verbinden</Link>
      ) : (
        "Bitte die Inhaber:in, es unter Einstellungen → Schnittstellen → E-Mail zu verbinden."
      )}
    </Notice>
  );
}
