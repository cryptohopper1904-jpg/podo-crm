/** deploy/update.sh: Mit eigenem Caddy wird caddy bei jedem Update und im Rollback neu erstellt, im Subdomain-Modus nie. */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** Führt ein Bash-Stück mit geladener lib.sh aus; `docker` und `git` sind Attrappen (nichts wird gestartet). */
function withLib(script: string, stub: { docker?: string; git?: string }) {
  const dir = mkdtempSync(path.join(tmpdir(), "podo-deploy-"));
  try {
    mkdirSync(path.join(dir, "deploy"));
    mkdirSync(path.join(dir, "bin"));
    copyFileSync("deploy/lib.sh", path.join(dir, "deploy/lib.sh"));
    writeFileSync(path.join(dir, "deploy/.env"), "");
    for (const [name, body] of Object.entries(stub)) {
      writeFileSync(path.join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(path.join(dir, "bin", name), 0o755);
    }
    return execFileSync("bash", ["-c", `set -euo pipefail; exec 2>&1; . "$1/deploy/lib.sh"; podo_detect; ${script}`, "_", dir], { encoding: "utf8", env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("deploy/update.sh: Caddyfile vor dem Neuerstellen prüfen", () => {
  const show = 'caddy_check && echo "rc=0" || echo "rc=1"; echo "S=${SERVICES[*]}"; echo "R=${RECREATE[*]}"';
  it("gültig: Caddy wird neu erstellt", () => {
    const out = withLib(show, { docker: 'case "$*" in *"run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile"*) exit 0;; esac; exit 9' });
    expect(out).toContain("rc=0");
    expect(out).toContain("R=backup cron caddy");
  });
  it("ungültig: Caddy bleibt unangetastet, Fehler wird gezeigt, die übrigen Dienste laufen weiter", () => {
    const out = withLib(show, { docker: 'echo "Error: unrecognized directive: tippfehler"; exit 1' });
    expect(out).toContain("rc=1");
    expect(out).toContain("unrecognized directive: tippfehler");
    expect(out).toMatch(/^S=db migrate app backup cron$/m);
    expect(out).toMatch(/^R=backup cron$/m);
  });
  it("geprüft wird vor jedem Start – im Update und im Rollback", () => {
    const src = readFileSync("deploy/update.sh", "utf8");
    const up = [...src.matchAll(/^\s+(?:if )?"\$\{COMPOSE\[@\]\}" up -d (?:--build )?"\$\{SERVICES\[@\]\}"/gm)].map((m) => m.index);
    const check = [...src.matchAll(/^\s+caddy_check \|\|/gm)].map((m) => m.index);
    expect(up).toHaveLength(2);
    expect(check).toHaveLength(2);
    expect(check[0]).toBeLessThan(up[0]);
    expect(check[1]).toBeGreaterThan(up[0]);
    expect(check[1]).toBeLessThan(up[1]);
  });
});

describe("deploy/update.sh: Rückweg vor Migration 0074", () => {
  // Attrappe: nur der Commit „neu“ enthält die Migration
  const git = 'case "$*" in "cat-file -e neu"*) exit 0;; esac; exit 1';
  it("nennt Trigger, Befehl und Doku", () => {
    const out = withLib("billing_guard_hint neu alt", { git });
    expect(out).toContain("DROP TRIGGER organizations_billing_guard ON organizations;");
    expect(out).toContain("docs/BETRIEB.md");
    expect(readFileSync("docs/BETRIEB.md", "utf8")).toContain("### Hinweise zum Update mit Migration 0074");
    expect(readFileSync("drizzle/0074_sicherheit_review.sql", "utf8")).toMatch(/CREATE TRIGGER organizations_billing_guard/);
  });
  it("schweigt, wenn beide Stände die Migration haben oder keiner", () => {
    expect(withLib("billing_guard_hint neu neu; billing_guard_hint alt alt", { git })).toBe("");
  });
  it("wird im Rollback und beim Downgrade ausgegeben", () => {
    const src = readFileSync("deploy/update.sh", "utf8");
    expect(src).toContain('billing_guard_hint "$TARGET" "$PREV"');
    expect(src).toContain('billing_guard_hint "$PREV" "$TARGET"');
  });
});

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

describe("deploy/lib.sh: nächtlicher Löschlauf (purge_marked)", () => {
  const docker = (o: { count?: string; backup?: number }) => `case "$*" in
  *" ps -q app"*) echo c1;;
  *"exec -T app id -u"*) echo 999;;
  inspect*) echo deploy_storage;;
  *--count*) echo "${o.count ?? "FAELLIG=1"}";;
  *"command -v gpg"*) exit 0;;
  *"exec -T backup"*) exit ${o.backup ?? 0};;
  *--execute*) echo GELOESCHT;;
esac`;
  const run = (o: { count?: string; backup?: number }) => withLib("echo SICHERN > \"$1/deploy/backup.sh\"; purge_marked; echo ENDE", { docker: docker(o) });
  it("löscht nach gelungener Sicherung", () => {
    expect(run({})).toMatch(/1 vorgemerkte Praxis[\s\S]*GELOESCHT[\s\S]*ENDE/);
  });
  it("löscht nicht ohne Sicherung, ohne Fällige oder bei unklarer Anzahl – und bricht das Update nie ab", () => {
    for (const o of [{ backup: 1 }, { count: "FAELLIG=0" }, { count: "kaputt" }]) {
      const out = run(o);
      expect(out).not.toContain("GELOESCHT");
      expect(out).toContain("ENDE");
    }
  });
  it("läuft nur im automatischen Update", () => {
    const calls = readFileSync("deploy/update.sh", "utf8").split(/\r?\n/).filter((l) => /^\s+[^#]*purge_marked/.test(l)).map((l) => l.trim());
    expect(calls).toEqual(['[ "$DRY_RUN" = 1 ] || purge_marked', '[ "$AUTO" = 1 ] && purge_marked']);
  });
});
