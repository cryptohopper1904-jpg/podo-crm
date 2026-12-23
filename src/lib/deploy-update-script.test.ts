/** deploy/update.sh: Mit eigenem Caddy wird caddy bei jedem Update und im Rollback neu erstellt, im Subdomain-Modus nie. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

function detect(mode: "standalone" | "subdomain") {
  const dir = mkdtempSync(path.join(tmpdir(), "podo-deploy-"));
  try {
    mkdirSync(path.join(dir, "deploy"));
    copyFileSync("deploy/lib.sh", path.join(dir, "deploy/lib.sh"));
    writeFileSync(path.join(dir, "deploy/.env"), "");
    // install-subdomain.sh legt diese Datei an – daran erkennt lib.sh den Modus
    if (mode === "subdomain") writeFileSync(path.join(dir, "deploy/docker-compose.subdomain.yml"), "");
    const out = execFileSync("bash", ["-c", 'set -euo pipefail; . "$1/deploy/lib.sh"; podo_detect "$1" >/dev/null; echo "$PODO_MODE"; echo "${RECREATE[*]}"; echo "${SERVICES[*]}"', "_", dir], { encoding: "utf8" });
    const [m, recreate, services] = out.trim().split("\n");
    return { mode: m, recreate: recreate.split(" "), services: services.split(" ") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("deploy/update.sh: neu erstellte Dienste", () => {
  it("eigener Caddy: backup, cron und caddy", () => {
    const d = detect("standalone");
    expect(d.recreate).toEqual(["backup", "cron", "caddy"]);
    expect(d.services).toEqual(expect.arrayContaining(d.recreate));
  });
  it("Subdomain-Modus (Caddy der anderen App): nur backup und cron", () => {
    const d = detect("subdomain");
    expect(d.recreate).toEqual(["backup", "cron"]);
    expect(d.services).not.toContain("caddy");
  });
  it("Update, Probelauf und Rollback verwenden dieselbe Liste", () => {
    const src = readFileSync("deploy/update.sh", "utf8");
    expect(src.match(/--force-recreate --no-deps "\$\{RECREATE\[@\]\}"/g)).toHaveLength(3);
    expect(src).not.toMatch(/--no-deps backup cron/);
  });
});
