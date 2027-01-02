import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import { dateDe } from "@/lib/format";
import { requirePlatformAdmin } from "@/server/platform";
import { listPlatformAdmins } from "@/server/platform-admins";
import { ResetButton } from "../reset-button";
import { AddAdminForm, RemoveAdminForm } from "./forms";

export const metadata = { title: "Benutzer" };

export default async function PlatformUsersPage() {
  const row = await requirePlatformAdmin();
  const admins = await listPlatformAdmins();
  const owner = row.user.isPlatformOwner;
  return (
    <div className="mx-auto max-w-4xl">
      <p className="text-sm text-muted"><Link href="/admin" className="font-semibold text-primary">Admin</Link> / Benutzer</p>
      <h1 className="font-display text-3xl font-semibold">Benutzer</h1>
      <p className="mt-1 text-sm text-muted">
        Admins verwalten alle Praxen, Tarife und den Vertrieb. Patientendaten sehen sie nur, wenn die Praxis den Support-Zugriff freigibt. Ohne
        Zwei-Faktor-Anmeldung bleibt die Konsole gesperrt.
      </p>
      <Card className="mt-6">
        <h2 className="font-display text-xl font-semibold">Admins</h2>
        <ul className="mt-3 divide-y divide-border">
          {admins.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{a.name}</span>
                {a.owner ? <Badge tone="primary">Hauptadmin</Badge> : <Badge tone="info">Admin</Badge>}
                {a.totpEnabled ? null : <Badge tone="warn">Zwei-Faktor fehlt noch</Badge>}
              </div>
              <p className="break-all text-sm text-muted">{a.email} · {a.lastLoginAt ? `zuletzt angemeldet am ${dateDe(a.lastLoginAt)}` : "noch nie angemeldet"}</p>
              {owner && !a.owner ? (
                <>
                  <ResetButton userId={a.id} label={a.email} />
                  <RemoveAdminForm userId={a.id} name={a.name} />
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      {owner ? (
        <Card className="mt-6">
          <h2 className="font-display text-xl font-semibold">Admin hinzufügen</h2>
          <p className="mt-1 text-sm text-muted">Neue Personen bekommen einen Link per E-Mail und legen ihr Passwort selbst fest.</p>
          <AddAdminForm />
        </Card>
      ) : (
        <p className="mt-6 text-sm text-muted">Nur der Hauptadmin kann Admins hinzufügen oder entfernen.</p>
      )}
    </div>
  );
}
