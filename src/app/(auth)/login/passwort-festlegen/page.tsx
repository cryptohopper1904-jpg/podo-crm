import Link from "next/link";
import { redirect } from "next/navigation";
import { LogoutForm } from "@/components/pwa/logout-form";
import { getSession } from "@/lib/auth/session";
import { pendingInvites } from "@/server/invites";
import { logoutAction } from "../../actions";
import { OwnPasswordForm } from "./own-password-form";

export const metadata = { title: "Eigenes Passwort festlegen" };
export const dynamic = "force-dynamic";

/**
 * Erste Anmeldung mit dem Startpasswort einer einladenden Praxis: Die Praxis kennt dieses Passwort, deshalb gibt es bis
 * zum eigenen Passwort keinen Praxiszugriff (getAuthState) und keine Einladung lässt sich annehmen (src/server/invites.ts).
 */
export default async function OwnPasswordPage() {
  const row = await getSession();
  if (!row) redirect("/login");
  if (!row.session.verified) redirect("/login/2fa");
  if (!row.user.mustChangePassword) redirect(row.session.organizationId ? "/heute" : "/login");
  const invites = await pendingInvites(row.user.id);
  return (
    <>
      <h1 className="font-display text-2xl font-semibold">Eigenes Passwort festlegen</h1>
      <p className="mt-1 text-sm text-muted">
        Du hast dich mit dem Startpasswort angemeldet{invites.length ? <>, das du von <strong className="wrap-break-word">{invites.map((i) => i.practice).join(", ")}</strong> bekommen hast</> : null}. Lege jetzt ein eigenes
        Passwort fest, das nur du kennst – erst danach öffnet sich die Praxis.
      </p>
      <OwnPasswordForm email={row.user.email} />
      {invites.length ? (
        <p className="mt-4 text-center text-sm">
          <Link href="/login/einladungen" className="inline-flex min-h-11 items-center font-semibold text-primary">Einladung ansehen oder ablehnen</Link>
        </p>
      ) : null}
      <LogoutForm action={logoutAction} className="mt-2">
        <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold text-muted hover:bg-surface-2 hover:text-text">
          Abmelden
        </button>
      </LogoutForm>
    </>
  );
}
