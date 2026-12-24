import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Badge, Card, Checkbox, Empty, Field, Input, Table } from "@/components/ui";
import { MailBlockedNotice } from "@/components/mail-blocked-notice";
import { requireAuth } from "@/lib/auth/session";
import { dateDe, dateTimeDe } from "@/lib/format";
import { CHANNEL_LABEL, REMINDER_KIND_LABEL, REMINDER_STATUS_LABEL } from "@/lib/reminders";
import { listReminderLog, loadReminderSettings, recallGaps } from "@/server/reminders";
import { remindersWithoutMail } from "@/server/mail-status";
import { saveReminderSettingsAction } from "./actions";
import { RunNowButton } from "./run-now";

export const metadata = { title: "Erinnerungen" };

const TONE: Record<string, "primary" | "warn" | "neutral" | "accent"> = { sent: "primary", pending: "warn", skipped: "neutral", failed: "accent", deferred: "warn", unclear: "warn" };

export default async function ReminderSettingsPage() {
  const auth = await requireAuth("settings.manage");
  const s = await loadReminderSettings(auth);
  const gaps = s.recall ? await recallGaps(auth) : null;
  const canOpen = auth.can("patients.read");
  const log = await listReminderLog(auth, 50);
  const mailBlocked = await remindersWithoutMail(auth);
  const cronReady = !!process.env.CRON_SECRET;

  return (
    <div className="flex flex-col gap-6">
      {mailBlocked ? <MailBlockedNotice canConnect={auth.can("integrations.manage")} /> : null}
      <Card>
        <h2 className="mb-1 font-display text-lg font-semibold">Automatische Erinnerungen</h2>
        <p className="mb-4 text-sm text-muted">
          Versand nur an Personen mit passender Einwilligung (Terminerinnerung per E-Mail/SMS bzw. WhatsApp) – bevorzugter Kanal zuerst.
          Die Texte enthalten keine Leistungs- oder Gesundheitsangaben. Jede Nachricht wird höchstens einmal versendet.
        </p>
        <ActionForm action={saveReminderSettingsAction}>
          <Checkbox name="r24" defaultChecked={s.r24} label="Terminerinnerung ca. 24 Stunden vorher (geplante/bestätigte Termine)" />
          <Checkbox name="recall" defaultChecked={s.recall} label="Rückholung bei überfälligen Patient:innen (höchstens alle 30 Tage) – nur mit der eigenen Einwilligung „Hinweise auf fällige Folgetermine“" />
          <Checkbox name="braceCheck" defaultChecked={s.braceCheck} label="Erinnerung bei laufender Spangenbehandlung ohne Termin seit über 4 Wochen (nach 12 Wochen ohne Behandlung nur noch mit der Einwilligung für Folgetermine)" />
          <Field label="Rückhol-Intervall" hint="Standard für die Rückholung. Gilt, wenn in der Akte kein eigenes Intervall steht. Überfällig = Intervall + 2 Wochen." className="max-w-xs">
            <Input suffix="Wochen" type="number" name="recallAfterWeeks" min={2} max={104} defaultValue={s.recallAfterWeeks} />
          </Field>
        </ActionForm>
      </Card>

      {gaps?.total ? (
        <Card>
          <h2 className="mb-1 font-display text-lg font-semibold">Bekommen keine Rückholung ({gaps.total})</h2>
          <p className="mb-3 text-sm text-muted">
            Diese Personen sind überfällig, werden aber nicht angeschrieben. Die Zustimmung zu Terminerinnerungen reicht für die Rückholung nicht aus.
          </p>
          <ul className="mb-4 list-disc space-y-1 pl-5 text-sm">
            <li>So holst du die Einwilligung nach: Frag beim nächsten Besuch oder Anruf und trag sie in der Akte unter „Einwilligungen“ ein.</li>
            <li>Im Online-Anamnesebogen gibt es dafür ein eigenes, freiwilliges Kästchen.</li>
            <li>Bitte nicht extra per E-Mail oder SMS danach fragen – genau dafür fehlt die Zustimmung noch.</li>
          </ul>
          <Table label="Überfällige Personen ohne Rückholung">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Letzter Besuch</th>
                <th scope="col">Es fehlt</th>
              </tr>
            </thead>
            <tbody>
              {gaps.rows.map((g) => (
                <tr key={g.patientId}>
                  <td>{canOpen ? <Link href={`/kunden/${g.patientId}#einwilligungen`} className="inline-flex min-h-11 items-center font-semibold text-primary">{g.name}</Link> : g.name}</td>
                  <td className="tabular-nums">{dateDe(g.last)}</td>
                  <td>{g.reason === "consent" ? "Einwilligung für Folgetermine" : "Versandweg: Einwilligung für E-Mail, SMS oder WhatsApp und passende Adresse bzw. Mobilnummer"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
          {gaps.total > gaps.rows.length ? <p className="mt-3 text-sm text-muted">Angezeigt werden die {gaps.rows.length} Personen mit dem jüngsten Besuch.</p> : null}
        </Card>
      ) : null}

      <Card>
        <h2 className="mb-1 font-display text-lg font-semibold">Zeitplan</h2>
        <p className="mb-3 text-sm text-muted">
          {cronReady
            ? "Der Erinnerungsdienst läuft alle 15 Minuten (Cron-Container bzw. Vercel Cron)."
            : "Der automatische Lauf ist auf diesem Server nicht eingerichtet (CRON_SECRET fehlt) – bitte an den Support wenden."}
        </p>
        <RunNowButton />
      </Card>

      <section>
        <h2 className="mb-3 font-display text-lg font-semibold">Letzte 50 Einträge</h2>
        {log.length === 0 ? (
          <Empty title="Noch keine Erinnerungen versendet" />
        ) : (
          <Table label="Letzte Erinnerungen">
            <thead>
              <tr>
                <th scope="col">Zeit</th>
                <th scope="col">Art</th>
                <th scope="col">Person</th>
                <th scope="col">Kanal</th>
                <th scope="col">Status</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {log.map(({ log: l, firstName, lastName }) => (
                <tr key={l.id}>
                  <td className="tabular-nums">{dateTimeDe(l.at)}</td>
                  <td>{REMINDER_KIND_LABEL[l.kind] ?? l.kind}</td>
                  <td>{lastName ? [firstName, lastName].filter(Boolean).join(" ") : "–"}</td>
                  <td>{CHANNEL_LABEL[l.channel] ?? l.channel}</td>
                  <td><Badge tone={TONE[l.status] ?? "neutral"}>{REMINDER_STATUS_LABEL[l.status] ?? l.status}</Badge></td>
                  <td className="text-sm text-muted">{l.detail ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </div>
  );
}
