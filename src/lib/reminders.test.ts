import { describe, expect, it } from "vitest";
import {
  CHANNEL_LABEL,
  chooseChannel,
  grantedConsents,
  parseReminderSettings,
  planReminders,
  reminder24hText,
  type ReminderCandidates,
  type ReminderPatient,
} from "./reminders";

const NOW = new Date("2026-11-08T10:00:00Z");
const practice = { name: "Praxis Fußwohl", phone: "030 1234567" };
const all = { r24: true, recall: true, braceCheck: true, recallAfterWeeks: 6 };

function base(patch: Partial<ReminderCandidates> = {}): ReminderCandidates {
  return {
    now: NOW,
    practice,
    settings: all,
    patients: new Map(),
    consents: new Map(),
    appointments: [],
    lastVisit: new Map(),
    visitIntervalWeeks: new Map(),
    hasUpcoming: new Set(),
    lastRecallAt: new Map(),
    lastBraceCheckAt: new Map(),
    braceEpisodes: [],
    ...patch,
  };
}

const pat = (id: string, p: Partial<ReminderPatient> = {}): ReminderPatient => ({
  id,
  firstName: "Erika",
  email: "erika@example.org",
  phoneMobile: "+49 170 1234567",
  preferredChannel: "none",
  ...p,
});

describe("Einwilligungen und Kanalwahl", () => {
  it("nimmt den jeweils neuesten Eintrag je Einwilligung", () => {
    const s = grantedConsents([
      { type: "sms_reminders", granted: true, recordedAt: "2026-01-01" },
      { type: "sms_reminders", granted: false, recordedAt: "2026-06-01" },
      { type: "email_reminders", granted: true, recordedAt: "2026-02-01" },
    ]);
    expect([...s]).toEqual(["email_reminders"]);
  });

  it("gleicher Zeitpunkt: das Nein gilt, egal in welcher Reihenfolge die Einträge kommen", () => {
    const yes = { type: "sms_reminders", granted: true, recordedAt: "2026-01-01T10:00:00.000Z" };
    const no = { ...yes, granted: false };
    expect(grantedConsents([yes, no]).size).toBe(0);
    expect(grantedConsents([no, yes]).size).toBe(0);
  });

  it("bevorzugt den Wunschkanal, aber nur mit Einwilligung", () => {
    const p = pat("a", { preferredChannel: "whatsapp" });
    expect(chooseChannel(p, new Set(["whatsapp", "email_reminders"]))).toEqual({ channel: "whatsapp", to: "+49 170 1234567" });
    expect(chooseChannel(p, new Set(["email_reminders"]))).toEqual({ channel: "email", to: "erika@example.org" });
    expect(chooseChannel(p, new Set(["marketing"]))).toBeNull();
    expect(chooseChannel(pat("b", { email: null }), new Set(["email_reminders"]))).toBeNull();
    expect(chooseChannel(pat("c", { noReminders: true }), new Set(["sms_reminders"]))).toBeNull();
  });

  it("nicht eingerichteter Kanal wird übersprungen, der nächste erlaubte genommen", () => {
    const p = pat("k", { preferredChannel: "email" });
    const both = new Set(["email_reminders", "sms_reminders"]);
    expect(chooseChannel(p, both, new Set(["email", "sms"]))?.channel).toBe("email");
    expect(chooseChannel(p, both, new Set(["sms"]))?.channel).toBe("sms");
    // ohne Einwilligung für SMS wird nicht dorthin ausgewichen
    expect(chooseChannel(p, new Set(["email_reminders"]), new Set(["sms"]))).toBeNull();
  });

  it("Einstellungen sind standardmäßig aus und werden begrenzt", () => {
    expect(parseReminderSettings(undefined)).toEqual({ r24: false, recall: false, braceCheck: false, recallAfterWeeks: 6 });
    expect(parseReminderSettings({ r24: true, recallAfterWeeks: 999 }).recallAfterWeeks).toBe(6);
  });
});

