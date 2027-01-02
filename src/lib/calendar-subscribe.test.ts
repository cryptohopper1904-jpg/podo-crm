import { describe, expect, it } from "vitest";
import { calendarSubscribeLinks } from "./calendar-subscribe";
import { buildIcs } from "./ical";

const FEED = "https://praxis.example/api/calendar/11111111-2222-4333-8444-555555555555.abc_-9.ics";

describe("Kalender abonnieren", () => {
  it("Apple über webcal, Google und Outlook über ihre Hinzufügen-Seite", () => {
    const l = calendarSubscribeLinks(FEED);
    expect(l.apple).toBe(FEED.replace("https:", "webcal:"));
    expect(new URL(l.google).origin).toBe("https://calendar.google.com");
    expect(new URL(l.google).searchParams.get("cid")).toBe(l.apple);
    expect(new URL(l.microsoft365).host).toBe("outlook.office.com");
    expect(new URL(l.microsoft365).searchParams.get("url")).toBe(FEED);
    expect(new URL(l.microsoft365).searchParams.get("name")).toBe("PodoHero Termine");
  });

  it("Feed nennt den Kalender-Apps den Abrufabstand, Terminzettel nicht", () => {
    expect(buildIcs("Test", [], new Date(), { refreshHours: 1 })).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\nX-PUBLISHED-TTL:PT1H\r\n");
    expect(buildIcs("Test", [])).not.toContain("REFRESH-INTERVAL");
  });
});
