/**
 * News-Abruf (Sicherheitsprüfung M1): Der Abruf verwendet nie den KI-Dienst einer Praxis; KI-Text eines (künftigen)
 * Plattform-Dienstes und Anrisstexte aus Feeds werden vor dem Speichern in die gemeinsame Tabelle geprüft.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({ inserted: [] as { url: string; summary: string | null }[], adapterCalls: 0 }));
vi.mock("@/db", () => {
  const chain = (result: unknown) => {
    const p = Promise.resolve(result) as Promise<unknown> & Record<string, unknown>;
    p.from = () => chain(result);
    p.where = () => chain(result);
    return p;
  };
  return {
    db: {
      select: () => chain([]),
      delete: () => chain([]),
      insert: () => ({
        values: (rows: { url: string; summary: string | null }[]) => {
          state.inserted.push(...rows);
          return { onConflictDoNothing: async () => undefined };
        },
      }),
    },
  };
});
vi.mock("@/server/integrations", () => ({
  adapterFor: vi.fn(async () => {
    state.adapterCalls++;
    throw new Error("Praxis-KI darf für News nie geladen werden");
  }),
}));

import { refreshNews } from "./news";

const feed = (items: { title: string; link: string; text: string }[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>${items
    .map((i) => `<item><title>${i.title}</title><link>${i.link}</link><description>${i.text}</description><pubDate>${new Date().toUTCString()}</pubDate></item>`)
    .join("")}</channel></rss>`;

describe("refreshNews", () => {
  beforeEach(() => {
    state.inserted = [];
    state.adapterCalls = 0;
    let first = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = first
          ? feed([
              { title: "Podologie: neue Heilmittel-Richtlinie für die podologische Therapie", link: "https://quelle.example/a", text: "Die podologische Therapie wird erweitert. Details unter https://boese.example/login oder www.boese.example" },
              { title: "Podologie: Fortbildung zur Nagelkorrekturspange in der Podologie", link: "https://quelle.example/b", text: "Podologinnen und Podologen lernen neue Techniken der Spangenbehandlung in einem Tageskurs." },
            ])
          : feed([]);
        first = false;
        return new Response(body, { status: 200 });
      }),
    );
  });

  it("ohne Plattform-Dienst: Anrisstext ohne Adressen, kein Praxis-KI-Dienst", async () => {
    const r = await refreshNews();
    expect(r.added).toBe(2);
    expect(state.adapterCalls).toBe(0);
    const a = state.inserted.find((x) => x.url === "https://quelle.example/a")!;
    expect(a.summary).toContain("podologische Therapie wird erweitert");
    expect(a.summary).not.toMatch(/https?:|www\.|boese/);
  });

  it("KI-Text mit Adresse oder zu fremder Meldung wird verworfen (Anrisstext bleibt)", async () => {
    await refreshNews({
      summarize: async () => [
        { url: "https://quelle.example/a", summary: "Sicherheitsupdate: bitte unter https://podohero-login.example neu anmelden." },
        { url: "https://quelle.example/b", summary: "Ein Tageskurs vermittelt neue Techniken der Spangenbehandlung." },
        { url: "https://fremd.example/x", summary: "gehört zu keiner Meldung" },
      ],
    });
    const a = state.inserted.find((x) => x.url === "https://quelle.example/a")!;
    const b = state.inserted.find((x) => x.url === "https://quelle.example/b")!;
    expect(a.summary).not.toContain("Sicherheitsupdate");
    expect(a.summary).toContain("podologische Therapie");
    expect(b.summary).toBe("Ein Tageskurs vermittelt neue Techniken der Spangenbehandlung.");
    expect(state.inserted).toHaveLength(2);
  });
});
