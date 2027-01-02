import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { isSafeReturnPath } from "@/lib/safe-path";
import { and, eq, gt, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db, withOrg, type Tx } from "@/db";
import { auditLog, memberships, organizations, sessions, supportGrants, users } from "@/db/schema";
import { accessMode, type AccessInfo, type OrgBilling } from "@/lib/plans";
import { billingModeOf, type BillingMode } from "@/lib/features";
import { legalPending } from "@/lib/legal";
import { effectiveCan, isReadPermission, mutationAllowedWithoutPermission, pickActiveGrant, type SupportContext } from "./access";
import { can, type Permission, type Role } from "./permissions";
import { clientIpFrom } from "./client-ip";
import { acceptedSessionCookieNames, readSessionToken, sessionCookieName, sessionCookieOptions } from "./cookie";
import { createSupportViewLog } from "./support-view";
import { isMutatingRequest } from "./read-requests";
import { TWO_FACTOR_SETUP_PATH, twoFactorPending } from "./two-factor";

/** Eigenes Passwort statt des Startpassworts der einladenden Praxis festlegen (users.must_change_password) */
export const OWN_PASSWORD_PATH = "/login/passwort-festlegen";
/** AGB und AVV annehmen, bevor eine vom Betreiber angelegte Praxis nutzbar ist */
export const LEGAL_PATH = "/login/vertraege";

/** Name des Sitzungs-Cookies in dieser Umgebung (Produktion: __Host-podo_session), siehe ./cookie.ts */
export const SESSION_COOKIE = sessionCookieName();
const SESSION_HOURS = 12;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export async function requestMeta() {
  const h = await headers();
  return {
    // Nur so viele X-Forwarded-For-Einträge von rechts, wie Proxys vertraut wird (TRUSTED_PROXY_HOPS, docs/BETRIEB.md)
    ip: clientIpFrom(h.get("x-forwarded-for"), h.get("x-real-ip")),
    userAgent: h.get("user-agent")?.slice(0, 300) ?? null,
  };
}

const newToken = () => randomBytes(32).toString("base64url");

async function setSessionCookie(token: string, expiresAt: Date) {
  const jar = await cookies();
  jar.set(sessionCookieName(), token, sessionCookieOptions(expiresAt));
}

/**
 * `checked`: Stand des Kontos, gegen den das Passwort geprüft wurde. Hat sich Passwort oder 2FA seitdem geändert (z. B.
 * Zurücksetzen bei der Ernennung zum Admin), entsteht keine Sitzung (false). Die Sperre auf der Kontozeile reiht das ein.
 */
export async function createSession(userId: string, organizationId: string | null, verified: boolean, checked?: { passwordHash: string; totpEnabled: boolean }): Promise<boolean> {
  const token = newToken();
  const meta = await requestMeta();
  // Unbestätigte Sitzungen (2FA ausstehend) laufen nach 10 Minuten ab
  const expiresAt = new Date(Date.now() + (verified ? SESSION_HOURS * 3600_000 : 10 * 60_000));
  const created = await db.transaction(async (tx) => {
    if (checked) {
      const [u] = await tx.select({ passwordHash: users.passwordHash, totpEnabled: users.totpEnabled }).from(users).where(eq(users.id, userId)).for("update");
      if (!u || u.passwordHash !== checked.passwordHash || u.totpEnabled !== checked.totpEnabled) return false;
    }
    await tx.insert(sessions).values({ id: sha256(token), userId, organizationId, verified, expiresAt, ip: meta.ip, userAgent: meta.userAgent });
    return true;
  });
  if (created) await setSessionCookie(token, expiresAt);
  return created;
}

/** Kontozeile VOR der Sitzung sperren – überall dieselbe Reihenfolge, sonst warten zwei Vorgänge aufeinander (Deadlock) */
const lockAccountOf = (tx: Tx, sessionId: string) =>
  tx.select({ id: users.id }).from(users).where(eq(users.id, sql`(select user_id from sessions where id = ${sessionId})`)).for("update");

