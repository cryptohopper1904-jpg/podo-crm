import { notFound } from "next/navigation";
import { contentNarrow, PageHeader } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { isPrivateOnly } from "@/lib/features";
import { fullName } from "@/lib/format";
import { deletionStatus } from "@/server/patient-deletion";
import { getPatient } from "@/server/patients";
import { DeletePatientCard } from "./delete-card";
import { PatientForm } from "../../patient-form";
import { patientFormValues } from "../../patient-form-values";

export const metadata = { title: "Patient bearbeiten" };

export default async function EditPatientPage(props: PageProps<"/kunden/[id]/bearbeiten">) {
  const { id } = await props.params;
  const auth = await requireAuth("patients.write");
  const data = await getPatient(auth, id);
  if (!data) notFound();
  const status = auth.role === "owner" && !auth.support ? await deletionStatus(auth, id) : null;
  return (
    <div className={contentNarrow}>
      <PageHeader title={fullName(data.patient)} subtitle={`Patient #${data.patient.number} bearbeiten`} back={{ href: `/kunden/${id}`, label: `Akte ${fullName(data.patient)}` }} />
      <PatientForm patient={patientFormValues(data.patient)} risks={auth.can("medical.read") && auth.can("medical.write")} privateOnly={isPrivateOnly(auth.organization)} />
      {status ? <DeletePatientCard id={id} number={data.patient.number} status={status} /> : null}
    </div>
  );
}
