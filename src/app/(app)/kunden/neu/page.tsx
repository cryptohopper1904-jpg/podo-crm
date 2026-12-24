import { contentNarrow, PageHeader } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { isPrivateOnly } from "@/lib/features";
import { PatientForm } from "../patient-form";

export const metadata = { title: "Neuer Patient" };

export default async function NewPatientPage() {
  const auth = await requireAuth("patients.write");
  return (
    <div className={contentNarrow}>
      <PageHeader title="Neuer Patient" />
      <PatientForm risks={auth.can("medical.write")} privateOnly={isPrivateOnly(auth.organization)} />
    </div>
  );
}
