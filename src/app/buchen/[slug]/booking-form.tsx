"use client";

import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { keepValues } from "@/lib/forms";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button, Card, Checkbox, Field, FormError, FormSuccess, Input, Textarea, cx } from "@/components/ui";
import { bookAction } from "./actions";

type S = { id: string; name: string; priceCents: number; durationMin: number };
const eur = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const dayLabel = (iso: string) => new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
const dayLong = (iso: string) => new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));

/** Auswahl-Knopf: gewählt = getönte Fläche, kräftiger Rand und Häkchen (nicht nur Farbe), dazu aria-pressed */
const choiceCls = (on: boolean) => cx("cursor-pointer rounded-xl font-semibold", on ? "bg-primary-soft text-primary-soft-text ring-2 ring-primary" : "border border-border-strong bg-surface hover:bg-surface-2");

/**
 * Öffentliche Terminanfrage in drei Schritten (Sie-Form, ältere Zielgruppe: Grundschrift 18 px, große Flächen).
 * Barrierefreiheit: gewählte Leistung/Tag/Uhrzeit mit aria-pressed und Häkchen, benannte Gruppen, neue Schritte werden
 * angesagt (role="status") und ins Bild gescrollt; nach dem Absenden bleibt die Erfolgsmeldung stehen und bekommt den
 * Fokus (das Formular verschwindet). Fehler stehen oben (Sammelmeldung) und am Feld.
 */