/**
 * Neues Token beim Wechsel der Praxis (eigene Praxis, Support betreten/verlassen): alte Zeile löschen,
 * neue mit gleichem Bestätigungs-Status (2FA) und gleichem Ablauf anlegen (kein Verlängern durch Wechseln).
 * Das alte Token ist danach wertlos. false, wenn die Sitzung nicht (mehr) existiert oder fremd ist.
 */
export async function rotateSession(sessionId: string, userId: string, organizationId: string | null): Promise<boolean> {
  const token = newToken();
  const meta = await requestMeta().catch(() => ({ ip: null, userAgent: null }));
  const created = await db.transaction(async (tx) => {
    // Kontozeile zuerst sperren: Werden gleichzeitig alle Sitzungen beendet (platform-admins.ts), überlebt die neue nicht
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    // gesperrte Sitzungen (Übergabe-Modus) werden nie rotiert – sonst wäre die neue Sitzung entsperrt
    const [old] = await tx
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, new Date()), isNull(sessions.lockedAt)))
      .returning();
    if (!old) return null;
    await tx.insert(sessions).values({
      id: sha256(token),
      userId,
      organizationId,
      verified: old.verified,
      totpFailures: old.totpFailures,
      // Praxiswechsel/Support ist keine neue Anmeldung – Neuigkeiten nicht erneut zeigen
      changelogShownAt: old.changelogShownAt,
      expiresAt: old.expiresAt,
      ip: meta.ip ?? old.ip,
      userAgent: meta.userAgent ?? old.userAgent,
    });
    return old;
  });
  if (!created) return false;
  await setSessionCookie(token, created.expiresAt);
  return true;
}

/**
 * Entzug: alle Sitzungen einer Person löschen (optional nur die einer Praxis bzw. außer der aktuellen).
 * Aufgerufen bei 2FA-Sperre (das Passwort war bekannt), Deaktivierung der Mitgliedschaft und Passwortwechsel.
 * NICHT bei Passwort-Fehlversuchen – sonst könnte ein Angreifer die echte Person ausloggen (DoS).
 */
export async function revokeUserSessions(userId: string, opts: { organizationId?: string; exceptSessionId?: string } = {}): Promise<number> {
  const conds = [eq(sessions.userId, userId)];
  if (opts.organizationId) conds.push(eq(sessions.organizationId, opts.organizationId));
  if (opts.exceptSessionId) conds.push(ne(sessions.id, opts.exceptSessionId));
  const gone = await db.delete(sessions).where(and(...conds)).returning({ id: sessions.id });
  return gone.length;
}

export async function destroySession() {
  const jar = await cookies();
  const token = readSessionToken(jar);
  if (token) await db.delete(sessions).where(eq(sessions.id, sha256(token)));
  // __Host-Cookies lassen sich nur mit denselben Attributen (Secure, Path=/) löschen
  for (const name of acceptedSessionCookieNames()) if (jar.get(name)) jar.set(name, "", { ...sessionCookieOptions(new Date(0)), maxAge: 0 });
}

/** Nach erfolgreicher 2FA: alte Sitzung verwerfen und ein NEUES Token ausgeben (Session-Fixation). */
export async function markSessionVerified() {
  const jar = await cookies();
  const token = readSessionToken(jar);
  if (!token) return;
  const [cur] = await db.select({ userId: sessions.userId }).from(sessions).where(eq(sessions.id, sha256(token)));
  if (!cur) return;
  const meta = await requestMeta();
  const next = newToken();
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600_000);
  // ein Schritt mit Sperre auf der Kontozeile, wie in rotateSession
  const done = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, cur.userId)).for("update");
    const [old] = await tx.delete(sessions).where(and(eq(sessions.id, sha256(token)), isNull(sessions.lockedAt))).returning();
    if (!old) return false;
    await tx.insert(sessions).values({ id: sha256(next), userId: old.userId, organizationId: old.organizationId, verified: true, expiresAt, ip: meta.ip, userAgent: meta.userAgent });
    return true;
  });
  if (done) await setSessionCookie(next, expiresAt);
}