describe("24-h-Erinnerung", () => {
  const appt = (id: string, hours: number, status = "planned") => ({ id, patientId: "p1", startsAt: new Date(NOW.getTime() + hours * 3600_000), status });

  it("plant nur Termine im Fenster 20–28 h mit Status geplant/bestätigt und Einwilligung", () => {
    const plan = planReminders(
      base({
        patients: new Map([["p1", pat("p1")]]),
        consents: new Map([["p1", new Set(["sms_reminders"])]]),
        appointments: [appt("a-in", 24), appt("a-early", 10), appt("a-late", 30), appt("a-cancel", 24, "cancelled"), appt("a-conf", 21, "confirmed")],
      }),
    );
    // Schlüssel je Termin UND Tag des Termins (L-4): NOW = 08.11., 11:00 Uhr Berlin → beide Termine am 09.11.
    expect(plan.planned.map((p) => p.dedupeKey).sort()).toEqual(["r24:a-conf:2026-11-09", "r24:a-in:2026-11-09"]);
    expect(plan.planned[0].channel).toBe("sms");
  });

  it("verschobener Termin: anderer Tag → neuer Schlüssel; nur andere Uhrzeit am selben Tag → derselbe (L-4)", () => {
    const key = (hours: number) =>
      planReminders(base({ patients: new Map([["p1", pat("p1")]]), consents: new Map([["p1", new Set(["sms_reminders"])]]), appointments: [appt("a", hours)] })).planned[0]?.dedupeKey;
    // NOW = 08.11., 11:00 Uhr Berlin: +21 h = 09.11. 08:00, +27 h = 09.11. 14:00, +38 h wäre 10.11. (außerhalb des Fensters)
    expect(key(21)).toBe("r24:a:2026-11-09");
    expect(key(27)).toBe(key(21));
    const later = planReminders(
      base({ now: new Date(NOW.getTime() + 24 * 3600_000), patients: new Map([["p1", pat("p1")]]), consents: new Map([["p1", new Set(["sms_reminders"])]]), appointments: [{ id: "a", patientId: "p1", startsAt: new Date(NOW.getTime() + 48 * 3600_000), status: "planned" }] }),
    ).planned[0]?.dedupeKey;
    expect(later).toBe("r24:a:2026-11-10");
  });

  it("kein eingerichteter Kanal: geplant mit Kennzeichen „blocked“ (wird aufgeschoben), nicht übersprungen", () => {
    const c = { patients: new Map([["p1", pat("p1")]]), consents: new Map([["p1", new Set(["email_reminders"])]]), appointments: [appt("a", 24)] };
    expect(planReminders(base({ ...c, available: new Set(["sms"]) })).planned).toMatchObject([{ channel: "email", blocked: true }]);
    expect(planReminders(base({ ...c, available: new Set(["email"]) })).planned[0].blocked).toBeUndefined();
  });

  it("überspringt Personen ohne Einwilligung", () => {
    const plan = planReminders(base({ patients: new Map([["p1", pat("p1")]]), appointments: [appt("a", 24)] }));
    expect(plan.planned).toHaveLength(0);
    expect(plan.skipped[0]).toMatchObject({ kind: "reminder_24h", reason: "keine Einwilligung/Adresse" });
  });

  it("Text enthält Praxis, Datum, Uhrzeit, Telefon – aber keine Leistung", () => {
    const t = reminder24hText(practice, new Date("2026-11-09T09:30:00Z"));
    expect(t.body).toBe("Erinnerung: Ihr Termin bei Praxis Fußwohl am 09.11.2026 um 10:30 Uhr. Absage bitte bis 24 h vorher unter 030 1234567.");
  });
});

