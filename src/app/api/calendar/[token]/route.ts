import { NextResponse, type NextRequest } from "next/server";
import { and, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { db, withOrg } from "@/db";
import { appointments, appointmentServices, memberships, organizations, patients, services, users } from "@/db/schema";
import { can } from "@/lib/auth/permissions";
import { clientIpFrom } from "@/lib/auth/client-ip";
import { parseCalendarToken, verifyCalendarMac } from "@/lib/calendar-token";
import { clientKey, createRateLimiter } from "@/lib/rate-limit";
import { buildIcs, initials, type IcsEvent } from "@/lib/ical";

/**
 * Ungültige Anfragen je Anschluss: 20 in 10 Minuten, danach 429 statt 404. Gültige Links werden dadurch NIE gesperrt –
 * Kalender-Dienste (Google, Apple) rufen viele Abos über dieselben Adressen ab, dort reichte sonst ein fremder kaputter
 * Link, um alle anderen zu blockieren.
 */
const failLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 20 });

/**
 * Persönlicher iCal-Feed (Termine der letzten 30 und nächsten 120 Tage).
 * Datenschutz: KEINE Patientennamen – nur Initialen, Zeit und Leistungskürzel; kein Praxisname,
 * keine Hausbesuchs-Kennzeichnung, keine Notizen. Nicht cachen (no-store).
 *
 * Reihenfolge: zuerst die Signatur prüfen (HMAC, zeitkonstant), erst dann drosseln – und nur ungültige Anfragen.
 * Gültig ist ein Link nur mit der aktuellen Zufallskomponente der Person (users.calendar_feed_nonce): „Link neu
 * erzeugen“ macht den alten sofort ungültig; verworfen wird sie beim Sperren der Person und beim Passwortwechsel.
 * Jede Ablehnung antwortet gleich (404) – kein Hinweis, ob es die Person gibt.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/calendar/[token]">) {
  const { token } = await ctx.params;
  const ip = clientKey({ ip: clientIpFrom(req.headers.get("x-forwarded-for"), req.headers.get("x-real-ip")), userAgent: req.headers.get("user-agent") });
  const notFound = () => new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const invalid = () =>
    failLimiter.take(ip) ? notFound() : new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": "600", "Cache-Control": "no-store" } });
  const parsed = parseCalendarToken(token);
  if (!parsed) return invalid();
  let valid = false;
  try {
    const [u] = await db.select({ nonce: users.calendarFeedNonce }).from(users).where(eq(users.id, parsed.userId)).limit(1);
    valid = verifyCalendarMac(parsed, u?.nonce);
  } catch {
    valid = false;
  }
  if (!valid) return invalid();
  const userId = parsed.userId;

  const memberOf = await db
    .select({ id: organizations.id, role: memberships.role })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(memberships.active, true)));
  // Recht bei jedem Abruf prüfen: nach einem Rollenwechsel liefert ein alter Link nichts mehr aus dieser Praxis
  const orgs = memberOf.filter((o) => can(o.role, "integrations.manage"));
  if (orgs.length === 0) return notFound();

  const from = new Date(Date.now() - 30 * 86400_000);
  const to = new Date(Date.now() + 120 * 86400_000);
  const events: IcsEvent[] = [];
  for (const org of orgs) {
    await withOrg(org.id, async (tx) => {
      const rows = await tx
        .select({ a: appointments, firstName: patients.firstName, lastName: patients.lastName })
        .from(appointments)
        .leftJoin(patients, eq(patients.id, appointments.patientId))
        .where(and(eq(appointments.organizationId, org.id), eq(appointments.therapistId, userId), gte(appointments.startsAt, from), lt(appointments.startsAt, to)));
      const ids = rows.map((r) => r.a.id);
      const svc = ids.length
        ? await tx
            .select({ appointmentId: appointmentServices.appointmentId, code: services.code })
            .from(appointmentServices)
            .innerJoin(services, eq(services.id, appointmentServices.serviceId))
            .where(and(eq(appointmentServices.organizationId, org.id), inArray(appointmentServices.appointmentId, ids), ne(services.category, "travel")))
        : [];
      for (const r of rows) {
        const codes = svc.filter((s) => s.appointmentId === r.a.id).map((s) => s.code);
        const who = initials(r.firstName, r.lastName) || "Termin";
        events.push({
          uid: `${r.a.id}@podocrm`,
          start: r.a.startsAt,
          end: r.a.endsAt,
          summary: `${who}${codes.length ? ` · ${codes.join(", ")}` : ""}`,
          status: r.a.status === "cancelled" ? "CANCELLED" : r.a.status === "planned" ? "TENTATIVE" : "CONFIRMED",
        });
      }
    });
  }
  return new NextResponse(buildIcs("PodoHero Termine", events, new Date(), { refreshHours: 1 }), {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store" },
  });
}
