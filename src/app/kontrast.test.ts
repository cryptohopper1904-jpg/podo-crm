import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Farben aus globals.css: heller Block `:root`, dunkler Block (nur die abweichenden Werte) – Kontrast nach WCAG 1.4.3 (Text ≥ 4,5 : 1). */
const css = readFileSync(path.join(__dirname, "globals.css"), "utf8");
const tokens = (block: string) => Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2].toLowerCase()]));
const blocks = [...css.matchAll(/\{[^{}]*--primary:\s*#[0-9a-f]{6}[^{}]*\}/gi)].map((m) => tokens(m[0]));
const light = blocks[0];
const themes = blocks.map((b, i) => [i === 0 ? "hell" : `dunkel ${i}`, { ...light, ...b }] as const);

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("Farbkontraste", () => {
  it("findet helles und dunkles Thema", () => expect(themes.length).toBeGreaterThanOrEqual(2));
  describe.each(themes)("%s", (_name, t) => {
    it.each([
      ...["text", "muted", "primary", "danger"].flatMap((fg) => ["bg", "surface", "surface-2"].map((bg) => [fg, bg])),
      ["primary", "primary-soft"],
      ["on-primary", "primary"],
      ["on-signal", "signal"],
      ...["primary", "accent", "info", "warn"].map((s) => [`${s}-soft-text`, `${s}-soft`]),
    ])("%s auf %s mindestens 4,5 : 1", (fg, bg) => {
      expect(t[fg], fg).toBeTruthy();
      expect(t[bg], bg).toBeTruthy();
      expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5);
    });
  });
});
