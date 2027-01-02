"use server";

import { redirect } from "next/navigation";
import { getAuthState, getSession } from "@/lib/auth/session";
import { LEGAL_VERSIONS } from "@/lib/legal";
import { acceptContracts } from "@/server/practice-contracts";

export type ContractsState = { error?: string } | undefined;

export async function acceptContractsAction(_: ContractsState, form: FormData): Promise<ContractsState> {
  // legalRequired gilt erst mit bestätigter Sitzung, eigenem Passwort und aktiver Pflicht-2FA (getAuthState)
  const state = await getAuthState();
  if (!state.legalRequired) redirect("/login");
  const row = await getSession();
  if (!row?.session.organizationId) redirect("/login");
  if (form.get("privacy") !== "on" || form.get("agb") !== "on" || form.get("avv") !== "on") return { error: "Bitte alle drei Punkte bestätigen." };
  if (form.get("version") !== `${LEGAL_VERSIONS.agb}|${LEGAL_VERSIONS.avv}`) return { error: "Die Verträge wurden gerade aktualisiert. Bitte lade die Seite neu und lies die neue Fassung." };
  if (!(await acceptContracts(row.user.id, row.session.organizationId))) return { error: "Nur die Inhaberin bzw. der Inhaber der Praxis kann zustimmen." };
  redirect("/willkommen");
}
