# shellcheck shell=bash
# Gemeinsame Hilfsfunktionen für update.sh, restore.sh und restore-test.sh (wird per `source` geladen).
# Erkennt den Installationsmodus:
#   - standalone: eigener Caddy aus deploy/docker-compose.yml (install.sh)
#   - subdomain:  hinter einem vorhandenen Caddy, zusätzlich deploy/docker-compose.subdomain.yml
#                 (von install-subdomain.sh erzeugt, ohne den caddy-Dienst)

# Nicht-interaktiv (PODO_NONINTERACTIVE=1, z. B. systemd-Timer → Logdatei): ohne Farben, mit Zeitstempel.
if [ "${PODO_NONINTERACTIVE:-0}" = 1 ]; then
  _ts() { date '+%Y-%m-%d %H:%M:%S'; }
  say()  { printf '%s ▶ %s\n' "$(_ts)" "$*"; }
  info() { printf '%s   %s\n' "$(_ts)" "$*"; }
  warn() { printf '%s ⚠ %s\n' "$(_ts)" "$*" >&2; }
  die()  { printf '%s ✖ %s\n' "$(_ts)" "$*" >&2; exit 1; }
else
  say()  { printf '\n\033[1;32m▶ %s\033[0m\n' "$*"; }
  info() { printf '  %s\n' "$*"; }
  warn() { printf '\033[1;33m⚠ %s\033[0m\n' "$*" >&2; }
  die()  { printf '\n\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }
fi

# Setzt APP_DIR, ENV_FILE, PODO_MODE, COMPOSE, SERVICES und RECREATE (Arrays).
# RECREATE: Dienste, die update.sh immer neu erstellt, weil sie Dateien aus dem Checkout einbinden (backup.sh, Caddyfile).
# git ersetzt diese Dateien; ein laufender Container sähe sonst weiter die alte Fassung.
# shellcheck disable=SC2034  # Variablen werden von den aufrufenden Skripten genutzt
podo_detect() {
  APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  ENV_FILE="$APP_DIR/deploy/.env"
  [ -f "$ENV_FILE" ] || die "deploy/.env fehlt ($ENV_FILE) – ist PodoCRM hier installiert?"
  # Projektname NICHT ändern: er ergibt sich aus dem Ordner der ersten Compose-Datei („deploy“);
  # ein anderer Name würde neue, leere Volumes (Datenbank!) anlegen.
  COMPOSE=(docker compose -f "$APP_DIR/deploy/docker-compose.yml")
  if [ -f "$APP_DIR/deploy/docker-compose.subdomain.yml" ]; then
    PODO_MODE=subdomain
    COMPOSE+=(-f "$APP_DIR/deploy/docker-compose.subdomain.yml")
    SERVICES=(db migrate app backup cron)
    RECREATE=(backup cron)
  else
    PODO_MODE=standalone
    SERVICES=(db migrate app caddy backup cron)
    RECREATE=(backup cron caddy)
  fi
  COMPOSE+=(--env-file "$ENV_FILE")
}

# Caddyfile prüfen, bevor update.sh den eigenen Caddy anfasst (standalone). Mit einer fehlerhaften Datei startet Caddy
# nicht, und die Praxis wäre nicht erreichbar. Fehlerhaft → caddy aus SERVICES und RECREATE nehmen: die laufende Instanz
# bleibt mit ihrer bisherigen Konfiguration online. Rückgabe 1 = Caddy wurde ausgelassen.
caddy_check() {
  [[ " ${SERVICES[*]} " == *" caddy "* ]] || return 0
  local out s
  if out=$("${COMPOSE[@]}" run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 </dev/null); then
    info "Caddyfile geprüft."
    return 0
  fi
  printf '%s\n' "$out" | tail -n 5 | sed 's/^/    /' >&2
  warn "Caddyfile ungültig oder nicht prüfbar (caddy validate, siehe oben). Caddy wird nicht neu erstellt; eine laufende Instanz behält ihre bisherige Konfiguration."
  local -a keep=()
  for s in "${SERVICES[@]}"; do [ "$s" = caddy ] || keep+=("$s"); done
  SERVICES=("${keep[@]}")
  keep=()
  for s in "${RECREATE[@]}"; do [ "$s" = caddy ] || keep+=("$s"); done
  RECREATE=("${keep[@]}")
  return 1
}

# Hinweis beim Rückweg auf einen Stand vor Migration 0074: $1 = Commit mit, $2 = Commit ohne die Migration.
# Der Trigger bleibt in der Datenbank, der alte Code kennt ihn nicht.
billing_guard_hint() {
  local f=drizzle/0074_sicherheit_review.sql
  git cat-file -e "$1:$f" 2>/dev/null || return 0
  git cat-file -e "$2:$f" 2>/dev/null && return 0
  cat >&2 <<HINT

  Dieser Rückweg führt auf einen Stand vor Migration 0074. Ist sie schon eingespielt und wird die
  Datenbank NICHT zurückgespielt, lehnt der Trigger organizations_billing_guard Tarif- und Abo-Änderungen
  der alten Version ab (Stripe, Aktionscodes, Kündigung). Dann als Eigentümer-Rolle entfernen:

    ${COMPOSE[*]} exec db psql -U podo_owner -d podo -c "DROP TRIGGER organizations_billing_guard ON organizations;"

  Vor dem nächsten Update auf einen Stand mit 0074 wieder anlegen. Einzelheiten: docs/BETRIEB.md,
  „Hinweise zum Update mit Migration 0074“ (nach dem Rückweg: git show ${1:0:12}:docs/BETRIEB.md).
HINT
}

# Wert aus deploy/.env lesen, ohne die Datei auszuführen.
env_value() {
  grep -m1 "^$1=" "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true
}

require_docker() {
  command -v docker >/dev/null || die "Docker ist nicht installiert."
  docker info >/dev/null 2>&1 || die "Docker läuft nicht oder keine Berechtigung (als root ausführen)."
  docker compose version >/dev/null 2>&1 || die "Docker Compose (Plugin) fehlt."
}

# App von innen prüfen (funktioniert in beiden Modi, auch ohne veröffentlichten Port).
app_healthy() {
  "${COMPOSE[@]}" exec -T app node -e \
    "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
    >/dev/null 2>&1
}

# Wartet bis zu $1 Sekunden auf /api/health.
wait_healthy() {
  local timeout="${1:-180}" waited=0
  while [ "$waited" -lt "$timeout" ]; do
    if app_healthy; then return 0; fi
    sleep 5
    waited=$((waited + 5))
  done
  return 1
}

backup_running() {
  [ -n "$("${COMPOSE[@]}" ps -q --status running backup 2>/dev/null)" ]
}

# Backup-Datei auflösen: vorhandene Host-Datei bleibt, sonst Name im Volume „backups“ (/backups/…).
backup_path() {
  if [ -f "$1" ]; then printf '%s\n' "$1"
  elif [[ "$1" == /backups/* ]]; then printf '%s\n' "$1"
  else printf '/backups/%s\n' "$(basename "$1")"
  fi
}

# Entschlüsselt ein Backup nach stdout – ohne Klartext auf der Festplatte.
# Quelle: Datei im backups-Volume (über den backup-Container) oder Host-Datei (z. B. aus dem Offsite-Speicher).
# shellcheck disable=SC2016  # $BACKUP_PASSPHRASE wird absichtlich erst im Container ausgewertet
decrypt_backup() {
  local src="$1"
  local gpg_in_container='gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$@" 3<<EOF
$BACKUP_PASSPHRASE
EOF'
  if [ -f "$src" ]; then
    if backup_running; then
      "${COMPOSE[@]}" exec -T backup sh -c "$gpg_in_container" sh < "$src"
    else
      command -v gpg >/dev/null || die "gpg fehlt auf dem Host (apt-get install gnupg) und der backup-Container läuft nicht."
      local pass="${BACKUP_PASSPHRASE:-$(env_value BACKUP_PASSPHRASE)}"
      [ -n "$pass" ] || die "BACKUP_PASSPHRASE weder in der Umgebung noch in deploy/.env gesetzt."
      gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$src" 3<<<"$pass"
    fi
  else
    backup_running || die "backup-Container läuft nicht – Datei $src im Volume nicht erreichbar."
    "${COMPOSE[@]}" exec -T backup sh -c "$gpg_in_container" sh "$src"
  fi
}

# Neuestes Datenbank-Backup im Volume (tägliche und Sicherungen vor Updates).
latest_db_backup() {
  "${COMPOSE[@]}" exec -T backup sh -c 'ls -1t /backups/db-*.dump.gpg 2>/dev/null | head -n1' | tr -d '\r'
}
latest_files_backup() {
  "${COMPOSE[@]}" exec -T backup sh -c 'ls -1t /backups/files-*.tar.gz.gpg 2>/dev/null | head -n1' | tr -d '\r'
}

# Im Backend (/admin) zur Löschung vorgemerkte, fällige Praxen endgültig löschen: nur im nächtlichen Lauf, nur mit
# gelungener Sicherung, nie ein Fehler für das Update. Läuft im migrate-Image mit der Eigentümer-Rolle; als Benutzer der
# App, weil ihr die Dateien gehören.
purge_marked() {
  local app uid vol out n i
  app=$("${COMPOSE[@]}" ps -q app) && [ -n "$app" ] || { warn "Löschlauf übersprungen: App läuft nicht."; return 0; }
  uid=$("${COMPOSE[@]}" exec -T app id -u) || { warn "Löschlauf übersprungen: App nicht erreichbar."; return 0; }
  vol=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/storage"}}{{.Name}}{{end}}{{end}}' "$app") || vol=""
  [ -n "$vol" ] || { warn "Löschlauf übersprungen: Ablage nicht gefunden."; return 0; }
  purge_run() {
    "${COMPOSE[@]}" run --rm --no-deps -T --user "$uid" -e HOME=/tmp -e STORAGE_DIR=/data/storage \
      -e BOOTSTRAP_ADMIN_PASSWORD= -e BOOTSTRAP_PRACTICE_OWNER_PASSWORD= -e SEED_DEMO_PASSWORD= -e DATABASE_SEED_URL= \
      -v "$APP_DIR/src:/app/src:ro" -v "$vol:/data/storage" migrate node_modules/.bin/tsx scripts/purge-organizations.ts --platform "$@"
  }
  out=$(purge_run --count) || { warn "Löschlauf: Prüfung fehlgeschlagen."; return 0; }
  n=$(printf '%s\n' "$out" | sed -n 's/^FAELLIG=\([0-9]*\)$/\1/p' | tail -n1)
  [ -n "$n" ] || { warn "Löschlauf: Anzahl nicht erkannt."; return 0; }
  [ "$n" -gt 0 ] || return 0
  say "Löschlauf: $n vorgemerkte Praxis(en)"
  for i in $(seq 1 24); do # nach einem Update installiert der neue backup-Container erst noch gnupg
    "${COMPOSE[@]}" exec -T backup sh -c 'command -v gpg >/dev/null && pg_isready -q -h db -U podo_owner' 2>/dev/null && break
    [ "$i" = 24 ] && { warn "backup-Container nicht bereit – es wurde nichts gelöscht."; return 0; }
    sleep 5
  done
  "${COMPOSE[@]}" exec -T backup sh -c "$(cat "$APP_DIR/deploy/backup.sh")" backup.sh \
    || { warn "Sicherung fehlgeschlagen – es wurde nichts gelöscht."; return 0; }
  purge_run --execute || warn "Löschlauf mit Fehlern beendet (siehe oben)."
}
