import { desc, eq } from "drizzle-orm";
import { Table } from "@/components/ui";
import { withOrg } from "@/db";
import { auditLog, users } from "@/db/schema";
import { requireAuth } from "@/lib/auth/session";
import { dateTimeDe } from "@/lib/format";

export const metadata = { title: "Zugriffsprotokoll" };

/** Einladungen: ältere Einträge nennen noch die Person bzw. ihre Benutzer-ID – beides nicht anzeigen (fremdes Konto) */
const declined = (action: string) => action === "member.invite_declined";
const hidesUser = (l: { action: string; entity: string | null }) => l.entity === "user" && l.action.startsWith("member.invite");

export default async function AuditPage() {
  const auth = await requireAuth("audit.read");
  const org = auth.organization.id;
  const rows = await withOrg(org, (tx) => tx
    .select({ l: auditLog, name: users.name })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .where(eq(auditLog.organizationId, auth.organization.id))
    .orderBy(desc(auditLog.at))
    .limit(300));
  return (
    <>
      <p className="mb-4 text-sm text-muted">Jeder Zugriff auf Patientenakten, Fotos und Doku wird protokolliert (unveränderbar). Die letzten 300 Einträge:</p>
      <Table label="Zugriffsprotokoll">
        <thead><tr><th scope="col">Zeit</th><th scope="col">Person</th><th scope="col">Aktion</th><th scope="col">Objekt</th><th scope="col">IP</th></tr></thead>
        <tbody>
          {rows.map(({ l, name }) => (
            <tr key={l.id}>
              <td className="whitespace-nowrap text-sm tabular-nums">{dateTimeDe(l.at)}</td>
              <td className="text-sm">{declined(l.action) ? "Eingeladene Person" : (name ?? "System")}</td>
              <td className="font-mono text-sm">{l.action}</td>
              <td className="font-mono text-[13px] text-muted">{l.entity && !hidesUser(l) ? `${l.entity}:${l.entityId?.slice(0, 8)}` : "–"}</td>
              <td className="text-[13px] text-muted">{(declined(l.action) ? null : l.ip) ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
