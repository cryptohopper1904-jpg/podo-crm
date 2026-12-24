/** Serverseite MailPort: Auswahl aus Verbindung/Umgebung, Drosselung je Praxis, Fehler → Audit ohne Passwort. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  conn: null as null | { status: string; config: Record<string, unknown>; secretEnc: string | null },
  audits: [] as { action: string; meta?: Record<string, unknown> }[],
  sync: [] as { ok: boolean; message?: string }[],
  resolved: [] as string[],
  quota: new Map<string, number>(),
  billing: {} as { plan?: string; subscriptionStatus?: string },
}));

vi.mock("@/db", () => ({
  db: { select: () => ({ from: () => ({ where: async () => [{ name: "Testpraxis", email: "info@praxis.example", ...state.billing }] }) }) },
}));
// Tageszähler im Arbeitsspeicher (die echte Tabelle prüft mail-quota.db.test.ts)
vi.mock("./mail-quota", () => ({
  ownerAddressVerified: async () => true,
  takeDailyQuota: async (org: string, quota: string, max: number) => {
    const key = `${org}:${quota}:${new Date().toISOString().slice(0, 10)}`;
    const n = state.quota.get(key) ?? 0;
    if (n >= max) return false;
    state.quota.set(key, n + 1);
    return true;
  },
}));
vi.mock("./integrations", () => ({
  loadConnection: async () => (state.conn ? { provider: "email_imap", organizationId: "org-1", ...state.conn } : null),
  logSync: async (_org: string, _p: string, e: { ok: boolean; message?: string }) => {
    state.sync.push(e);
  },
}));
vi.mock("@/lib/audit", () => ({
  audit: async (e: { action: string; meta?: Record<string, unknown> }) => {
    state.audits.push(e);
  },
}));
vi.mock("@/lib/secrets", () => ({ decryptSecret: (s: string) => s }));
vi.mock("@/integrations/net-guard", () => ({
  UnsafeTargetError: class extends Error {},
  resolvePublicAddress: async (h: string) => {
    state.resolved.push(h);
    if (h === "127.0.0.1") throw new Error("intern");
    return "93.184.216.34";
  },
}));

import { MailNotConfiguredError, MailSendError, MockMailAdapter, SmtpMailAdapter } from "@/integrations/mail/mail";
import { _resetMailRateLimit, _setTransportFactory, MAIL_RATE_PER_HOUR, MAIL_RELAY_TRIAL_PER_DAY, MAIL_RELAY_TRIAL_REMINDERS_PER_DAY, REMINDERS_PER_RECIPIENT, mailMessagingPort, mailPortFor, platformMailPort, relayRestricted, sendMail } from "./mail";

const PASSWORD = "sehr-geheim-987";
const connected = (host = "smtp.example.org") => ({ status: "connected", config: { smtpHost: host, user: "praxis@example.org" }, secretEnc: JSON.stringify({ password: PASSWORD }) });
const msg = { to: "kundin@example.org", subject: "Hallo", text: "Text" };

describe("server/mail", () => {
  const env = { ...process.env };
  beforeEach(() => {
    state.conn = null;
    state.audits = [];
    state.sync = [];
    state.billing = {};
    state.quota.clear();
    _resetMailRateLimit();
    delete process.env.INTEGRATIONS_MODE;
    delete process.env.SMTP_URL;
    delete process.env.SMTP_FROM;
    // Relay für die Tests unten eingeschaltet; der gesperrte Standard hat einen eigenen Test
    process.env.PATIENT_MAIL_VIA_PLATFORM = "1";
  });
  afterEach(() => {
    process.env = { ...env };
    _setTransportFactory(undefined);
  });

  it("wählt SMTP der Praxis, sonst Plattform, sonst (Entwicklung) Mock", async () => {
    _setTransportFactory(() => ({ sendMail: async () => ({ messageId: "<1@x>" }), verify: async () => true }));
    state.conn = connected();
    const p1 = await mailPortFor("org-1");
    expect(p1).toBeInstanceOf(SmtpMailAdapter);
    expect(p1.source).toBe("org");
    state.conn = null;
    process.env.SMTP_URL = "smtp://mail.example";
    process.env.SMTP_FROM = "noreply@example.org";
    expect((await mailPortFor("org-1")).source).toBe("platform");
    delete process.env.SMTP_URL;
    expect(await mailPortFor("org-1")).toBeInstanceOf(MockMailAdapter);
    process.env.INTEGRATIONS_MODE = "mock";
    state.conn = connected();
    expect(await mailPortFor("org-1")).toBeInstanceOf(MockMailAdapter);
  });

  it("Praxis-SMTP: Host wird einmal aufgelöst, nodemailer verbindet mit der geprüften IP (DNS-Rebinding)", async () => {
    const opts: unknown[] = [];
    _setTransportFactory((o) => {
      opts.push(o);
      return { sendMail: async () => ({ messageId: "<1@x>" }), verify: async () => true };
    });
    state.resolved = [];
    state.conn = connected();
    await mailPortFor("org-1");
    expect(state.resolved).toEqual(["smtp.example.org"]);
    expect(opts[0]).toMatchObject({ host: "93.184.216.34", requireTLS: true, tls: { servername: "smtp.example.org", minVersion: "TLSv1.2" } });
  });

  it("interner SMTP-Host der Praxis wird abgelehnt (SSRF)", async () => {
    state.conn = connected("127.0.0.1");
    await expect(mailPortFor("org-1")).rejects.toBeInstanceOf(MailSendError);
  });

  it("Testmodus: Audit „mail.mock“ ohne Adresse/Inhalt", async () => {
    const r = await sendMail("org-1", msg, { purpose: "test" });
    expect(r.mock).toBe(true);
    expect(state.audits).toEqual([expect.objectContaining({ action: "mail.mock", meta: { purpose: "test", attachments: 0 } })]);
    expect(JSON.stringify(state.audits)).not.toContain("kundin@example.org");
  });

  it("Versandfehler: Audit + Sync-Protokoll mit sicherer Meldung, nie das Passwort", async () => {
    state.conn = connected();
    _setTransportFactory(() => ({
      sendMail: async () => Promise.reject(Object.assign(new Error(`535 auth failed for ${PASSWORD}`), { code: "EAUTH", responseCode: 535 })),
      verify: async () => true,
    }));
    await expect(sendMail("org-1", msg, { purpose: "invoice", entity: "invoice", entityId: "i1" })).rejects.toThrow(/Anmeldung am SMTP-Server/);
    expect(state.audits[0]).toMatchObject({ action: "mail.failed", meta: { purpose: "invoice", code: "EAUTH" } });
    expect(state.sync[0]).toMatchObject({ ok: false });
    expect(JSON.stringify([state.audits, state.sync])).not.toContain(PASSWORD);
  });

  it("nicht eingerichtet (Produktion) → sichtbarer Fehler + Audit", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(sendMail("org-1", msg, { purpose: "reminder" })).rejects.toBeInstanceOf(MailNotConfiguredError);
    expect(state.audits[0].action).toBe("mail.failed");
    vi.unstubAllEnvs();
  });

  it("Plattform-Server gesperrt (Standard): Patientenmail wird mit klarer Meldung abgelehnt, nichts geht raus; Konto-Mails laufen", async () => {
    delete process.env.PATIENT_MAIL_VIA_PLATFORM;
    process.env.SMTP_URL = "smtps://u:p@mail.example:465";
    process.env.SMTP_FROM = "noreply@example.org";
    let sent = 0;
    _setTransportFactory(() => ({
      sendMail: async () => {
        sent++;
        return { messageId: "<k@x>" };
      },
      verify: async () => true,
    }));
    const port = await mailMessagingPort("org-1", { purpose: "invoice" });
    await expect(port.send({ to: msg.to, subject: "Rechnung", body: "x" })).rejects.toThrow(/eigenes E-Mail-Konto/);
    expect(sent).toBe(0);
    expect(state.sync.at(-1)).toMatchObject({ ok: false, message: expect.stringContaining("eigenes E-Mail-Konto") });
    await platformMailPort().send({ to: "inhaberin@example.org", subject: "Passwort", text: "x" });
    expect(sent).toBe(1);
  });

  it(`Drosselung: höchstens ${MAIL_RATE_PER_HOUR} Mails je Praxis und Stunde`, async () => {
    for (let i = 0; i < MAIL_RATE_PER_HOUR; i++) await sendMail("org-1", msg, { purpose: "reminder" });
    await expect(sendMail("org-1", msg, { purpose: "reminder" })).rejects.toThrow(/Zu viele E-Mails/);
    expect(state.audits.at(-1)).toMatchObject({ action: "mail.failed", meta: { code: "RATE_LIMIT" } });
    // andere Praxis ist nicht betroffen
    await expect(sendMail("org-2", msg, { purpose: "reminder" })).resolves.toMatchObject({ mock: true });
  });

  it(`Plattform-Server als Relay: Testphase/Kostenlos höchstens ${MAIL_RELAY_TRIAL_PER_DAY} Mails je Tag, Absender „PodoHero im Auftrag von …“`, async () => {
    const sent: { from?: string }[] = [];
    _setTransportFactory(() => ({
      sendMail: async (m) => {
        sent.push(m as { from?: string });
        return { messageId: "<r@x>" };
      },
      verify: async () => true,
    }));
    process.env.SMTP_URL = "smtps://u:p@mail.example:465";
    process.env.SMTP_FROM = "noreply@example.org";
    state.billing = { plan: "trial", subscriptionStatus: "trialing" };
    for (let i = 0; i < MAIL_RELAY_TRIAL_PER_DAY; i++) await sendMail("org-relay", msg, { purpose: "reminder" });
    expect(sent[0].from).toBe('"PodoHero im Auftrag von Testpraxis" <noreply@example.org>');
    await expect(sendMail("org-relay", msg, { purpose: "reminder" })).rejects.toThrow(/höchstens .* E-Mails je Tag/);
    expect(state.audits.at(-1)).toMatchObject({ action: "mail.failed", meta: { code: "RELAY_LIMIT" } });
    expect(sent).toHaveLength(MAIL_RELAY_TRIAL_PER_DAY);
    // Kostenlos-Tarif genauso; bezahlter Tarif nicht
    state.billing = { plan: "free", subscriptionStatus: "none" };
    await expect(sendMail("org-relay", msg, { purpose: "reminder" })).rejects.toThrow(/je Tag/);
    state.billing = { plan: "praxis", subscriptionStatus: "active" };
    await expect(sendMail("org-relay", msg, { purpose: "reminder" })).resolves.toMatchObject({ mock: false });
    // eigener SMTP-Zugang der Praxis: kein Relay, keine Tagesgrenze
    state.billing = { plan: "trial", subscriptionStatus: "trialing" };
    state.conn = connected();
    await expect(sendMail("org-relay", msg, { purpose: "reminder" })).resolves.toMatchObject({ mock: false });
    expect(sent.at(-1)!.from).toBe('"Testpraxis" <praxis@example.org>');
    expect(relayRestricted({ plan: "plus", subscriptionStatus: "trialing" })).toBe(true);
  });

  it("Terminerinnerungen haben ein eigenes Tageslimit – ohne das der übrigen Mails zu öffnen", async () => {
    let sent = 0;
    _setTransportFactory(() => ({
      sendMail: async () => {
        sent++;
        return { messageId: "<r@x>" };
      },
      verify: async () => true,
    }));
    process.env.SMTP_URL = "smtps://u:p@mail.example:465";
    process.env.SMTP_FROM = "noreply@example.org";
    state.billing = { plan: "trial", subscriptionStatus: "trialing" };
    const reminder = (org: string, i: number | string, text = "Erinnerung: Ihr Termin bei Testpraxis am 05.01.2027 um 09:30 Uhr.") =>
      sendMail(org, { ...msg, to: `p${i}@example.org`, subject: "Terminerinnerung – Testpraxis", text }, { purpose: "appointment_reminder", quota: "appointment_reminder" });
    // die 20 übrigen Mails sind verbraucht: Erinnerungen gehen trotzdem raus, bis zu ihrer eigenen Grenze
    for (let i = 0; i < MAIL_RELAY_TRIAL_PER_DAY; i++) await sendMail("org-r", msg, { purpose: "invoice" });
    for (let i = 0; i < MAIL_RELAY_TRIAL_REMINDERS_PER_DAY; i++) await reminder("org-r", i);
    expect(sent).toBe(MAIL_RELAY_TRIAL_PER_DAY + MAIL_RELAY_TRIAL_REMINDERS_PER_DAY);
    const audits = state.audits.length;
    await expect(reminder("org-r", "x")).rejects.toMatchObject({ code: "RELAY_LIMIT", message: expect.stringMatching(/Terminerinnerungen je Tag/) });
    expect(state.audits).toHaveLength(audits); // zurückgestellt, kein „mail.failed“ bei jedem Lauf
    await expect(sendMail("org-r", msg, { purpose: "invoice" })).rejects.toMatchObject({ code: "RELAY_LIMIT" });
    // Web-Adresse im Text (z. B. als Praxisname eingetragen): nur das kleine Kontingent
    for (const text of ["Ihr Termin bei Gewinn https://x.example/a", "Ihr Termin bei gewinn-spiel.com am 05.01.2027"]) {
      _resetMailRateLimit();
      state.quota.clear();
      for (let i = 0; i < MAIL_RELAY_TRIAL_PER_DAY; i++) await reminder("org-l", i, text);
      await expect(reminder("org-l", "x", text)).rejects.toMatchObject({ code: "RELAY_LIMIT" });
    }
    // dieselbe Adresse wird nicht überschwemmt, andere sind davon nicht betroffen
    for (let i = 0; i < REMINDERS_PER_RECIPIENT; i++) await reminder("org-e", "gleich");
    await expect(reminder("org-e", "GLEICH")).rejects.toMatchObject({ code: "RECIPIENT_LIMIT" });
    await expect(reminder("org-e", "andere")).resolves.toMatchObject({ mock: false });
  });

  it("Tagesgrenze des Plattform-Servers ist keine Dauersperre: 25 Versuche je Tag über zwei Tage → an jedem Tag 20 zugestellt", async () => {
    let sent = 0;
    _setTransportFactory(() => ({
      sendMail: async () => {
        sent++;
        return { messageId: "<r@x>" };
      },
      verify: async () => true,
    }));
    process.env.SMTP_URL = "smtps://u:p@mail.example:465";
    process.env.SMTP_FROM = "noreply@example.org";
    state.billing = { plan: "trial", subscriptionStatus: "trialing" };
    const start = Date.parse("2027-01-11T06:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const day of [0, 1]) {
        sent = 0;
        // stündliche Versuche wie beim Erinnerungs-Cron, auch nachdem die Grenze erreicht ist
        for (let i = 0; i < 25; i++) {
          vi.setSystemTime(start + day * 24 * 3600_000 + i * 30 * 60_000);
          await sendMail("org-zwei-tage", msg, { purpose: "reminder" }).catch(() => undefined);
        }
        expect(sent, `Tag ${day + 1}`).toBe(MAIL_RELAY_TRIAL_PER_DAY);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("MessagingPort-Hülle für Rechnungen/Erinnerungen behält die alte Schnittstelle", async () => {
    const sent: unknown[] = [];
    state.conn = connected();
    _setTransportFactory(() => ({
      sendMail: async (m) => {
        sent.push(m);
        return { messageId: "<42@smtp>" };
      },
      verify: async () => true,
    }));
    const port = await mailMessagingPort("org-1", { purpose: "invoice" });
    expect(port.isMock).toBe(false);
    const r = await port.send({ to: " kundin@example.org ", subject: "Rechnung", body: "Anbei", attachments: [{ filename: "R.pdf", contentType: "application/pdf", data: new Uint8Array([1]) }] });
    expect(r.externalId).toBe("<42@smtp>");
    expect(sent[0]).toMatchObject({ to: "kundin@example.org", subject: "Rechnung", text: "Anbei" });
  });
});