/**
 * Liest die Sitzung INKLUSIVE gesperrter (Übergabe-Modus). Nur für /entsperren, getAuthState und das Sperren selbst.
 * Eine Sperre älter als HANDOVER_MAX_MS beendet die Sitzung (auch beim Entsperren gilt die 30-Minuten-Grenze).
 */
export const getSessionIncludingLocked = cache(async () => {
  const jar = await cookies();
  const token = readSessionToken(jar);
  if (!token) return null;
  const id = sha256(token);
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .limit(1);
  if (row?.session.lockedAt && Date.now() - row.session.lockedAt.getTime() > HANDOVER_MAX_MS) {
    await db.delete(sessions).where(eq(sessions.id, row.session.id));
    return null;
  }
  return row ?? null;
});

/**
 * Liest die Sitzung (gecacht pro Request). null, wenn keine gültige Sitzung existiert ODER sie gesperrt ist
 * (Übergabe-Modus) – so kann kein direkter Nutzer (2FA-Einrichtung, Praxiswechsel, Plattform-Aktionen …) eine
 * gesperrte Sitzung verwenden oder durch Rotation entsperren.
 */
export const getSession = cache(async () => {
  const row = await getSessionIncludingLocked();
  return row && !row.session.lockedAt ? row : null;
});

export type AuthContext = {
  sessionId: string;
  user: { id: string; email: string; name: string; totpEnabled: boolean; isPlatformAdmin: boolean };
  /** billingMode: Praxis-Modus aus settings.billingMode (src/lib/features.ts); fehlt → mit Kassenzulassung */
  organization: { id: string; name: string; slug: string; smallBusiness: boolean; state: string; billingMode?: BillingMode };
  /** Tarif/Abo-Felder der Praxis */
  billing: OrgBilling;
  access: AccessInfo;
  /** Praxis im Nur-Lesen-Modus (Abo) – Lesen und Export bleiben immer möglich */
  readOnly: boolean;
  /** gesetzt, wenn ein Plattform-Admin per Support-Freigabe (Break-Glass) in der Praxis ist */
  support: SupportContext | null;
  /** aktuelle Anfrage ist schreibend (alles außer GET/HEAD und den Lese-POSTs in ./read-requests.ts) */
  mutating: boolean;
  role: Role;
  can: (p: Permission) => boolean;
};

/**
 * Methode/Pfad der Anfrage – vom Proxy (src/proxy.ts) gesetzt und dabei überschrieben (nicht fälschbar).
 * FAIL CLOSED: fehlt der Header, gilt die Anfrage als schreibend.
 */
async function requestInfo() {
  try {
    const h = await headers();
    const path = h.get("x-podo-path")?.slice(0, 300) ?? null;
    // GET/HEAD und ausdrücklich gelistete Lese-POSTs (./read-requests.ts) sind nicht schreibend
    return { mutating: isMutatingRequest(h.get("x-podo-method"), path), path };
  } catch {
    return { mutating: true, path: null };
  }
}

/** Entprellung der support.view-Einträge (je Freigabe + Pfad höchstens 1× je 60 s), siehe ./support-view.ts */
const supportViews = createSupportViewLog();

const billingOf = (o: typeof organizations.$inferSelect): OrgBilling => ({
  plan: o.plan,
  subscriptionStatus: o.subscriptionStatus,
  trialEndsAt: o.trialEndsAt,
  currentPeriodEnd: o.currentPeriodEnd,
  pastDueSince: o.pastDueSince,
  seats: o.seats,
});

/** Aktive Support-Freigabe einer Praxis für einen Plattform-Admin (support_grants unterliegt RLS). */
export async function findActiveSupportGrant(organizationId: string, userId: string, now = new Date()): Promise<SupportContext | null> {
  const rows = await withOrg(organizationId, (tx) =>
    tx
      .select()
      .from(supportGrants)
      .where(and(eq(supportGrants.organizationId, organizationId), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, now))),
  );
  return pickActiveGrant(rows, userId, now);
}

