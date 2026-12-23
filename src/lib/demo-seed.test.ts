import { describe, expect, it } from "vitest";
import { isPrivateAddress, isPubliclyReachable, isPublicDomain, resolveDemoPassword, WELL_KNOWN_DEMO_PASSWORD } from "./demo-seed";

describe("Demo-Seed: kein bekanntes Passwort auf öffentlichen Domains (Gesamt-Review K1)", () => {
  it("erkennt öffentliche Domains", () => {
    expect(isPublicDomain("https://podo.algoverdict.com")).toBe(true);
    expect(isPublicDomain("crm.praxis.de")).toBe(true);
    for (const u of [undefined, "", "http://localhost:3000", "https://203.0.113.7", "http://[::1]:3000", "http://app.localhost", "http://podo.local", "nonsense url"]) {
      expect(isPublicDomain(u), String(u)).toBe(false);
    }
  });
  it("öffentliche Domain ohne SEED_DEMO_PASSWORD → Zufallspasswort", () => {
    const r = resolveDemoPassword({ PUBLIC_URL: "https://podo.algoverdict.com" });
    expect(r.source).toBe("generated");
    expect(r.password).not.toBe(WELL_KNOWN_DEMO_PASSWORD);
    expect(r.password.length).toBeGreaterThanOrEqual(20);
    expect(resolveDemoPassword({ PUBLIC_URL: "https://podo.algoverdict.com" }).password).not.toBe(r.password);
  });
  it("SEED_DEMO_PASSWORD hat Vorrang, muss aber stark genug sein", () => {
    expect(resolveDemoPassword({ PUBLIC_URL: "https://x.de", SEED_DEMO_PASSWORD: "ein-langes-geheimnis" })).toEqual({ password: "ein-langes-geheimnis", source: "env" });
    expect(() => resolveDemoPassword({ SEED_DEMO_PASSWORD: "kurz" })).toThrow(/zu kurz/);
    expect(() => resolveDemoPassword({ PUBLIC_URL: "https://x.de", SEED_DEMO_PASSWORD: WELL_KNOWN_DEMO_PASSWORD })).toThrow();
  });
  it("lokal bzw. IP-Installation: bekanntes Demo-Passwort (Entwicklung, E2E)", () => {
    expect(resolveDemoPassword({ PUBLIC_URL: "http://localhost:3000" }).source).toBe("well-known");
    expect(resolveDemoPassword({ PUBLIC_URL: "https://192.168.178.20" }).password).toBe(WELL_KNOWN_DEMO_PASSWORD);
    expect(resolveDemoPassword({}).source).toBe("well-known");
  });
  it("öffentliche IP-Adresse → Zufallspasswort, bekanntes Passwort auch per SEED_DEMO_PASSWORD abgelehnt (Sicherheitsprüfung M5)", () => {
    for (const u of ["https://203.0.113.7", "http://49.12.1.2:3000", "https://[2a01:4f8::1]", "172.32.0.1", "https://100.128.0.1"]) {
      const r = resolveDemoPassword({ PUBLIC_URL: u });
      expect(r.source, u).toBe("generated");
      expect(r.password, u).not.toBe(WELL_KNOWN_DEMO_PASSWORD);
      expect(() => resolveDemoPassword({ PUBLIC_URL: u, SEED_DEMO_PASSWORD: WELL_KNOWN_DEMO_PASSWORD }), u).toThrow();
    }
  });
  it("localhost und private Adressen bleiben beim bekannten Passwort", () => {
    for (const u of [undefined, "", "http://localhost:3000", "http://127.0.0.1:3100", "https://10.0.0.5", "https://172.16.4.1", "https://172.31.255.1", "https://192.168.1.10", "http://169.254.1.1", "http://[::1]:3000", "http://[fd12::1]", "http://[fe80::1]", "http://podo.local"]) {
      expect(isPubliclyReachable(u), String(u)).toBe(false);
      expect(resolveDemoPassword({ PUBLIC_URL: u }).source, String(u)).toBe("well-known");
    }
    expect(isPrivateAddress("172.15.0.1")).toBe(false);
    expect(isPrivateAddress("::ffff:10.0.0.1")).toBe(true);
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
  });
});
