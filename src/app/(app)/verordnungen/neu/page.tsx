import { PatientPicker } from "@/components/patient-search";
import { BackLink, Card, LinkButton, contentNarrow, hintCls, pageTitleCls } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";

export const metadata = { title: "Verordnung erfassen" };

/**
 * Einstieg „+ Verordnung erfassen“ aus der Übersicht: erst die Patient:in suchen (Live-Suche, der Name steht nie in der
 * Adresse), dann öffnet sich das Formular in ihrer Akte (dort liegen Stammdaten, Kasse und Befreiungen, die das
 * Formular braucht).
 */
export default async function NewPrescriptionPage() {
  const auth = await requireAuth("medical.write");
  return (
    <div className={contentNarrow}>
      <BackLink href="/verordnungen" label="Verordnungen" />
      <h1 className={`mb-2 ${pageTitleCls}`}>Verordnung erfassen</h1>
      <p className="mb-6 text-sm text-muted">Für wen ist die Verordnung? Danach öffnet sich das Formular in der Akte – dort kannst du die Verordnung auch fotografieren.</p>
      <Card className="mb-6">
        <PatientPicker hrefPrefix="/kunden/{id}/verordnungen?neu=1" inputId="verordnung-person" autoFocus />
        <p className={`mt-2 ${hintCls}`}>Name, Geburtsdatum oder Patientennummer eingeben und die Person auswählen.</p>
      </Card>
      {auth.can("patients.write") ? <LinkButton href="/kunden/neu" variant="secondary">Neue Patient:in anlegen</LinkButton> : null}
    </div>
  );
}