/**
 * Ergebnis der Anmeldeprüfung: `auth` = Praxis-Zugriff; `twoFactorSetupRequired` = bestätigte Sitzung, aber die
 * Pflicht-2FA (Inhaber:in, Plattform-Admin, ggf. alle Rollen der Praxis – ./two-factor.ts) ist noch nicht aktiv.
 * Dann gibt es KEINEN Praxis-Zugriff (auch nicht für Route-Handler), Seiten leiten zur 2FA-Einrichtung.
 */
export type AuthState = { auth: AuthContext | null; twoFactorSetupRequired: boolean; /** Übergabe-Modus aktiv */ locked?: boolean; /** noch das Startpasswort der einladenden Praxis – kein Praxis-Zugriff */ ownPasswordRequired?: boolean; /** AGB/AVV der Praxis noch nicht angenommen – kein Praxis-Zugriff */ legalRequired?: boolean };
const NONE: AuthState = { auth: null, twoFactorSetupRequired: false };
const PENDING_2FA: AuthState = { auth: null, twoFactorSetupRequired: true };
const START_PASSWORD: AuthState = { auth: null, twoFactorSetupRequired: false, ownPasswordRequired: true };
const LEGAL: AuthState = { auth: null, twoFactorSetupRequired: false, legalRequired: true };
const LOCKED: AuthState = { auth: null, twoFactorSetupRequired: false, locked: true };

/** Übergabe-Modus: nach so langer Sperre ist die Sitzung beendet (dann Anmeldung mit Passwort + 2FA) */
export const HANDOVER_MAX_MS = 30 * 60_000;
/** Fehlversuche beim Entsperren, danach wird die Sitzung beendet */
export const HANDOVER_MAX_FAILURES = 5;

/**
 * Übergabe-Modus starten: die aktuelle Sitzung wird gesperrt (getAuthState liefert dann keine Praxisdaten mehr,
 * requireAuth leitet auf /entsperren). Nur interne Rücksprungpfade.
 */
export async function lockCurrentSession(returnPath: string) {
  const row = await getSession();
  if (!row) return false;
  const safe = isSafeReturnPath(returnPath) ? returnPath : "/heute";
  // Neues Token beim Sperren: setzt das Cookie neu (leert den Seiten-Zwischenspeicher des Routers, „Zurück“ zeigt
  // keine Praxisseiten mehr aus dem Cache) und macht das alte Token wertlos.
  const token = newToken();
  const moved = await db.transaction(async (tx) => {
    await lockAccountOf(tx, row.session.id);
    const [old] = await tx.delete(sessions).where(and(eq(sessions.id, row.session.id), isNull(sessions.lockedAt))).returning();
    if (!old) return null;
    await tx.insert(sessions).values({ ...old, id: sha256(token), lockedAt: new Date(), lockReturn: safe, unlockFailures: 0 });
    return old;
  });
  if (!moved) return false;
  await setSessionCookie(token, moved.expiresAt);
  return true;
}

/**
 * Übergabe beenden: gesperrte Zeile durch eine neue, entsperrte mit NEUEM Token ersetzen (das während der Übergabe
 * auf dem Gerät liegende Token wird wertlos). false, wenn die Sitzung nicht (mehr) gesperrt ist.
 */
export async function unlockAndRotate(sessionId: string): Promise<boolean> {
  const token = newToken();
  const moved = await db.transaction(async (tx) => {
    await lockAccountOf(tx, sessionId);
    const [old] = await tx.delete(sessions).where(and(eq(sessions.id, sessionId), isNotNull(sessions.lockedAt))).returning();
    if (!old) return null;
    await tx.insert(sessions).values({ ...old, id: sha256(token), lockedAt: null, lockReturn: null, unlockFailures: 0 });
    return old;
  });
  if (!moved) return false;
  await setSessionCookie(token, moved.expiresAt);
  return true;
}

