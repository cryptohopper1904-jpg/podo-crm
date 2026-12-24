import type { patients } from "@/db/schema";

/** Felder, die das Formular wirklich braucht – nur sie gehen an den Browser (nicht z. B. Befreiungen oder Importdaten) */
const FIELDS = [
  "birthDate", "city", "email", "firstName", "gpName", "homeVisit", "id", "insuranceNumber",
  "insuranceType", "insuredStatus", "insurerIk", "insurerName", "lastName", "notes", "phoneLandline", "phoneMobile",
  "preferredChannel", "riskFlags", "salutation", "street", "title", "visitIntervalWeeks", "zip",
] as const;

type Patient = typeof patients.$inferSelect;
export type PatientFormValues = Pick<Patient, (typeof FIELDS)[number]>;

export const patientFormValues = (p: Patient): PatientFormValues => Object.fromEntries(FIELDS.map((k) => [k, p[k]])) as PatientFormValues;
