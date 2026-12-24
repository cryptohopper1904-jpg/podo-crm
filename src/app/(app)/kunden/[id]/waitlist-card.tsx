import Link from "next/link";
import { and, asc, eq, inArray } from "drizzle-orm";
import { withOrg } from "@/db";
import { services } from "@/db/schema";
import { Card, CardTitle, Checkbox, Input } from "@/components/ui";
import type { AuthContext } from "@/lib/auth/session";
import { dateDe } from "@/lib/format";
import { DAYPART_LABEL, DAYPARTS, notifyLabel } from "@/lib/waitlist";
import { listWaitlist } from "@/server/waitlist";
import { addWaitlistAction, resolveWaitlistAction } from "./waitlist-actions";
import { ActionForm } from "@/components/action-form";

/** ganze Beschriftung als Trefffläche, 44 px hoch */
const checkCls = "flex min-h-11 cursor-pointer items-center gap-2 pr-2";
const WD = ["Mo", "Di", "Mi", "Do", "Fr", "Sa"];

/**
 * Warteliste je Person: wird ein passender Termin frei (Absage durch Praxis oder Patientenportal), bekommt die
 * Person – nur mit festgehaltenem Benachrichtigungswunsch und Einwilligung für den Weg – automatisch ein Einmal-Angebot; sonst Vorschlag im Posteingang.
 */
export async function WaitlistCard({ auth, patientId }: { auth: AuthContext; patientId: string }) {
  const org = auth.organization.id;
  const [entries, svc] = [
    await listWaitlist(auth, patientId),
    await withOrg(org, (tx) =>
      tx
        .select({ id: services.id, name: services.name })
        .from(services)
        .where(and(eq(services.organizationId, org), eq(services.active, true), inArray(services.category, ["treatment", "cosmetic", "brace"])))
        .orderBy(asc(services.name)),
    ),
  ];
  return (
    <Card>
      <CardTitle action={<Link href="/kalender/warteliste" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary">Alle Einträge</Link>}>Warteliste</CardTitle>
      {entries.length ? (
        <ul className="mb-3 flex flex-col gap-2">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-2 rounded-xl bg-surface-2 p-3 text-sm">
              <span>
                <span className="font-semibold">{e.label}</span>
                <span className="block text-muted">seit {dateDe(e.createdAt)}{e.note ? ` · ${e.note}` : ""}</span>
                <span className="block text-muted">{notifyLabel(e.notifyWanted)}</span>
              </span>
              <form action={resolveWaitlistAction}>
                <input type="hidden" name="id" value={e.id} />
                <input type="hidden" name="patientId" value={patientId} />
                <button type="submit" className="min-h-11 cursor-pointer rounded-xl px-3 text-sm font-semibold text-primary hover:bg-surface">erledigt</button>
              </form>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-muted">Nicht auf der Warteliste.</p>
      )}
      <details>
        <summary className="touch-target cursor-pointer text-sm font-semibold text-primary">Auf die Warteliste setzen</summary>
        <ActionForm action={addWaitlistAction} submit="Eintragen" variant="secondary" className="mt-3 flex flex-col gap-3 text-sm">
          <input type="hidden" name="patientId" value={patientId} />
          {/* key an den Feldern statt am Formular: nach dem Eintragen leer, die Erfolgsmeldung bleibt stehen */}
          <div key={entries.length} className="flex flex-col gap-3">
            <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
              <legend className="mb-1 font-semibold">Leistung (leer = egal)</legend>
              {svc.map((s) => (
                <label key={s.id} className={checkCls}><input type="checkbox" className="size-5" name="serviceId" value={s.id} /> {s.name}</label>
              ))}
            </fieldset>
            <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
              <legend className="mb-1 font-semibold">Wochentage (leer = egal)</legend>
              {WD.map((d, i) => (
                <label key={d} className={checkCls}><input type="checkbox" className="size-5" name="weekday" value={i + 1} /> {d}</label>
              ))}
            </fieldset>
            <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
              <legend className="mb-1 font-semibold">Tageszeit (leer = egal)</legend>
              {DAYPARTS.map((d) => (
                <label key={d} className={checkCls}><input type="checkbox" className="size-5" name="daypart" value={d} /> {DAYPART_LABEL[d]}</label>
              ))}
            </fieldset>
            <Input name="note" maxLength={500} placeholder="Notiz (optional, keine Diagnosen)" aria-label="Notiz" />
            <Checkbox name="notify" label="Die Person hat darum gebeten, eine Nachricht zu bekommen, sobald ein passender Termin frei wird." />
          </div>
          <p className="text-[13px] leading-5 text-muted">Bitte vorher fragen. Die Nachricht geht nur raus, wenn der Haken gesetzt ist und in der Akte eine Einwilligung für den Weg steht (Terminerinnerung per E-Mail oder SMS, Kontakt über WhatsApp). Sonst bekommst du einen Anruf-Vorschlag im Posteingang.</p>
        </ActionForm>
      </details>
    </Card>
  );
}