describe("Rückholung und Spangen-Kontrolle", () => {
  const consents = new Map([["p1", new Set(["email_reminders", "recall_notices"])]]);
  const patients = new Map([["p1", pat("p1")]]);
  const weeksAgo = (w: number) => new Date(NOW.getTime() - w * 7 * 86400_000);

  it("Rückholung bei überfällig (Intervall + 2 Wochen), Dedupe-Schlüssel je Monat", () => {
    const plan = planReminders(base({ settings: { ...all, braceCheck: false }, patients, consents, lastVisit: new Map([["p1", weeksAgo(9)]]) }));
    expect(plan.planned).toHaveLength(1);
    expect(plan.planned[0]).toMatchObject({ kind: "recall", dedupeKey: "recall:p1:2026-11", channel: "email" });
    expect(plan.planned[0].body).not.toMatch(/Spange|Nagel|Behandlung/);
  });

  it("Rückholung nur mit eigener Einwilligung „Hinweise auf fällige Folgetermine“ UND einem erlaubten Versandweg", () => {
    const run = (granted: string[]) => planReminders(base({ settings: { ...all, braceCheck: false }, patients, consents: new Map([["p1", new Set(granted)]]), lastVisit: new Map([["p1", weeksAgo(9)]]) }));
    // Terminerinnerungen allein decken die Rückholung nicht ab
    const only = run(["email_reminders", "sms_reminders", "whatsapp"]);
    expect(only.planned).toHaveLength(0);
    expect(only.skipped).toEqual([{ kind: "recall", patientId: "p1", reason: "keine Einwilligung für Hinweise auf Folgetermine" }]);
    // die neue Einwilligung ersetzt nicht die für den Versandweg
    expect(run(["recall_notices"])).toMatchObject({ planned: [], skipped: [{ reason: "keine Einwilligung/Adresse" }] });
    expect(run(["recall_notices", "sms_reminders"]).planned.map((x) => x.channel)).toEqual(["sms"]);
  });

  it("Spangen-Kontrolle immer nur mit der Einwilligung für Folgetermine", () => {
    const run = (weeks: number, granted: string[]) =>
      planReminders(base({ settings: { ...all, recall: false }, patients, consents: new Map([["p1", new Set(granted)]]), braceEpisodes: [{ id: "e1", patientId: "p1", startedAt: "2026-01-01", lastRecordAt: weeksAgo(weeks) }] })).planned.map((x) => x.kind);
    expect(run(5, ["email_reminders"])).toEqual([]);
    expect(run(13, ["email_reminders"])).toEqual([]);
    expect(run(5, ["email_reminders", "recall_notices"])).toEqual(["brace_check"]);
    expect(run(13, ["email_reminders", "recall_notices"])).toEqual(["brace_check"]);
  });

  it("keine Rückholung, wenn nicht überfällig, Termin geplant oder in den letzten 30 Tagen schon erinnert", () => {
    const c = { settings: { ...all, braceCheck: false }, patients, consents };
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(7)]]) })).planned).toHaveLength(0);
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(12)]]), hasUpcoming: new Set(["p1"]) })).planned).toHaveLength(0);
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(12)]]), lastRecallAt: new Map([["p1", weeksAgo(2)]]) })).planned).toHaveLength(0);
    // individuelles Intervall hat Vorrang
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(9)]]), visitIntervalWeeks: new Map([["p1", 12]]) })).planned).toHaveLength(0);
  });

  it("Rückhol-Intervall über 50 Wochen: erst überfällig, dann inaktiv – die Rückholung greift (L-11)", () => {
    const c = { settings: { ...all, braceCheck: false, recallAfterWeeks: 52 }, patients, consents };
    // 52 + 2 Wochen = 378 Tage: Woche 54 noch nicht, Woche 55 überfällig (früher ab Tag 366 schon „inaktiv“ → nie Rückholung)
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(54)]]) })).planned).toHaveLength(0);
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(55)]]) })).planned).toHaveLength(1);
    // 8 Wochen nach der Fälligkeit ist Schluss (inaktiv)
    expect(planReminders(base({ ...c, lastVisit: new Map([["p1", weeksAgo(63)]]) })).planned).toHaveLength(0);
    // Standard 6 Wochen: unverändert inaktiv nach 12 Monaten
    expect(planReminders(base({ ...c, settings: { ...all, braceCheck: false }, lastVisit: new Map([["p1", weeksAgo(53)]]) })).planned).toHaveLength(0);
  });

  it("Spangen-Kontrolle bei aktiver Episode und letzter Doku vor > 4 Wochen", () => {
    const ep = (lastRecordAt: Date | null) => [{ id: "e1", patientId: "p1", startedAt: "2026-08-01", lastRecordAt }];
    const c = { settings: { ...all, recall: false }, patients, consents };
    expect(planReminders(base({ ...c, braceEpisodes: ep(weeksAgo(5)) })).planned[0]).toMatchObject({ kind: "brace_check", dedupeKey: "brace:p1:2026-11" });
    expect(planReminders(base({ ...c, braceEpisodes: ep(weeksAgo(3)) })).planned).toHaveLength(0);
    expect(planReminders(base({ ...c, braceEpisodes: ep(weeksAgo(5)), lastBraceCheckAt: new Map([["p1", weeksAgo(1)]]) })).planned).toHaveLength(0);
  });

  it("höchstens eine neutrale Nachricht je Person und Lauf", () => {
    const plan = planReminders(
      base({ patients, consents, lastVisit: new Map([["p1", weeksAgo(10)]]), braceEpisodes: [{ id: "e1", patientId: "p1", startedAt: "2026-08-01", lastRecordAt: weeksAgo(10) }] }),
    );
    expect(plan.planned.map((p) => p.kind)).toEqual(["recall"]);
  });
});

describe("CHANNEL_LABEL", () => {
  it("hat für jeden Kanal der Datenbank eine deutsche Bezeichnung (Posteingang, Heute)", async () => {
    const { channelEnum } = await import("@/db/schema");
    for (const c of channelEnum.enumValues) expect(CHANNEL_LABEL[c], c).toBeTruthy();
    expect([CHANNEL_LABEL.sms, CHANNEL_LABEL.phone, CHANNEL_LABEL.email, CHANNEL_LABEL.whatsapp]).toEqual(["SMS", "Telefon", "E-Mail", "WhatsApp"]);
  });
});

describe("Rückholung und Spangen-Kontrolle: gleichlautender Text nur einmal", () => {
  const ago = (days: number) => new Date(NOW.getTime() - days * 86400_000);
  const c = (patch: Partial<ReminderCandidates>) =>
    base({
      patients: new Map([["p1", pat("p1")]]),
      consents: new Map([["p1", new Set(["sms_reminders", "recall_notices"])]]),
      lastVisit: new Map([["p1", ago(80)]]),
      braceEpisodes: [{ id: "b1", patientId: "p1", startedAt: "2026-06-01", lastRecordAt: ago(80) }],
      ...patch,
    });
  it("nach einer Rückholung keine Spangen-Kontrolle im nächsten Lauf – und umgekehrt", () => {
    expect(planReminders(c({})).planned.map((x) => x.kind)).toEqual(["recall"]);
    expect(planReminders(c({ lastRecallAt: new Map([["p1", ago(1)]]) })).planned).toEqual([]);
    expect(planReminders(c({ lastBraceCheckAt: new Map([["p1", ago(1)]]) })).planned).toEqual([]);
    // nach Ablauf des Abstands wieder genau eine
    expect(planReminders(c({ lastRecallAt: new Map([["p1", ago(40)]]), lastBraceCheckAt: new Map([["p1", ago(40)]]) })).planned).toHaveLength(1);
  });
});
