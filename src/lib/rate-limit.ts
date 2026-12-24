/**
 * Einfache Drosselung im Prozessspeicher (gleitendes Fenster). Für mehrere App-Instanzen
 * wäre ein gemeinsamer Speicher (Redis) nötig – für eine Praxis-Instanz ausreichend.
 *
 * Speicherbegrenzung: LRU-Verdrängung (zuletzt benutzte Schlüssel bleiben), nie ein komplettes
 * Leeren – sonst könnte man mit vielen wechselnden Schlüsseln die Sperren aller anderen zurücksetzen.
 *
 * Anfragen ohne verlässliche IP: eigener Schlüssel `noip:<Hash des User-Agents>` (siehe clientKey)
 * mit halbem Limit – sie teilen sich weder einen gemeinsamen „unbekannt“-Eimer (der alle zugleich
 * sperren würde) noch bekommen sie das volle Kontingent.
 */
import { createHash } from "node:crypto";

export const NO_IP_PREFIX = "noip:";

export function createRateLimiter(opts: { windowMs: number; max: number; maxKeys?: number }) {
  const hits = new Map<string, number[]>();
  const maxKeys = opts.maxKeys ?? 10_000;
  const limitFor = (key: string) => (key.includes(NO_IP_PREFIX) ? Math.max(1, Math.floor(opts.max / 2)) : opts.max);
  const recent = (key: string, now: number) => (hits.get(key) ?? []).filter((t) => now - t < opts.windowMs);
  const api = {
    /**
     * true = Limit überschritten (Anfrage ablehnen). Zählt den Aufruf IMMER mit, auch den abgelehnten: Wer weiter anfragt,
     * bleibt gesperrt. Für Kontingente (Mails je Tag, Buchungen …) stattdessen `take` verwenden.
     */
    limited(key: string, now = Date.now()): boolean {
      const list = recent(key, now);
      list.push(now);
      // höchstens max + 1 Zeitstempel behalten: für „gesperrt“ genügt das, abgelehnte Versuche wachsen sonst unbegrenzt
      const grenze = limitFor(key) + 1;
      if (list.length > grenze) list.splice(0, list.length - grenze);
      // ans Ende verschieben (LRU-Reihenfolge = Einfügereihenfolge der Map)
      hits.delete(key);
      hits.set(key, list);
      while (hits.size > maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest === undefined) break;
        hits.delete(oldest);
      }
      return list.length > limitFor(key);
    },
    /** true = Limit bereits erreicht (ohne mitzuzählen). */
    exceeded(key: string, now = Date.now()): boolean {
      return recent(key, now).length >= limitFor(key);
    },
    /** Kontingent: true = zugelassen und gezählt, false = Limit erreicht (abgelehnte Versuche zählen NICHT mit). */
    take(key: string, now = Date.now()): boolean {
      if (api.exceeded(key, now)) return false;
      api.limited(key, now);
      return true;
    },
    /** Einen mit `take` belegten Platz zurückgeben (z. B. weil eine andere Grenze die Nachricht ablehnt). */
    giveBack(key: string) {
      const list = hits.get(key);
      if (!list) return;
      list.pop();
      if (!list.length) hits.delete(key);
    },
    /** Zähler eines Schlüssels löschen (z. B. nach erfolgreicher Anmeldung) */
    clear(key: string) {
      hits.delete(key);
    },
    size: () => hits.size,
    /** Anzahl gespeicherter Zeitstempel eines Schlüssels (für Tests) */
    stored: (key: string) => hits.get(key)?.length ?? 0,
    reset() {
      hits.clear();
    },
  };
  return api;
}

/**
 * IPv6 wird je /64 gezählt (ein Anschluss bekommt meist ein ganzes /64 – sonst ließe sich die Drosselung mit wechselnden
 * Adressen umgehen). IPv4-gemappte Adressen (::ffff:1.2.3.4) zählen als IPv4. Ungültiges bleibt unverändert.
 */
export function ipKey(ip: string): string {
  return ipParts(ip).key;
}

/** IPv6-/48 einer Adresse (größeres Netz eines Anschlusses oder Kunden), null bei IPv4, IPv4-gemappt oder Ungültigem */
export function ipv6Net48(ip: string | null): string | null {
  const groups = ip ? ipParts(ip).groups : null;
  return groups ? `${groups.slice(0, 3).join(":")}::/48` : null;
}

/** Schlüssel (siehe ipKey) und bei echtem IPv6 die acht Gruppen ohne führende Nullen */
function ipParts(ip: string): { key: string; groups: string[] | null } {
  const only = (key: string) => ({ key, groups: null });
  const v = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!v.includes(":")) return only(v);
  const mapped = /^(?:0{0,4}:){0,5}(?::|0{0,4}:)?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
  if (mapped) return only(mapped[1]);
  const parts = v.split("::");
  if (parts.length > 2) return only(v);
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  if (tail.some((x) => x.includes("."))) return only(v); // eingebettetes IPv4 außerhalb ::ffff: – selten, unverändert
  const fill = parts.length === 2 ? Array(Math.max(0, 8 - head.length - tail.length)).fill("0") : [];
  const groups = [...head, ...fill, ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return only(v);
  // IPv4-gemappt in Hex-Form (::ffff:c000:201) → 192.0.2.1
  if (groups.slice(0, 5).every((g) => /^0+$/.test(g)) && groups[5] === "ffff") {
    const n = groups.slice(6).map((g) => parseInt(g, 16));
    return only([n[0] >> 8, n[0] & 255, n[1] >> 8, n[1] & 255].join("."));
  }
  const short = groups.map((g) => g.replace(/^0+(?=.)/, ""));
  return { key: `${short.slice(0, 4).join(":")}::/64`, groups: short };
}

/** Schlüssel für die Drosselung: IP (IPv6 je /64), sonst eigener (strengerer) Eimer je User-Agent. */
export function clientKey(meta: { ip: string | null; userAgent?: string | null }): string {
  if (meta.ip) return ipKey(meta.ip);
  return `${NO_IP_PREFIX}${createHash("sha256").update(meta.userAgent ?? "").digest("hex").slice(0, 16)}`;
}
