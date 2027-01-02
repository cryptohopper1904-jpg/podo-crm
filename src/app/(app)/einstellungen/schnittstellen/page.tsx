import Link from "next/link";
import { headers } from "next/headers";
import { and, eq, inArray } from "drizzle-orm";
import { ActionForm } from "@/components/action-form";
import { HashDetails } from "@/components/hash-details";
import { Badge, Card, CardTitle, Checkbox, Field, Input, Select, Table } from "@/components/ui";
import { db, withOrg } from "@/db";
import { integrationConnections, memberships, users } from "@/db/schema";
import { AI_APPROVAL_NO_SUPPORT, AI_APPROVAL_OWNER_ONLY, AI_APPROVAL_TEXT, aiApprovalInfo, aiApprovalProblem, isAiProvider } from "@/integrations/ai-approval";
import { HMAC_WEBHOOK_SECRET, PROVIDER_CATALOG, STATUS_LABEL, TOKEN_WEBHOOK_PROVIDERS } from "@/integrations/catalog";
import { fiscalLiveBlockedReason } from "@/integrations/tse";
import { requireAuth } from "@/lib/auth/session";
import { calendarToken } from "@/lib/calendar-token";
import { dateTimeDe } from "@/lib/format";
import { decryptSecret } from "@/lib/secrets";
import { hasOwnApiKey, recentSyncLog } from "@/server/integrations";
import { webhookStatus } from "@/server/webhooks";
import { calendarFeedLinkAction, saveIntegrationAction, testIntegrationAction } from "./actions";
import { MailCard } from "./mail-card";

export const metadata = { title: "Schnittstellen" };

const tone = { mock: "info", connected: "primary", error: "accent", disconnected: "neutral" } as const;

