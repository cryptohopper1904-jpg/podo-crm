import Link from "next/link";
import { Search } from "lucide-react";
import { MarkLegend } from "@/components/appointment-marks";
import { AppointmentRow } from "@/components/appointment-row";
import { Card, CardTitle, Empty, PageHeader } from "@/components/ui";
import { feedOverlapIds } from "@/lib/appointment-overlap";
import { markKinds, type AppointmentMark } from "@/lib/appointment-marks";
import { requireAuth } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";
import type { TherapistColor } from "@/lib/therapist-colors";
import { appointmentMarks } from "@/server/appointment-marks";
import { billedAppointmentIds, listAppointments } from "@/server/appointments";
import { teamColors } from "@/server/therapist-colors";

export const metadata = { title: "Behandlung" };

/**
 * Einstieg am Behandlungsstuhl (iPad/iPhone): heutige Termine → direkt dokumentieren; darunter die erledigten mit
 * „Quittung“, solange sie nicht abgerechnet sind (dieselbe Regel und dieselben Zeilen wie auf „Heute“).
 */
export default async function DokuEntryPage() {
  const auth = await requireAuth("medical.write");
  const [appts, colors] = await Promise.all([listAppointments(auth, berlinDateIso(), 1), auth.can("appointments.read") ? teamColors(auth) : new Map<string, TherapistColor>()]);
  const rows = appts.filter((r) => r.a.status !== "cancelled");
  const marks = rows.length && auth.can("appointments.read") ? await appointmentMarks(auth, rows.map((r) => r.a.id)) : new Map<string, AppointmentMark>();
  const doneIds = auth.can("invoices.write") ? rows.filter((r) => r.a.status === "done" && r.patient && r.a.source !== "import").map((r) => r.a.id) : [];
  const billed = doneIds.length ? await billedAppointmentIds(auth, doneIds) : new Set<string>();
  const overlaps = feedOverlapIds(appts);
  const open = rows.filter((r) => r.a.status !== "done");
  const done = rows.filter((r) => r.a.status === "done");
  const row = (r: (typeof rows)[number]) => (
    <AppointmentRow
      key={r.a.id}
      row={r}
      canDoc
      canEdit={false}
      from="/doku"
      overlap={overlaps.has(r.a.id)}
      color={r.a.therapistId ? colors.get(r.a.therapistId) : undefined}
      billable={doneIds.includes(r.a.id) && !billed.has(r.a.id)}
      therapistBadge
      mark={marks.get(r.a.id)}
    />
  );
  const legend = (list: typeof rows) =>
    list.some((r) => markKinds(marks.get(r.a.id)).length) ? (
      <p className="mt-3 border-t border-border pt-3 text-xs text-muted">
        <MarkLegend />
      </p>
    ) : null;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Behandlung dokumentieren" subtitle="Heute" />
      <Card className="mb-6">
        <CardTitle>Als Nächstes</CardTitle>
        {open.length === 0 ? <Empty title="Keine offenen Termine heute" /> : open.map(row)}
        {legend(open)}
      </Card>
      {done.length ? (
        <Card className="mb-6">
          <CardTitle>Erledigt</CardTitle>
          {done.map(row)}
          {legend(done)}
        </Card>
      ) : null}
      <Link href="/kunden" className="flex h-14 items-center justify-center gap-2 rounded-xl border border-border bg-surface font-semibold">
        <Search size={18} aria-hidden /> Andere Patient:in suchen
      </Link>
    </div>
  );
}
