import Link from "next/link";
import { Card } from "@/components/ui";
import { TRIAL_DAYS } from "@/lib/plans";
import { requirePlatformAdmin } from "@/server/platform";
import { CreatePracticeForm } from "./form";

export const metadata = { title: "Praxis anlegen" };

export default async function NewPracticePage() {
  await requirePlatformAdmin();
  return (
    <div className="mx-auto max-w-2xl">
      <p className="text-sm text-muted"><Link href="/admin" className="font-semibold text-primary">Admin</Link> / Praxis anlegen</p>
      <h1 className="font-display text-3xl font-semibold">Praxis anlegen</h1>
      <p className="mt-1 text-sm text-muted">
        Die Praxis startet mit {TRIAL_DAYS} Tagen Testphase und Beispiel-Leistungen. Den Tarif änderst du danach in der Übersicht. Nach der
        ersten Anmeldung stimmt die Inhaberin bzw. der Inhaber AGB und AVV zu und wird dann Schritt für Schritt durch die Einrichtung geführt.
      </p>
      <Card className="mt-6"><CreatePracticeForm /></Card>
    </div>
  );
}
