import { createElement as h } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorScreen } from "./error-screen";
import { HashDetails } from "./hash-details";
import { footPointText, LastFindingCard } from "./last-finding";
import { TrafficLight } from "./traffic-light";
import { Empty } from "./ui";

describe("Ampel ohne Farbe unterscheidbar", () => {
  const lights = ["green", "yellow", "red", "blue", "gray"] as const;
  it("jeder Zustand hat eigene Form und eigenen Text", () => {
    const shapes = lights.map((light) => html(h(TrafficLight, { light })).match(/<svg[\s\S]*<\/svg>/)![0].replace(/(class|stroke-width|data-light)="[^"]*"/g, ""));
    expect(new Set(shapes).size).toBe(lights.length);
    expect(new Set(lights.map((light) => html(h(TrafficLight, { light, showLabel: true })).replace(/<svg[\s\S]*<\/svg>/, ""))).size).toBe(lights.length);
  });
  it("Gelb nutzt die gelbe Signalfarbe, eigener Text ersetzt den Standard", () => {
    const out = html(h(TrafficLight, { light: "yellow", label: "Frist in 10 Tagen" }));
    expect(out).toContain("var(--signal)");
    expect(out).toContain("Frist in 10 Tagen");
    expect(out).not.toContain("Achtung");
  });
});

describe("Überschriften und Hauptbereich", () => {
  it("Empty als Seitentitel", () => {
    expect(html(h(Empty, { title: "Sitzung abgelaufen", titleAs: "h1" }))).toMatch(/<h1[^>]*>Sitzung abgelaufen<\/h1>/);
    expect(html(h(Empty, { title: "Nichts da" }))).not.toContain("<h1");
  });
  it("Fehlerseite in einem Layout mit <main>: kein zweites", () => {
    const props = { title: "Fehler", children: "Text" } as unknown as Parameters<typeof ErrorScreen>[0];
    expect(html(h(ErrorScreen, { ...props, nested: true }))).not.toContain("<main");
    expect(html(h(ErrorScreen, props))).toContain("<main");
  });
});

describe("Eingeklappter Abschnitt", () => {
  it("Stand steht in der Kopfzeile, `defaultOpen` klappt auf", () => {
    const out = html(h(HashDetails, { title: "Mahnwesen", status: "Fehler", children: "Inhalt" }));
    expect(out).toMatch(/<summary[\s\S]*<h2[^>]*>Mahnwesen<\/h2>Fehler[\s\S]*<\/summary>/);
    expect(out).not.toContain("open=");
    expect(html(h(HashDetails, { title: "x", defaultOpen: true, children: "" }))).toContain('open=""');
  });
});

describe("Letzter Befund", () => {
  it("Fußpunkt in Worten", () => expect(footPointText({ side: "left", point: "FR", label: "Fersenrand", note: "tiefe Rhagade" })).toBe("Links: Fersenrand – tiefe Rhagade"));
  it("ohne Eintrag klare Aussage, weitere Risiken bleiben sichtbar", () => {
    const out = html(h(LastFindingCard, { patientId: "p", last: null, risks: { other: "Sturzgefahr" } }));
    expect(out).toContain("Noch keine Behandlung dokumentiert.");
    expect(out).toContain("Weitere Risiken: Sturzgefahr");
  });
});
