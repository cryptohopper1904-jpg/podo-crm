import { redirect } from "next/navigation";
import { LogoutForm } from "@/components/pwa/logout-form";
import { PLATFORM_TARGET } from "@/lib/org-switcher";
import { getAuthState, getSession } from "@/lib/auth/session";
import { otherPractices, practiceMembership } from "@/server/practice-contracts";
import { logoutAction, switchOrganizationAction } from "../../actions";
import { ContractsForm } from "./contracts-form";

export const metadata = { title: "Verträge" };
export const dynamic = "force-dynamic";

/**
 * Vom Betreiber angelegte Praxis: AGB und AVV annimmt nur die Inhaber:in selbst. Bis dahin gibt getAuthState keinen
 * Praxis-Zugriff, es können also keine Patientendaten ohne Vertrag erfasst werden.
 */
export default async function ContractsPage() {
  const state = await getAuthState();
  if (!state.legalRequired) redirect("/login");
  const row = await getSession();
  const m = row?.session.organizationId ? await practiceMembership(row.user.id, row.session.organizationId) : null;
  if (!row || !m) redirect("/login");
  const others = await otherPractices(row.user.id, row.session.organizationId!);
  return (
    <>
      <h1 className="font-display text-2xl font-semibold">Willkommen bei PodoHero</h1>
      {m.role === "owner" ? (
        <>
          <p className="mt-1 text-sm text-muted">
            Für <strong className="wrap-break-word">{m.practice}</strong> brauchen wir zuerst deine Zustimmung zu den Verträgen. Danach führen wir dich Schritt für Schritt durch
            die Einrichtung.
          </p>
          <ContractsForm />
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          <strong className="wrap-break-word">{m.practice}</strong> ist noch nicht freigeschaltet. Die Inhaberin bzw. der Inhaber muss zuerst den Verträgen zustimmen.
        </p>
      )}
      {others.map((o) => (
        <form key={o.id} action={switchOrganizationAction} className="mt-4">
          <input type="hidden" name="organizationId" value={o.id} />
          <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold text-primary hover:bg-surface-2">Zu {o.name} wechseln</button>
        </form>
      ))}
      {row.user.isPlatformAdmin ? (
        <form action={switchOrganizationAction} className="mt-4">
          <input type="hidden" name="organizationId" value={PLATFORM_TARGET} />
          <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold text-primary hover:bg-surface-2">Zum Admin-Bereich</button>
        </form>
      ) : null}
      <LogoutForm action={logoutAction} className="mt-2">
        <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold text-muted hover:bg-surface-2 hover:text-text">
          Abmelden
        </button>
      </LogoutForm>
    </>
  );
}