/** Nur interne, einfache Pfade (src/lib/safe-path.ts) */
export { isSafeReturnPath };

export const getAuth = cache(async (): Promise<AuthContext | null> => (await getAuthState()).auth);

export const getAuthState = cache(async (): Promise<AuthState> => {
  const row = await getSessionIncludingLocked();
  if (!row || !row.session.verified) return NONE;
  // Übergabe-Modus: Gerät liegt bei der Patient:in – keine Praxisdaten, bis PIN/Passwort eingegeben ist
  if (row.session.lockedAt) return LOCKED;
  // Startpasswort, das die einladende Praxis kennt: kein Zugriff auf irgendeine Praxis, bis ein eigenes festgelegt ist
  if (row.user.mustChangePassword) return START_PASSWORD;
  if (!row.session.organizationId) return row.user.isPlatformAdmin && !row.user.totpEnabled ? PENDING_2FA : NONE;
  const orgId = row.session.organizationId;
  const req = await requestInfo();
  const [m] = await db
    .select({ membership: memberships, org: organizations })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, row.user.id), eq(memberships.organizationId, orgId), eq(memberships.active, true)))
    .limit(1);

  let org: typeof organizations.$inferSelect;
  let role: Role;
  let support: SupportContext | null = null;
  if (m) {
    if (twoFactorPending({ totpEnabled: row.user.totpEnabled, role: m.membership.role as Role, isPlatformAdmin: row.user.isPlatformAdmin, orgSettings: m.org.settings })) return PENDING_2FA;
    if (legalPending(m.org.settings)) return LEGAL;
    org = m.org;
    role = m.membership.role as Role;
  } else {
    // Keine Mitgliedschaft: nur Plattform-Admin MIT 2FA und gültiger Freigabe der Praxis (Break-Glass)
    const grant = row.user.isPlatformAdmin && row.user.totpEnabled ? await findActiveSupportGrant(orgId, row.user.id) : null;
    const [o] = grant ? await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1) : [];
    if (!grant || !o) {
      if (!row.user.isPlatformAdmin) return NONE;
      // Freigabe abgelaufen/widerrufen: zurück in die eigene Praxis (falls vorhanden)
      const [own] = await db
        .select({ organizationId: memberships.organizationId })
        .from(memberships)
        .where(and(eq(memberships.userId, row.user.id), eq(memberships.active, true)))
        .limit(1);
      await db.update(sessions).set({ organizationId: own?.organizationId ?? null }).where(eq(sessions.id, row.session.id));
      await db.insert(auditLog).values({ organizationId: orgId, userId: row.user.id, action: "support.ended", meta: { reason: "keine gültige Freigabe (abgelaufen, widerrufen oder nie erteilt)" }, ip: row.session.ip });
      if (!own) return row.user.totpEnabled ? NONE : PENDING_2FA;
      return loadOwn(row, own.organizationId, req);
    }
    org = o;
    role = "owner"; // nur für Anzeige; die Rechte begrenzt effectiveCan()
    support = grant;
    // Seitenansichten, Downloads und jede schreibende Anfrage im Support-Modus → Audit-Log der Praxis
    // (ohne Ausnahme nach Client-Headern; derselbe Pfad je Freigabe höchstens einmal pro Minute)
    if (supportViews.shouldLog(grant.grantId, req)) {
      const meta = await requestMeta().catch(() => ({ ip: null }));
      await db.insert(auditLog).values({
        organizationId: org.id,
        userId: row.user.id,
        action: "support.view",
        entity: "support_grant",
        entityId: grant.grantId,
        meta: { path: req.path, method: req.mutating ? "write" : "read" },
        ip: meta.ip,
      });
    }
  }
  return { auth: build(row, org, role, support, req.mutating), twoFactorSetupRequired: false };
});

