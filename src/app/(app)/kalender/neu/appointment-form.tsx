"use client";

import { keepValues, withConnection } from "@/lib/forms";
import { useActionState, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button, Card, Checkbox, Field, FieldSlot, FormActions, FormError, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { PatientSelect } from "@/components/patient-select";
import type { PickerPatient } from "@/lib/calendar-patient-search";
import { createAppointmentAction, createAppointmentInDialogAction, type DialogApptState } from "../actions";
import { FreeSlotFinder, type PickedSlot } from "../free-slot-finder";
import { SlotWarning, slotQueryFromForm, type SlotQuery } from "../slot-warning";
import { PrescriptionPlanner, type PlannerQuery } from "../prescription-planner";

type S = { id: string; code: string; name: string; durationMin: number };
type T = { id: string; name: string };

/**
 * Neuer Termin. Prüfung auf dem Server (noValidate: deutsche Meldungen oben im Formular, werden angesprungen; die
 * Kurzfassung steht neben dem klebenden „Termin eintragen“). Selten Gebrauchtes (Titel, Wiederholung, Hausbesuch,
 * Notiz) unter „Weitere Optionen“ – die Felder bleiben im Formular, auch eingeklappt.
 */
export function AppointmentForm({
  patient = null,
  services,
  team,
  defaults,
  cancelHref,
  blocksTab,
  canCreatePatients = false,
  variant = "page",
  onCreated,
  onCancel,
  apply,
  gkv = false,
}: {
  /** vorausgewählte Person (aus der Akte) */
  patient?: PickerPatient | null;
  services: S[];
  team: T[];
  defaults: { date: string; time: string; therapistId: string; durationMin: number; serviceIds: string[]; todayIso: string };
  cancelHref: string;
  /** Reiter „Sperrzeit“ vorhanden (Hinweis für Einträge ohne Patient:in) */
  blocksTab: boolean;
  /** neue Patient:in direkt aus der Suche anlegen (patients.write) */
  canCreatePatients?: boolean;
  /** „dialog“: im Fenster über dem Kalender – kein Seitenwechsel nach dem Speichern, ohne „Freien Termin finden“ */
  variant?: "page" | "dialog";
  onCreated?: (c: { id: string; date: string; n: number }) => void;
  onCancel?: () => void;
  /** Datum/Uhrzeit/Behandler:in übernehmen (z. B. Klick auf einen anderen freien Platz im Kalender); `n` ändert sich je Klick */
  apply?: { date?: string; time?: string; therapistId?: string; n: number } | null;
  /** Kassen-Themen aktiv (billingMode): Verordnung zum Termin wählbar */
  gkv?: boolean;
}) {
  const dialog = variant === "dialog";
  const [state, action, pending] = useActionState(withConnection((dialog ? createAppointmentInDialogAction : createAppointmentAction) as (s: DialogApptState, f: FormData) => Promise<DialogApptState>), undefined);
  const [picked, setPicked] = useState<string[]>(defaults.serviceIds);
  const formRef = useRef<HTMLFormElement>(null);
  const duration = useMemo(() => services.filter((s) => picked.includes(s.id)).reduce((a, s) => a + s.durationMin, 0) || defaults.durationMin, [picked, services, defaults.durationMin]);
  const [slot, setSlot] = useState<SlotQuery>({ therapistId: defaults.therapistId, date: defaults.date, time: defaults.time, durationMin: defaults.durationMin });
  // Dauer: aus den Leistungen, bis sie von Hand geändert wird (das Feld wird bei neuer Leistungsdauer neu belegt)
  const [durOverride, setDurOverride] = useState<{ forDuration: number; value: number } | null>(null);
  const slotDuration = durOverride?.forDuration === duration ? durOverride.value : duration;
  const error = pending ? null : state?.error;
  // Meldungen am Feld (vom Server, src/app/(app)/kalender/actions.ts) – zusätzlich zur Sammelmeldung oben
  const fe = (pending ? undefined : state?.fieldErrors) ?? {};
  const [plan, setPlan] = useState<PlannerQuery>({ patientId: patient?.id ?? "", date: defaults.date, repeatWeeks: 0, repeatCount: 1 });
  const pickPatient = useCallback((sel: PickerPatient | null) => setPlan((p) => ({ ...p, patientId: sel?.id ?? "" })), []);
  const readPlan = (f: HTMLFormElement, patientId?: string) => {
    const fd = new FormData(f);
    const num = (k: string, d: number) => (Number.isFinite(Number(fd.get(k))) && String(fd.get(k) ?? "") !== "" ? Number(fd.get(k)) : d);
    setPlan((p) => ({ patientId: patientId ?? p.patientId, date: String(fd.get("date") ?? ""), repeatWeeks: num("repeatWeeks", 0), repeatCount: num("repeatCount", 1) }));
  };
  /** Vorschlag aus „Freien Termin finden“ ins Formular übernehmen */
  const pick = (p: PickedSlot) => {
    const f = formRef.current;
    if (!f) return;
    const set = (name: string, v: string) => {
      const el = f.elements.namedItem(name);
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) el.value = v;
    };
    set("date", p.date);
    set("time", p.time);
    set("therapistId", p.therapistId);
    setSlot(slotQueryFromForm(f, duration));
    readPlan(f);
    f.querySelector<HTMLInputElement>("input[name=time]")?.focus();
  };
  const applySlot = useEffectEvent((a: NonNullable<typeof apply>) => {
    const f = formRef.current;
    const cur = (n: string) => (f?.elements.namedItem(n) as HTMLInputElement | null)?.value ?? "";
    pick({ date: a.date ?? cur("date"), time: a.time ?? cur("time"), therapistId: a.therapistId ?? cur("therapistId") });
  });
  useEffect(() => {
    if (apply) applySlot(apply);
  }, [apply]);
  const reported = useRef<unknown>(null);
  useEffect(() => {
    if (state?.created && reported.current !== state) {
      reported.current = state;
      onCreated?.(state.created);
    }
  }, [state, onCreated]);
  return (
    <div className="flex flex-col gap-6">
      {dialog ? null : <FreeSlotFinder todayIso={defaults.todayIso} team={team} defaultTherapistId={defaults.therapistId} duration={slotDuration} onPick={pick} />}
      <form
        ref={formRef}
        noValidate
        onSubmit={keepValues(action)}
        onChange={(e) => {
          const q = slotQueryFromForm(e.currentTarget, duration);
          if ((e.target as unknown as { name?: string }).name === "durationMin") setDurOverride({ forDuration: duration, value: q.durationMin });
          setSlot(q);
          readPlan(e.currentTarget);
        }}
        className="flex flex-col gap-6"
        aria-busy={pending || undefined}
      >
        <FormError message={state?.error} revealKey={state} />
        {state?.conflict ? <Checkbox name="allowConflict" value="1" label="Trotzdem eintragen (Doppelbelegung, Abwesenheit bzw. Sperrzeit)" /> : null}
        <Card>
          <div className="grid grid-cols-1 gap-4">
            <PatientSelect
              initial={patient}
              name="patientId"
              canCreate={canCreatePatients}
              onChange={pickPatient}
              error={fe.patientId}
              hint={blocksTab ? "Pause, Schulung o. Ä. ohne Patient:in: Reiter „Sperrzeit“ oben." : "Ohne Patient:in: unter „Weitere Optionen“ einen Titel angeben."}
            />
          </div>
        </Card>
        <Card>
          <p className="mb-2 text-sm font-medium" id="leistungen">Leistungen (bestimmen die Dauer)</p>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="leistungen">
            {services.map((s) => (
              <label
                key={s.id}
                title={`Kürzel ${s.code}`}
                className={`flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-xl px-3.5 py-1.5 text-sm font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary ${picked.includes(s.id) ? "bg-primary-soft text-primary-soft-text ring-2 ring-primary" : "border border-border-input bg-surface"}`}
              >
                <input type="checkbox" name="serviceId" value={s.id} className="sr-only" defaultChecked={defaults.serviceIds.includes(s.id)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, s.id] : x.filter((y) => y !== s.id)))} />
                {/* Name ausgeschrieben (Kürzel kennt am Empfang nicht jede:r); Leistungen ohne eigene Dauer sind Zuschläge */}
                {picked.includes(s.id) ? <Check size={16} aria-hidden className="shrink-0" /> : null}
                <span className="min-w-0 wrap-break-word">
                  {s.name} <span className="font-normal whitespace-nowrap">· {s.durationMin > 0 ? `${s.durationMin} Min` : "Zuschlag"}</span>
                </span>
              </label>
            ))}
          </div>
          <div className={`mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 ${dialog ? "" : "lg:grid-cols-4"}`}>
            <Field label="Datum" error={fe.date}><Input type="date" name="date" defaultValue={defaults.date} required /></Field>
            <Field label="Uhrzeit" error={fe.time}><Input type="time" name="time" step={300} defaultValue={defaults.time} required /></Field>
            <Field label="Dauer" error={fe.durationMin}><Input suffix="Min" type="number" name="durationMin" key={duration} defaultValue={duration} min={5} max={480} /></Field>
            <Field label="Behandler:in" error={fe.therapistId}>
              <Select name="therapistId" defaultValue={defaults.therapistId}>{team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
            </Field>
            <Field label="Quelle">
              <Select name="source" defaultValue="phone">
                <option value="phone">Telefon</option><option value="manual">Praxis</option><option value="whatsapp">WhatsApp</option><option value="email">E-Mail</option><option value="doctolib">Doctolib</option><option value="online">Online</option>
              </Select>
            </Field>
          </div>
          <div className="mt-4"><SlotWarning query={{ ...slot, durationMin: slotDuration }} /></div>
          {gkv ? <div className="mt-4"><PrescriptionPlanner query={plan} /></div> : null}
        </Card>
        <details open={fe.title || fe.repeatWeeks || fe.repeatCount || fe.notes ? true : undefined} className="group rounded-[var(--radius-card)] border border-border bg-surface">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-5 font-semibold [&::-webkit-details-marker]:hidden">
            Weitere Optionen
            <span className="text-sm font-normal text-muted">Titel, Wiederholung, Hausbesuch, Notiz</span>
            <ChevronDown size={18} aria-hidden className="ml-auto shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="grid grid-cols-1 gap-4 border-t border-border p-5 sm:grid-cols-2">
            <Field label="Titel (optional)" className="sm:col-span-2" error={fe.title}><Input name="title" placeholder="wird sonst aus den Leistungen gebildet" maxLength={200} /></Field>
            <Field label="Wiederholen alle" hint="0 = einmaliger Termin" error={fe.repeatWeeks}><Input suffix="Wochen" type="number" stepper name="repeatWeeks" min={0} max={26} defaultValue={0} /></Field>
            <Field label="Anzahl Termine" error={fe.repeatCount}><Input type="number" stepper name="repeatCount" min={1} max={12} defaultValue={1} /></Field>
            <FieldSlot spacer="hidden"><Checkbox name="homeVisit" label="Hausbesuch" /></FieldSlot>
            <Field label="Notiz" className="sm:col-span-2" hint="Keine Gesundheitsangaben." error={fe.notes}><Textarea name="notes" rows={2} maxLength={2000} /></Field>
          </div>
        </details>
        <FormActions error={error} sticky={!dialog} className={dialog ? "sticky bottom-0 z-20 -mx-4 border-t border-border bg-surface px-4 py-3 sm:-mx-5 sm:px-5" : undefined}>
          <Button type="submit" disabled={pending}>{pending ? "Wird eingetragen …" : "Termin eintragen"}</Button>
          {dialog ? (
            <Button type="button" variant="ghost" onClick={onCancel}>Abbrechen</Button>
          ) : (
            <LinkButton variant="ghost" href={cancelHref}>Abbrechen</LinkButton>
          )}
        </FormActions>
      </form>
    </div>
  );
}
