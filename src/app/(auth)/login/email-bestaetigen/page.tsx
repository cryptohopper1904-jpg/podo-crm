import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, OWN_PASSWORD_PATH } from "@/lib/auth/session";
import { ConfirmForm, SendLinkForm } from "./forms";

export const metadata = { title: "E-Mail-Adresse bestätigen", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/**
 * E-Mail-Adresse des eigenen Kontos bestätigen (src/server/email-verification.ts). Ohne Anmeldung nur ein Hinweis – ob der
 * Link gültig ist, erfährt man erst mit der Sitzung des Kontos, zu dem er gehört.
 */
export default async function ConfirmEmailPage(props: PageProps<"/login/email-bestaetigen">) {
  const sp = await props.searchParams;
  const token = typeof sp.token === "string" ? sp.token : "";
  const row = await getSession();
  const title = <h1 className="font-display text-2xl font-semibold">E-Mail-Adresse bestätigen</h1>;
  if (!row || !row.session.verified) {
    return (
      <>
        {title}
        <p className="mt-2 text-sm text-muted">Melde dich zuerst mit deinem Konto an und öffne danach den Link aus der E-Mail noch einmal im selben Browser.</p>
        <p className="mt-6 text-center text-sm">
          <Link href="/login" className="inline-flex min-h-11 items-center font-semibold text-primary">Zur Anmeldung</Link>
        </p>
      </>
    );
  }
  if (row.user.mustChangePassword) redirect(OWN_PASSWORD_PATH);
  const verified = !!row.user.emailVerifiedAt;
  return (
    <>
      {title}
      {verified ? (
        <p role="status" className="mt-2 text-sm">Die Adresse <strong className="wrap-break-word">{row.user.email}</strong> ist bestätigt.</p>
      ) : (
        <>
          <p className="mt-2 mb-4 text-sm text-muted">
            Dein Konto: <strong className="wrap-break-word text-text">{row.user.email}</strong>. Die Bestätigung schützt dich davor, dass jemand anderes Einladungen annimmt, die an deine Adresse gerichtet sind.
          </p>
          {token ? <ConfirmForm token={token} /> : <SendLinkForm />}
          {token ? (
            <p className="mt-4 text-center text-sm">
              <Link href="/login/email-bestaetigen" className="inline-flex min-h-11 items-center font-semibold text-primary">Neuen Link anfordern</Link>
            </p>
          ) : null}
        </>
      )}
      <p className="mt-4 text-center text-sm">
        <Link href={row.session.organizationId ? "/heute" : "/login/einladungen"} className="inline-flex min-h-11 items-center font-semibold text-primary">{row.session.organizationId ? "Zurück zur Praxis" : "Zurück zu den Einladungen"}</Link>
      </p>
    </>
  );
}