export function BookingForm({ slug, services, days, privacyHref }: { slug: string; services: S[]; days: { date: string; slots: Record<number, string[]> }[]; privacyHref: string }) {
  const [state, action, pending] = useActionState(bookAction, undefined);
  const [svc, setSvc] = useState<S | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const step2 = useRef<HTMLHeadingElement>(null);
  const step3 = useRef<HTMLHeadingElement>(null);
  const slots = svc && date ? days.find((d) => d.date === date)?.slots[svc.durationMin] ?? [] : [];
  const fe = (pending ? undefined : state?.fieldErrors) ?? {};
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Nach der Wahl den nächsten Schritt ins Bild holen (auf dem Handy läge er sonst unter der Leistungsliste)
  useEffect(() => {
    if (svc) step2.current?.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
  }, [svc]);
  useEffect(() => {
    if (time) step3.current?.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
  }, [time]);
  const announce = !svc
    ? ""
    : !date || !time
      ? `Schritt 2: Tag und Uhrzeit wählen. Gewählt: ${svc.name}${date ? `, ${dayLong(date)}` : ""}.`
      : `Schritt 3: Ihre Angaben. Gewählt: ${svc.name}, ${dayLong(date)}, ${time} Uhr.`;
  return (
    <div className="mt-8">
      <FormSuccess message={state?.ok} focus />
      <p className="sr-only" role="status">{state?.ok ? "" : announce}</p>
      {state?.ok ? null : (
        <form onSubmit={keepValues(action)} noValidate className="flex flex-col gap-6 [&_input]:text-lg [&_label]:text-base [&_textarea]:text-lg">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="serviceId" value={svc?.id ?? ""} />
          <input type="hidden" name="date" value={date ?? ""} />
          <input type="hidden" name="time" value={time ?? ""} />
          {/* Honigtopf gegen Bots: ganz ausgeblendet (kein Bedienelement in aria-hidden) */}
          <div className="hidden"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
          <FormError message={state?.error} revealKey={state} />
          <Card>
            <h2 className="mb-3 font-display text-xl font-semibold">1. Leistung</h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Leistung wählen">
              {services.map((s) => {
                const on = svc?.id === s.id;
                return (
                  <button key={s.id} type="button" aria-pressed={on} onClick={() => { setSvc(s); setTime(null); }} className={cx("flex min-h-16 items-center gap-3 p-4 text-left", choiceCls(on))}>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold wrap-break-word">{s.name}</span>
                      <span className={cx("block text-base font-normal", on ? "" : "text-muted")}>{s.durationMin} Min · {eur.format(s.priceCents / 100)}</span>
                    </span>
                    {on ? <Check size={22} aria-hidden className="shrink-0" /> : <ChevronRight size={20} aria-hidden className="shrink-0 text-muted" />}
                  </button>
                );
              })}
            </div>
          </Card>
          {svc ? (
            <Card>
              <h2 ref={step2} className="mb-3 scroll-mt-4 font-display text-xl font-semibold">2. Tag und Uhrzeit</h2>
              <div className="flex gap-2 overflow-x-auto p-1 pb-2" role="group" aria-label="Tag wählen">
                {days.map((d) => {
                  const on = date === d.date;
                  return (
                    <button key={d.date} type="button" disabled={!d.slots[svc.durationMin]?.length} aria-pressed={on} onClick={() => { setDate(d.date); setTime(null); }}
                      className={cx("flex h-16 min-w-24 shrink-0 items-center justify-center gap-1 px-3 text-base disabled:cursor-not-allowed disabled:opacity-40", choiceCls(on))}>
                      {on ? <Check size={18} aria-hidden className="shrink-0" /> : null}
                      {dayLabel(d.date)}
                    </button>
                  );
                })}
              </div>
              {date ? (
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Uhrzeit wählen">
                  {slots.length ? slots.map((t) => {
                    const on = time === t;
                    return (
                      <button key={t} type="button" aria-pressed={on} onClick={() => setTime(t)} className={cx("inline-flex h-12 items-center gap-1 px-4 text-lg tabular-nums", choiceCls(on))}>
                        {on ? <Check size={18} aria-hidden className="shrink-0" /> : null}
                        {t}<span className="sr-only"> Uhr</span>
                      </button>
                    );
                  }) : <p className="text-base text-muted">An diesem Tag ist leider nichts mehr frei.</p>}
                </div>
              ) : (
                <p className="mt-3 text-base text-muted">Bitte wählen Sie einen Tag. Blasse Tage sind ausgebucht.</p>
              )}
            </Card>
          ) : null}
          {svc && date && time ? (
            <Card>
              <h2 ref={step3} className="mb-1 scroll-mt-4 font-display text-xl font-semibold">3. Ihre Angaben</h2>
              <p className="mb-4 text-base text-muted">
                Ihr Wunschtermin: <strong className="text-text">{dayLong(date)}, {time} Uhr</strong> · {svc.name}. Alle Felder ohne „optional“ sind Pflicht.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Vorname" error={fe.firstName}><Input name="firstName" required autoComplete="given-name" className="h-12" /></Field>
                <Field label="Nachname" error={fe.lastName}><Input name="lastName" required autoComplete="family-name" className="h-12" /></Field>
                <Field label="Telefonnummer (Mobil oder Festnetz)" error={fe.phone} hint="Unter dieser Nummer meldet sich die Praxis bei Ihnen, z. B. 030 1234567.">
                  <Input name="phone" type="tel" required autoComplete="tel" className="h-12" />
                </Field>
                <Field label="E-Mail (optional)" error={fe.email}><Input name="email" type="email" autoComplete="email" className="h-12" /></Field>
                <Field label="Nachricht (optional, bitte keine Diagnosen)" className="sm:col-span-2" error={fe.note}><Textarea name="note" rows={2} maxLength={500} /></Field>
              </div>
              {/* Information statt Pflicht-Häkchen (Art. 13 DSGVO verlangt Information, keine Bestätigung) */}
              <p className="mt-4 text-base text-muted">
                Informationen zur Verarbeitung Ihrer Daten finden Sie in den{" "}
                <Link href={privacyHref} className="font-semibold text-primary underline underline-offset-2">Datenschutzhinweisen der Praxis</Link>.
              </p>
              <Checkbox name="noShow" required aria-invalid={fe.noShow ? true : undefined} aria-describedby={fe.noShow ? "noshow-fehler" : undefined} className="text-base" label="Nicht rechtzeitig (24 h) abgesagte Termine können in Rechnung gestellt werden." />
              {fe.noShow ? <p id="noshow-fehler" className="text-base font-medium text-danger">{fe.noShow}</p> : null}
              <Button type="submit" disabled={pending} className="mt-4 h-auto min-h-12 w-full py-2.5 text-center text-lg whitespace-normal">
                {pending ? "Wird gesendet …" : `Termin anfragen: ${dayLabel(date)}, ${time} Uhr`}
              </Button>
              <p className="mt-2 text-center text-base text-muted">Die Anfrage ist noch keine feste Buchung – die Praxis bestätigt Ihren Termin.</p>
            </Card>
          ) : null}
        </form>
      )}
    </div>
  );
}
