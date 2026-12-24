/**
 * Signierter Verweis auf Impressum/Datenschutzhinweise einer Praxis ohne öffentliche Website und ohne Online-Buchung
 * (/buchen/<slug>/…?h=<exp>.<HMAC>). Ausgestellt nur beim Anzeigen einer Patientenseite, also mit gültigem persönlichem
 * Link (src/server/website.ts, patientPageLegal). Gilt nur für diese Praxis und höchstens LEGAL_REF_SECONDS; enthält keine
 * Kennung der Person oder des Links.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { loadKey, purposeKey } from "./crypto";

export const LEGAL_REF_PARAM = "h";
/** 24 Stunden: Der Anamnesebogen darf lange offen stehen, der Verweis soll aber nicht dauerhaft gelten. */
export const LEGAL_REF_SECONDS = 24 * 3600;

const mac = (organizationId: string, exp: number, key: Buffer) =>
  createHmac("sha256", purposeKey("podo:legal-ref:v1", key)).update(`legal-ref|${organizationId}|${exp}`).digest("base64url");

export function signLegalRef(organizationId: string, opts: { now?: number; key?: Buffer } = {}): string {
  const exp = Math.floor((opts.now ?? Date.now()) / 1000) + LEGAL_REF_SECONDS;
  return `${exp}.${mac(organizationId, exp, opts.key ?? loadKey())}`;
}

/** Signatur (zeitkonstant), Praxis und Ablauf prüfen. */
export function verifyLegalRef(organizationId: string, value: string | null | undefined, opts: { now?: number; key?: Buffer } = {}): boolean {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= (opts.now ?? Date.now())) return false;
  return timingSafeEqual(Buffer.from(m[2]), Buffer.from(mac(organizationId, exp, opts.key ?? loadKey())));
}
