/** „Zurück“ aus dem Browser-Zwischenspeicher: App-Seiten immer neu laden, reine Website-Besuche nicht. */
import { describe, expect, it, vi } from "vitest";
import { bfcacheScript, PUBLIC_SITE_PATHS } from "@/lib/public-site";
import { themeScript } from "@/lib/theme-script";
import { appRoutes, read } from "./app-files";
import path from "node:path";
import { SRC } from "./app-files";

type Handler = (e: { persisted?: boolean }) => void;

/** Führt das Skript in einem nachgebauten Fenster aus. */
function browser(start: string) {
  const location = { pathname: start, reload: vi.fn() };
  const on: Record<string, Handler[]> = {};
  const go = (_s: unknown, _t: string, url: string) => void (location.pathname = url);
  const history = { pushState: go, replaceState: go };
  new Function("location", "history", "addEventListener", bfcacheScript())(location, history, (n: string, h: Handler) => (on[n] ??= []).push(h));
  const fire = (n: string, e = {}) => on[n]?.forEach((h) => h(e));
  return {
    reload: location.reload,
    push: (p: string) => history.pushState(null, "", p),
    back: (p: string) => { location.pathname = p; fire("popstate"); },
    show: (persisted: boolean) => fire("pageshow", { persisted }),
  };
}

describe("bfcache: Neuladen bei „Zurück“", () => {
  const routes = appRoutes().filter((r) => r.kind === "page");
  const isSite = (p: string) => p === "/" || PUBLIC_SITE_PATHS.some((x) => p === x || p.startsWith(x + "/"));

  it("die Liste entspricht den Seiten unter (public), ohne /aktion", () => {
    const top = new Set(routes.filter((r) => r.file.includes("/(public)/") && r.path !== "/").map((r) => `/${r.path.split("/")[1]}`));
    top.delete("/aktion");
    expect([...PUBLIC_SITE_PATHS].sort()).toEqual([...top].sort());
  });

  it("jede Seite außerhalb der Website lädt neu – auch Portal, Anamnese, Anmeldung, Plattform und unbekannte Pfade", () => {
    const others = [...routes.map((r) => r.path).filter((p) => !isSite(p)), "/irgendwas", "/preisex", "/appx", "/wissenx/a"];
    expect(others).toEqual(expect.arrayContaining(["/heute", "/portal", "/login", "/entsperren", "/plattform"]));
    for (const p of others) {
      const b = browser(p);
      b.show(true);
      expect(b.reload, p).toHaveBeenCalledTimes(1);
    }
  });

  it("reine Website-Besuche laden nicht neu", () => {
    for (const p of routes.map((r) => r.path).filter(isSite)) {
      const b = browser(p);
      b.push("/preise");
      b.show(true);
      expect(b.reload, p).not.toHaveBeenCalled();
    }
  });

  it("war im selben Dokument eine App-Seite offen, wird auch die Website-Seite neu geladen (App-Seiten im Speicher)", () => {
    const viaPush = browser("/");
    viaPush.push("/heute");
    viaPush.push("/datenschutz");
    viaPush.show(true);
    expect(viaPush.reload).toHaveBeenCalledTimes(1);
    const viaBack = browser("/preise");
    viaBack.back("/kunden");
    viaBack.back("/preise");
    viaBack.show(true);
    expect(viaBack.reload).toHaveBeenCalledTimes(1);
  });

  it("normales Laden löst nie ein Neuladen aus; das Skript steht im Root-Layout vor allem anderen", () => {
    const b = browser("/heute");
    b.show(false);
    expect(b.reload).not.toHaveBeenCalled();
    expect(themeScript.startsWith(bfcacheScript())).toBe(true);
    expect(read(path.join(SRC, "app/layout.tsx"))).toMatch(/<head>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)*<script dangerouslySetInnerHTML=\{\{ __html: themeScript \}\} \/>/);
  });
});
