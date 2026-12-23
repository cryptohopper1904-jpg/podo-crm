"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, withOrg } from "@/db";
import { integrationConnections, users } from "@/db/schema";
import { newCalendarNonce } from "@/lib/calendar-token";
import { isAiProvider, nextAiApproval } from "@/integrations/ai-approval";
import { PROVIDER_CATALOG, TOKEN_WEBHOOK_PROVIDERS } from "@/integrations/catalog";
import { assertPublicHost, assertPublicUrl, UnsafeTargetError } from "@/integrations/net-guard";
import { supportTargetProblem, targetChanged as configTargetChanged } from "@/integrations/support-guard";
import { testConnection } from "@/integrations/test-connection";
import { audit } from "@/lib/audit";
import { requireAuth } from "@/lib/auth/session";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { loadConnection, logSync } from "@/server/integrations";

export type IntegrationState = { error?: string; ok?: string } | undefined;

const providerSchema = z.enum(PROVIDER_CATALOG.map((p) => p.provider) as [string, ...string[]]);

export async function saveIntegrationAction(_: IntegrationState, form: FormData): Promise<IntegrationState> {
  const auth = await requireAuth("integrations.manage");
  const org = auth.organization.id;
  const provider = providerSchema.safeParse(form.get("provider"));
  const status = z.enum(["disconnected", "mock", "connected"]).safeParse(form.get("status"));
  if (!provider.success || !status.success) return { error: "Ungültige Eingabe." };
  const info = PROVIDER_CATALOG.find((p) => p.provider === provider.data)!;

  const [existing] = await withOrg(org, (tx) =>
    tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, info.provider))),
  );

  // Geheimnisse: nur neu eingegebene Felder überschreiben, bestehende behalten
  let secret: Record<string, string> = {};
  if (existing?.secretEnc) {
    try {
      secret = JSON.parse(decryptSecret(existing.secretEnc, org));
    } catch {
      secret = {};
    }
  }
  let secretChanged = false;
  // eigener API-Schlüssel vorher (für KI-Anbieter: neuer bzw. gelöschter Schlüssel = anderes Ziel)
  const oldOwnKey = typeof secret.apiKey === "string" && secret.apiKey.trim() !== "";
  let apiKeyChanged = false;
  for (const f of info.secretFields) {
    const v = String(form.get(`secret_${f.name}`) ?? "").trim();
    if (v) {
      if (f.name === "apiKey" && secret.apiKey !== v) apiKeyChanged = true;
      secret[f.name] = v;
      secretChanged = true;
    }
    if (form.get(`clear_${f.name}`) === "on") {
      if (f.name === "apiKey" && secret.apiKey !== undefined) apiKeyChanged = true;
      delete secret[f.name];
      secretChanged = true;
    }
  }
  const oldConfig = (existing?.config ?? {}) as Record<string, unknown>;
  const config: Record<string, unknown> = { ...oldConfig };
  for (const f of info.configFields) {
    const v = String(form.get(`config_${f.name}`) ?? "").trim().slice(0, 300);
    if (v) config[f.name] = v;
    else delete config[f.name];
  }

  // Support-Zugang: Geheimnisse, Ziele, Kennungen und Webhook-Token nicht ändern (src/integrations/support-guard.ts) –
  // vor der Adressprüfung, damit im Support-Modus auch keine Namensauflösung fremder Ziele ausgelöst wird
  const supportProblem = supportTargetProblem({ support: !!auth.support, oldConfig, config, secretChanged, rotateWebhookToken: form.get("rotateWebhookToken") === "on" });
  if (supportProblem) return { error: supportProblem };

  // SSRF-Schutz: frei wählbare Ziele müssen öffentliche https-Adressen bzw. Hosts sein
  try {
    if (typeof config.baseUrl === "string") config.baseUrl = (await assertPublicUrl(config.baseUrl)).toString().replace(/\/$/, "");
    for (const k of ["smtpHost", "imapHost", "pop3Host"]) if (typeof config[k] === "string") await assertPublicHost(config[k] as string);
  } catch (e) {
    return { error: e instanceof UnsafeTargetError ? e.message : "Ziel-Adresse nicht erlaubt." };
  }
  // Ziel geändert → bisher hinterlegte Zugangsdaten verwerfen (sonst könnte man sie an einen fremden Server umleiten)
  const targetChanged = configTargetChanged(oldConfig, config);
  if (targetChanged && existing?.secretEnc) {
    const fresh: Record<string, string> = {};
    for (const f of info.secretFields) {
      const v = String(form.get(`secret_${f.name}`) ?? "").trim();
      if (v) fresh[f.name] = v;
    }
    if (secret.webhookToken) fresh.webhookToken = secret.webhookToken;
    secret = fresh;
    secretChanged = true;
  }

  // Webhook-Token für Anbieter ohne eigene Signatur (lexoffice, SMS, Telefonagent) – nicht im Support-Zugang erzeugen
  if (!auth.support && TOKEN_WEBHOOK_PROVIDERS.includes(info.provider) && (!secret.webhookToken || form.get("rotateWebhookToken") === "on")) {
    secret.webhookToken = randomBytes(32).toString("base64url");
    secretChanged = true;
  }
  // Externer KI-Anbieter: Pflicht-Bestätigung (AVV mit § 203, EU/EWR, Zero Data Retention/kein Training, Patienteninfo) –
  // ohne gültige Bestätigung wird „verbunden (echt)“ abgelehnt. Neue Bestätigung nur durch die Inhaber:in, nie im
  // Support-Zugang; gespeichert mit Zeitpunkt, Benutzer, Textversion und Ziel (src/integrations/ai-approval.ts).
  // Zielwechsel (baseUrl/Host, Modell, neuer oder gelöschter API-Schlüssel) verwirft eine bestehende Bestätigung.
  let approvalChanged = false;
  if (isAiProvider(info.provider)) {
    const ownKey = typeof secret.apiKey === "string" && secret.apiKey.trim() !== "";
    const a = nextAiApproval(oldConfig, config, {
      status: status.data,
      checked: form.get("dataProcessingApproved") === "on",
      userId: auth.user.id,
      role: auth.role,
      support: !!auth.support,
      targetChanged: targetChanged || apiKeyChanged,
      oldOwnKey,
      ownKey,
    });
    if ("error" in a) return { error: a.error };
    config.dataProcessingApproved = a.dataProcessingApproved;
    if (a.dataProcessingApproval) config.dataProcessingApproval = a.dataProcessingApproval;
    else delete config.dataProcessingApproval;
    approvalChanged = a.changed;
  }

  const values = {
    status: status.data,
    config,
    secretEnc: Object.keys(secret).length ? encryptSecret(JSON.stringify(secret), org) : null,
    lastError: status.data === "connected" ? existing?.lastError ?? null : null,
    updatedAt: new Date(),
  };
  await withOrg(org, (tx) =>
    tx
      .insert(integrationConnections)
      .values({ organizationId: org, provider: info.provider, ...values })
      .onConflictDoUpdate({ target: [integrationConnections.organizationId, integrationConnections.provider], set: values }),
  );
  await audit({
    organizationId: org,
    userId: auth.user.id,
    action: "integration.save",
    entity: "integration",
    entityId: info.provider,
    meta: {
      status: status.data,
      secretChanged,
      configKeys: Object.keys(config),
      ...(isAiProvider(info.provider) ? { aiApproved: config.dataProcessingApproved === true, aiApprovalChanged: approvalChanged } : {}),
    },
  });
  revalidatePath("/einstellungen/schnittstellen");
  return { ok: targetChanged && existing?.secretEnc ? `${info.label} gespeichert. Ziel geändert – bitte Zugangsdaten neu eingeben.` : `${info.label} gespeichert.` };
}