type SessionRow = NonNullable<Awaited<ReturnType<typeof getSession>>>;

async function loadOwn(row: SessionRow, orgId: string, req: { mutating: boolean }): Promise<AuthState> {
  const [m] = await db
    .select({ membership: memberships, org: organizations })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, row.user.id), eq(memberships.organizationId, orgId), eq(memberships.active, true)))
    .limit(1);
  if (!m) return NONE;
  if (twoFactorPending({ totpEnabled: row.user.totpEnabled, role: m.membership.role as Role, isPlatformAdmin: row.user.isPlatformAdmin, orgSettings: m.org.settings })) return PENDING_2FA;
  if (legalPending(m.org.settings)) return LEGAL;
  return { auth: build(row, m.org, m.membership.role as Role, null, req.mutating), twoFactorSetupRequired: false };
}

function build(row: SessionRow, org: typeof organizations.$inferSelect, role: Role, support: SupportContext | null, mutating: boolean): AuthContext {
  const billing = billingOf(org);
  const access = accessMode(billing);
  const readOnly = access.mode === "readonly";
  const state = { role, readOnly, mutating, support };
  return {
    sessionId: row.session.id,
    user: { id: row.user.id, email: row.user.email, name: row.user.name, totpEnabled: row.user.totpEnabled, isPlatformAdmin: row.user.isPlatformAdmin },
    organization: { id: org.id, name: org.name, slug: org.slug, smallBusiness: org.smallBusiness, state: org.state, billingMode: billingModeOf(org.settings) },
    billing,
    access,
    readOnly,
    support,
    mutating,
    role,
    can: (p) => effectiveCan(state, p),
  };
}

/** Weiterleitung bei fehlendem Recht: freundliche Erklärung im Nur-Lesen-/Support-Modus, sonst „kein Zugriff“. */
export function denyAccess(auth: AuthContext, permission?: Permission): never {
  if (auth.support && (!permission || !isReadPermission(permission))) redirect("/nur-lesen?grund=support");
  if (auth.readOnly && auth.mutating && (!permission || can(auth.role, permission))) redirect("/nur-lesen");
  redirect("/kein-zugriff");
}

/**
 * Für Seiten und Server Actions: erzwingt Login (und optional ein Recht).
 *
 * Nur-Lesen-Modus (Abo abgelaufen/überfällig): Bei SCHREIBENDEN Anfragen (Server Actions, POST-Routen)
 * gelten nur noch *.read-Rechte – requireAuth("x.write"/"x.manage"/"import.run") leitet auf /nur-lesen um.
 * Seitenaufrufe (GET) bleiben unverändert sichtbar; Lesen und Export sind nie gesperrt.
 * Ausnahme `allowReadOnly`: Aktionen, die zum Beheben nötig sind (Abo/Zahlung, Support-Freigabe).
 * requireAuth() ohne Recht (eigenes Passwort, 2FA) bleibt erlaubt.
 *
 * Support-Modus: nur *.read-Rechte (Scope „write“: zusätzlich Konfiguration); schreibende Anfragen
 * ohne Recht werden im Lesemodus ebenfalls abgelehnt.
 */
export async function requireAuth(permission?: Permission, opts: { allowReadOnly?: boolean } = {}): Promise<AuthContext> {
  const { auth, twoFactorSetupRequired, locked, ownPasswordRequired, legalRequired } = await getAuthState();
  if (!auth) redirect(locked ? "/entsperren" : ownPasswordRequired ? OWN_PASSWORD_PATH : twoFactorSetupRequired ? TWO_FACTOR_SETUP_PATH : legalRequired ? LEGAL_PATH : "/login");
  if (!mutationAllowedWithoutPermission(auth)) denyAccess(auth, permission);
  if (permission && !auth.can(permission)) {
    const fixingSubscription = opts.allowReadOnly && auth.readOnly && !auth.support && can(auth.role, permission);
    if (!fixingSubscription) denyAccess(auth, permission);
  }
  return auth;
}
