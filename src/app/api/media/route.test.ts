/** Media-Upload: zu großer Body wird anhand von Content-Length abgelehnt, bevor er eingelesen wird (AppSec, Punkt 10). */
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuth: vi.fn(async () => ({ organization: { id: "o" }, user: { id: "u" }, can: () => true })) }));
vi.mock("@/db", () => ({ withOrg: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/storage", () => ({ ALLOWED_MIME: new Set<string>(), MAX_UPLOAD_BYTES: 25 * 1024 * 1024, discardStored: vi.fn(), sniffMime: () => null, storeEncrypted: vi.fn() }));
import { POST } from "./route";

function req(contentLength: string | null) {
  let read = false;
  const headers = new Headers(contentLength === null ? {} : { "content-length": contentLength });
  const r = {
    headers,
    formData: async () => {
      read = true;
      const f = new FormData();
      f.set("file", new File([new Uint8Array([1])], "a.bin"));
      return f;
    },
  };
  return { r: r as never, wasRead: () => read };
}

describe("POST /api/media – Body-Grenze", () => {
  it("Content-Length über 26 MB → 413, Body wird nicht gelesen", async () => {
    const big = req(String(27 * 1024 * 1024));
    const res = await POST(big.r);
    expect(res.status).toBe(413);
    expect(big.wasRead()).toBe(false);
  });
  it("innerhalb der Grenze wird gelesen (hier dann: Dateityp nicht erlaubt)", async () => {
    const ok = req(String(1024));
    const res = await POST(ok.r);
    expect(ok.wasRead()).toBe(true);
    expect(res.status).toBe(415);
  });
});