export async function testIntegrationAction(_: IntegrationState, form: FormData): Promise<IntegrationState> {
  const auth = await requireAuth("integrations.manage");
  const org = auth.organization.id;
  const provider = providerSchema.safeParse(form.get("provider"));
  if (!provider.success) return { error: "Ungültige Schnittstelle." };
  const p = provider.data as (typeof PROVIDER_CATALOG)[number]["provider"];
  const conn = await loadConnection(org, p);
  const res = await testConnection(p, conn ?? { status: "disconnected", organizationId: org });
  await logSync(org, p, { direction: "test", ok: res.ok, message: res.detail });
  if (conn) {
    await withOrg(org, (tx) =>
      tx
        .update(integrationConnections)
        .set(
          res.ok
            ? { lastError: null, lastSyncAt: new Date(), ...(conn.status === "error" ? { status: "connected" as const } : {}) }
            : { lastError: res.detail, ...(conn.status === "connected" ? { status: "error" as const } : {}) },
        )
        .where(and(eq(integrationConnections.organizationId, org), eq(integrationConnections.provider, p))),
    );
  }
  await audit({ organizationId: org, userId: auth.user.id, action: "integration.test", entity: "integration", entityId: p, meta: { ok: res.ok } });
  revalidatePath("/einstellungen/schnittstellen");
  return res.ok ? { ok: res.message } : { error: res.message };
}

/**
 * Kalender-Abo-Link (ausgehender iCal-Feed) des eigenen Kontos erzeugen bzw. neu erzeugen: neue Zufallskomponente –
 * ein bisheriger Link ist damit sofort ungültig. `intent=off` schaltet den Feed ab.
 */
export async function calendarFeedLinkAction(_: IntegrationState, form: FormData): Promise<IntegrationState> {
  const auth = await requireAuth();
  // im Support-Modus handelt ein Plattform-Admin – der Link gehört zur Person, nicht zur Praxis
  if (auth.support) return { error: "Im Support-Modus nicht möglich." };
  const off = form.get("intent") === "off";
  await db.update(users).set({ calendarFeedNonce: off ? null : newCalendarNonce() }).where(eq(users.id, auth.user.id));
  await audit({ organizationId: auth.organization.id, userId: auth.user.id, action: off ? "calendar_feed.disabled" : "calendar_feed.link_created" });
  revalidatePath("/einstellungen/schnittstellen");
  return { ok: off ? "Kalender-Feed abgeschaltet – der bisherige Link funktioniert nicht mehr." : "Neuer Link erzeugt. Ein früherer Link funktioniert nicht mehr – bitte den neuen in der Kalender-App eintragen." };
}