export default async function IntegrationsSettings() {
  const auth = await requireAuth("integrations.manage");
  const org = auth.organization.id;
  const rows = await withOrg(org, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.organizationId, org)));
  const log = await recentSyncLog(org, 15);
  const hooks = await webhookStatus(org);
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host") ?? "localhost"}`;
  const mockEnv = process.env.INTEGRATIONS_MODE === "mock";
  // Wer hat die KI-Bestätigung abgegeben? (nur Mitglieder dieser Praxis)
  const approverIds = [...new Set(rows.flatMap((r) => (isAiProvider(r.provider) ? [aiApprovalInfo(r.config as Record<string, unknown>, hasOwnApiKey(r.secretEnc, org))?.by] : [])).filter((x): x is string => !!x))];
  const approvers = approverIds.length
    ? await withOrg(org, (tx) =>
        tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.organizationId, org)))
          .where(inArray(users.id, approverIds)),
      )
    : [];

  // Kalender-Abo-Link: nur mit Zufallskomponente der Person (users.calendar_feed_nonce); ohne sie gibt es keinen Feed
  const [me] = await db.select({ nonce: users.calendarFeedNonce }).from(users).where(eq(users.id, auth.user.id)).limit(1);
  let feedUrl: string | null = null;
  let feedKeyMissing = false;
  if (me?.nonce) {
    try {
      feedUrl = `${origin}/api/calendar/${calendarToken(auth.user.id, me.nonce)}.ics`;
    } catch {
      feedKeyMissing = true;
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {mockEnv ? (
        <p className="rounded-xl bg-info-soft p-4 text-sm text-info-soft-text">
          Diese Installation läuft im Testmodus (INTEGRATIONS_MODE=mock): Alle Schnittstellen verwenden Testdaten, es wird nichts an Fremdsysteme gesendet.
        </p>
      ) : null}
      {fiscalLiveBlockedReason() ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-4 text-sm text-danger">
          <strong>Kasse/TSE: Echtbetrieb gesperrt.</strong> {fiscalLiveBlockedReason()}
        </p>
      ) : null}
      <p className="rounded-xl bg-warn-soft p-4 text-sm text-warn-soft-text">
        Für jede echte Schnittstelle, über die Patientendaten fließen, ist ein Auftragsverarbeitungsvertrag (AVV, Art. 28 DSGVO) nötig.
        Zugangsdaten werden verschlüsselt gespeichert und nie wieder angezeigt.
      </p>

      <MailCard auth={auth} />

      {PROVIDER_CATALOG.map((info) => {
        const row = rows.find((r) => r.provider === info.provider);
        const status = row?.status ?? "disconnected";
        let secretValues: Record<string, string> = {};
        if (row?.secretEnc) {
          try {
            secretValues = JSON.parse(decryptSecret(row.secretEnc, org));
          } catch {
            secretValues = {};
          }
        }
        // Nur Namen der hinterlegten Felder anzeigen – Werte nie (Ausnahme: Webhook-Token in der Webhook-Adresse)
        const storedKeys = Object.keys(secretValues);
        const cfg = (row?.config ?? {}) as Record<string, unknown>;
        // KI pausiert (Bestätigung gilt nicht mehr): Abschnitt offen zeigen, „Heute“ verweist hierher
        const approvalOpen = status === "connected" && isAiProvider(info.provider) && !!aiApprovalProblem(cfg, !!secretValues.apiKey);
        return (
          <HashDetails
            key={info.provider}
            id={info.provider}
            title={info.label}
            status={<Badge tone={tone[status]}>{STATUS_LABEL[status]}</Badge>}
            hint={approvalOpen ? "Bestätigung erneuern" : row?.lastError && status !== "error" ? "letzter Abruf mit Fehler" : null}
            defaultOpen={approvalOpen || status === "error" || (status !== "disconnected" && !!row?.lastError)}
          >
            <div>
            <p className="mb-2 text-sm">{info.description}</p>
            <p className="mb-4 text-sm text-muted"><strong>Datenschutz:</strong> {info.privacy}{info.docs ? <> · <a className="underline" href={info.docs} target="_blank" rel="noreferrer">Doku</a></> : null}</p>
            {row?.lastError ? <p className="mb-3 text-sm text-danger">Letzter Fehler: {row.lastError}</p> : null}
            {row?.lastSyncAt ? <p className="mb-3 text-[13px] text-muted">Zuletzt erfolgreich: {dateTimeDe(row.lastSyncAt)}</p> : null}
            {TOKEN_WEBHOOK_PROVIDERS.includes(info.provider) || HMAC_WEBHOOK_SECRET[info.provider] ? (
              <div className="mb-3 text-[13px] text-muted">
                Webhook-Adresse:{" "}
                {TOKEN_WEBHOOK_PROVIDERS.includes(info.provider) ? (
                  auth.support ? (
                    <span>im Support-Zugang nicht sichtbar (enthält ein geheimes Token)</span>
                  ) : secretValues.webhookToken ? (
                    <code className="break-all">{`${origin}/api/webhooks/${info.provider}?org=${org}&token=${secretValues.webhookToken}`}</code>
                  ) : (
                    <span>wird beim ersten Speichern erzeugt</span>
                  )
                ) : (
                  <code className="break-all">{`${origin}/api/webhooks/${info.provider}?org=${org}`}</code>
                )}
                <span className="block">
                  {TOKEN_WEBHOOK_PROVIDERS.includes(info.provider)
                    ? "Enthält ein geheimes Token – wie ein Passwort behandeln. Ohne gültiges Token werden Aufrufe abgelehnt."
                    : info.webhookNote ?? `Aufrufe werden nur mit gültiger Signatur angenommen – „${info.secretFields.find((f) => f.name === HMAC_WEBHOOK_SECRET[info.provider])?.label}“ ist Pflicht.`}
                </span>
              </div>
            ) : null}
            <ActionForm action={saveIntegrationAction}>
              <input type="hidden" name="provider" value={info.provider} />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Modus">
                  <Select name="status" defaultValue={status === "error" ? "connected" : status}>
                    <option value="disconnected">aus</option>
                    <option value="mock">Testmodus</option>
                    <option value="connected">verbunden (echt)</option>
                  </Select>
                </Field>
                {info.secretFields.map((f) => (
                  <Field key={f.name} label={f.label} hint={[f.hint, storedKeys.includes(f.name) ? "hinterlegt – leer lassen, um beizubehalten" : "nicht hinterlegt"].filter(Boolean).join(" · ")}>
                    <Input name={`secret_${f.name}`} type="password" autoComplete="off" placeholder={storedKeys.includes(f.name) ? "••••••••" : ""} />
                  </Field>
                ))}
                {info.configFields.map((f) => (
                  <Field key={f.name} label={f.label} hint={f.hint}>
                    <Input name={`config_${f.name}`} defaultValue={typeof cfg[f.name] === "string" ? (cfg[f.name] as string) : ""} placeholder={f.placeholder} />
                  </Field>
                ))}
              </div>
              {isAiProvider(info.provider) ? (
                (() => {
                  const ownKey = !!secretValues.apiKey;
                  const approval = aiApprovalInfo(cfg, ownKey);
                  const by = approval ? approvers.find((a) => a.id === approval.by)?.name : null;
                  const problem = aiApprovalProblem(cfg, ownKey);
                  const mayApprove = auth.role === "owner" && !auth.support;
                  return (
                    <div className="rounded-xl border border-border bg-surface-2 px-4 py-2">
                      {/* Nie vorbelegt: Ankreuzen = neue Bestätigung (für das eingetragene Ziel). Eine gültige Bestätigung bleibt ohne Häkchen bestehen, solange das Ziel gleich bleibt. */}
                      <Checkbox
                        name="dataProcessingApproved"
                        disabled={!mayApprove}
                        label={<><strong>Pflicht für „verbunden (echt)“:</strong> {AI_APPROVAL_TEXT}</>}
                      />
                      <p className="pb-2 text-[13px] text-muted">
                        {approval
                          ? `Bestätigt am ${dateTimeDe(approval.at)}${by ? ` von ${by}` : ""} für ${approval.baseUrl ? new URL(approval.baseUrl).host : "den Plattform-Anbieter"}${approval.model ? ` (Modell ${approval.model})` : ""}${approval.ownKey ? " mit eigenem API-Schlüssel" : ""}. Häkchen nur setzen, um neu zu bestätigen; bei geänderter Basis-URL, geändertem Modell oder neuem bzw. gelöschtem API-Schlüssel ist eine neue Bestätigung nötig.`
                          : problem === "version"
                            ? "Die frühere Bestätigung gilt nicht mehr (neuer Wortlaut) – bitte erneut bestätigen, sonst bleibt der Anbieter gesperrt."
                            : problem === "target"
                              ? "Die frühere Bestätigung galt für ein anderes Ziel (Basis-URL, Modell oder API-Schlüssel) – bitte für das eingetragene Ziel neu bestätigen."
                              : "Noch nicht bestätigt – ohne Häkchen lässt sich der echte Anbieter nicht einschalten."}
                        {!mayApprove ? ` ${auth.support ? AI_APPROVAL_NO_SUPPORT : AI_APPROVAL_OWNER_ONLY}` : ""}
                      </p>
                    </div>
                  );
                })()
              ) : null}
              {TOKEN_WEBHOOK_PROVIDERS.includes(info.provider) && secretValues.webhookToken ? (
                <Checkbox name="rotateWebhookToken" label="Webhook-Token neu erzeugen (alte Adresse wird ungültig)" />
              ) : null}
              {storedKeys.length ? (
                <div className="flex flex-wrap gap-4">
                  {info.secretFields.filter((f) => storedKeys.includes(f.name)).map((f) => (
                    <Checkbox key={f.name} name={`clear_${f.name}`} label={`${f.label} löschen`} />
                  ))}
                </div>
              ) : null}
            </ActionForm>
            <div className="mt-3">
              <ActionForm action={testIntegrationAction} submit="Verbindung testen" className="flex flex-col gap-2">
                <input type="hidden" name="provider" value={info.provider} />
              </ActionForm>
            </div>
            </div>
          </HashDetails>
        );
      })}

      <Card>
        <CardTitle>Kalender-Feed (iCal, ausgehend)</CardTitle>
        <p className="mb-2 text-sm">Deine Termine in Apple-, Google- oder Outlook-Kalender abonnieren. Der Feed enthält keine Namen – nur Initialen und Leistung.</p>
        <p className="mb-2 text-sm text-muted">Doctolib- oder Google-Termine <em>in</em> PodoHero übernehmen: <Link href="/einstellungen/kalender-abo" className="font-semibold underline">Einstellungen → Kalender-Abo</Link>.</p>
        {feedKeyMissing ? (
          <p className="text-sm text-danger">APP_ENCRYPTION_KEY fehlt – Feed nicht verfügbar.</p>
        ) : feedUrl ? (
          <code className="block break-all rounded-xl bg-surface-2 p-3 text-xs">{feedUrl}</code>
        ) : (
          <p className="rounded-xl bg-info-soft p-3 text-sm text-info-soft-text">
            Für dein Konto ist kein Abo-Link aktiv. Früher erzeugte Links wurden aus Sicherheitsgründen deaktiviert (sie ließen sich nicht widerrufen) –
            erzeuge hier einen neuen Link und trage ihn in deiner Kalender-App ein.
          </p>
        )}
        {auth.support ? null : (
          <div className="mt-3 flex flex-wrap gap-3">
            <ActionForm action={calendarFeedLinkAction} submit={feedUrl ? "Link neu erzeugen" : "Link erzeugen"} className="flex flex-col gap-2">
              <input type="hidden" name="intent" value="new" />
            </ActionForm>
            {feedUrl ? (
              <ActionForm action={calendarFeedLinkAction} submit="Feed abschalten" className="flex flex-col gap-2">
                <input type="hidden" name="intent" value="off" />
              </ActionForm>
            ) : null}
          </div>
        )}
        <p className="mt-2 text-[13px] text-muted">
          Den Link wie ein Passwort behandeln und nicht weitergeben. „Link neu erzeugen“ macht den bisherigen Link ungültig; beim Sperren des Zugangs und
          beim Ändern oder Zurücksetzen des Passworts wird er automatisch verworfen.
        </p>
      </Card>

      <HashDetails id="ereignisse" title="Eingehende Ereignisse (Webhooks)" status={hooks.counts.dead ? <Badge tone="accent">aufgegeben: {hooks.counts.dead}</Badge> : null} defaultOpen={hooks.problems.length > 0}>
        <div>
        <p className="mb-3 text-sm text-muted">
          Zahlungen und Nachrichten werden erst gespeichert und dann verarbeitet. Schlägt die Verarbeitung fehl, wird sie automatisch wiederholt
          (bis zu 6 Versuche über etwa 2,5 Stunden); danach erscheint ein Hinweis im Posteingang. Inhalte werden nach erfolgreicher Verarbeitung gelöscht,
          die Einträge nach 30 Tagen.
        </p>
        <div className="mb-3 flex flex-wrap gap-2 text-sm">
          <Badge tone="primary">verarbeitet: {hooks.counts.done ?? 0}</Badge>
          <Badge tone="info">in Arbeit: {(hooks.counts.pending ?? 0) + (hooks.counts.processing ?? 0)}</Badge>
          <Badge tone="warn">Wiederholung geplant: {hooks.counts.failed ?? 0}</Badge>
          <Badge tone="accent">aufgegeben: {hooks.counts.dead ?? 0}</Badge>
        </div>
        {hooks.problems.length ? (
          <Table label="Eingehende Ereignisse">
            <thead><tr><th scope="col">Eingang</th><th scope="col">Schnittstelle</th><th scope="col">Status</th><th scope="col">Versuche</th><th scope="col">Nächster Versuch</th><th scope="col">Fehler</th></tr></thead>
            <tbody>
              {hooks.problems.map((h) => (
                <tr key={h.id}>
                  <td className="whitespace-nowrap text-sm tabular-nums">{dateTimeDe(h.receivedAt)}</td>
                  <td className="text-sm">{PROVIDER_CATALOG.find((p) => p.provider === h.provider)?.label ?? h.provider}</td>
                  <td className="text-sm">{{ pending: "wartet", processing: "in Arbeit", failed: "Wiederholung", dead: "aufgegeben" }[h.status] ?? h.status}</td>
                  <td className="text-sm tabular-nums">{h.attempts}</td>
                  <td className="whitespace-nowrap text-sm tabular-nums">{h.nextAttemptAt ? dateTimeDe(h.nextAttemptAt) : "–"}</td>
                  <td className="text-sm text-muted">{h.error ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
        </div>
      </HashDetails>

      <HashDetails id="synchronisationen" title="Letzte Synchronisationen" status={log.some((l) => !l.ok) ? <Badge tone="accent">mit Fehlern</Badge> : null}>
        {log.length === 0 ? (
          <p className="text-sm text-muted">Noch keine Einträge.</p>
        ) : (
          <Table label="Letzte Synchronisationen">
            <thead><tr><th scope="col">Zeit</th><th scope="col">Schnittstelle</th><th scope="col">Richtung</th><th scope="col">Ergebnis</th><th scope="col">Meldung</th></tr></thead>
            <tbody>
              {log.map((l) => (
                <tr key={l.id}>
                  <td className="whitespace-nowrap text-sm tabular-nums">{dateTimeDe(l.at)}</td>
                  <td className="text-sm">{PROVIDER_CATALOG.find((p) => p.provider === l.provider)?.label ?? l.provider}</td>
                  <td className="text-sm">{l.direction}</td>
                  <td>{l.ok ? <Badge tone="primary">ok</Badge> : <Badge tone="accent">Fehler</Badge>}</td>
                  <td className="text-sm text-muted">{l.message ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </HashDetails>
    </div>
  );
}
