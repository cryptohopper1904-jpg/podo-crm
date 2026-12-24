import Link from "next/link";
import { redirect } from "next/navigation";
import { LogoutForm } from "@/components/pwa/logout-form";
import { ROLE_LABELS, type Role } from "@/lib/auth/permissions";
import { getSession, OWN_PASSWORD_PATH } from "@/lib/auth/session";
import { dateDe } from "@/lib/format";
import { pendingInvites } from "@/server/invites";
import { logoutAction, respondInviteAction } from "../../actions";

export const metadata = { title: "Einladungen" };
export const dynamic = "force-dynamic";

/**
 * Offene Einladungen in eine Praxis annehmen oder ablehnen. Eine Praxis kann ein bestehendes Konto nicht mehr ohne
 * Zustimmung der Person in ihr Team aufnehmen (src/server/invites.ts). Erreichbar nur mit bestätigter Sitzung
 * (Passwort und ggf. 2FA) – auch ohne aktive Praxis.
 */
export default async function InvitesPage() {
  const row = await getSession();
  if (!row) redirect("/login");
  if (!row.session.verified) redirect("/login/2fa");
  const invites = await pendingInvites(row.user.id);
  const hasPractice = !!row.session.organizationId;
  const startPassword = row.user.mustChangePassword;
  // wie respondToInvite: nur die Einladung, für die das Konto angelegt wurde (auto), geht ohne bestätigte Adresse
  const unverified = !startPassword && !row.user.emailVerifiedAt;
  return (
    <>
      <h1 className="font-display text-2xl font-semibold">Einladungen</h1>
      {invites.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Es gibt keine offenen Einladungen für dein Konto.</p>
      ) : (
        <>
          <p className="mt-1 mb-4 text-sm text-muted">
            Eine Praxis möchte dich in ihr Team aufnehmen. Erst wenn du annimmst, erhältst du dort Zugriff – und die Praxis sieht dich als Teammitglied.
            Kennst du die Praxis nicht, lehne ab.
          </p>
          {startPassword ? (
            <p className="mb-4 rounded-xl bg-warn-soft p-3 text-sm text-warn-soft-text">
              Du nutzt noch das Startpasswort der Praxis. Annehmen geht erst, wenn du ein eigenes Passwort festgelegt hast. Lehnst du die letzte Einladung ab, wird dein Konto gelöscht.
            </p>
          ) : null}
          {unverified && invites.some((i) => !i.auto) ? (
            <p className="mb-4 rounded-xl bg-warn-soft p-3 text-sm text-warn-soft-text">
              Bevor du annehmen kannst, bestätige kurz deine E-Mail-Adresse. So kann niemand anderes Einladungen annehmen, die an dich gerichtet sind.
            </p>
          ) : null}
          <ul className="flex flex-col gap-3">
            {invites.map((i) => (
              <li key={i.id} className="rounded-xl border border-border p-4">
                <p className="font-semibold wrap-break-word">{i.practice}</p>
                <p className="text-sm text-muted">
                  Rolle: {ROLE_LABELS[i.role as Role] ?? i.role} · eingeladen am {dateDe(i.createdAt)}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {startPassword ? (
                    <Link href={OWN_PASSWORD_PATH} className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:bg-primary-hover">Eigenes Passwort festlegen</Link>
                  ) : unverified && !i.auto ? (
                    <Link href="/login/email-bestaetigen" className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:bg-primary-hover">E-Mail-Adresse bestätigen</Link>
                  ) : (
                    <form action={respondInviteAction}>
                      <input type="hidden" name="id" value={i.id} />
                      <input type="hidden" name="answer" value="accept" />
                      <button type="submit" className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:bg-primary-hover">Annehmen</button>
                    </form>
                  )}
                  <form action={respondInviteAction}>
                    <input type="hidden" name="id" value={i.id} />
                    <input type="hidden" name="answer" value="decline" />
                    <button type="submit" className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold hover:bg-surface-2">Ablehnen</button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {hasPractice ? (
        <p className="mt-6 text-center text-sm">
          <Link href="/heute" className="font-semibold text-primary">Zurück zur Praxis</Link>
        </p>
      ) : (
        <LogoutForm action={logoutAction} className="mt-4">
          <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold text-muted hover:bg-surface-2 hover:text-text">
            Abmelden
          </button>
        </LogoutForm>
      )}
    </>
  );
}
