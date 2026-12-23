"use client";

import { useActionState, useMemo, useRef, useState } from "react";
import { keepValues } from "@/lib/forms";
import { Button, Card, Checkbox, Field, FormError, FormSuccess, Input, Select, Textarea } from "@/components/ui";
import { DENOMINATIONS, denominationLabel, isNote, MOVEMENT_KINDS, MOVEMENT_LABEL } from "@/lib/kasse/labels";
import { addMovementAction, closeDayAction, setExternalRegisterAction } from "./actions";

const eur = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const fmt = (c: number) => eur.format(c / 100);

/** Einlage/Entnahme im Kassenbuch erfassen */
export function MovementForm() {
  const [state, action, pending] = useActionState(addMovementAction, undefined);
  return (
    <form onSubmit={keepValues(action)} className="@container flex flex-col gap-4">
      <FormError message={state?.error} />
      <FormSuccess message={state?.ok} />
      {/* Breite nach Karte (steht auf dem iPad halb breit neben dem Kassenbestand), nicht nach Bildschirm */}
      <div className="grid items-start gap-4 @sm:grid-cols-2 @2xl:grid-cols-3">
        <Field label="Art">
          <Select name="kind" defaultValue="payout">
            {MOVEMENT_KINDS.map((k) => (
              <option key={k} value={k}>{MOVEMENT_LABEL[k]}</option>
            ))}
          </Select>
        </Field>
        <Field label="Betrag (€)" hint="immer positiv – Einlage/Entnahme ergibt sich aus der Art">
          <Input name="amount" inputMode="decimal" placeholder="20,00" required />
        </Field>
        <Field label="Grund / Beleg *" className="@sm:col-span-2 @2xl:col-span-1" hint="steht unveränderbar im Z-Bon – keine Namen oder Gesundheitsdaten">
          <Input name="reason" maxLength={300} placeholder="z. B. Briefmarken, Beleg Nr. 12" required />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="secondary" disabled={pending}>{pending ? "…" : "Im Kassenbuch erfassen"}</Button>
      </div>
    </form>
  );
}

const CLOSE_STEPS = ["Zählen", "Prüfen", "Abschließen"] as const;

/**
 * Tagesabschluss (Z-Bon) als geführter Ablauf in einem Formular: 1 Zählen (Zählprotokoll) → 2 Prüfen (Soll, gezählt,
 * Differenz – erst jetzt, nicht schon vor dem Zählen) → 3 Abschließen (Bestätigung). Alle Felder bleiben im Formular
 * (ausgeblendete Schritte per `hidden`), abgeschickt wird wie bisher; die Kassenlogik (closeDayAction) ist unverändert.
 * Das Zählprotokoll je Schein/Münze bleibt Pflichtweg: der Abschluss speichert die Stückzahlen, eine bloße Summe
 * ließe sich darin nicht wahrheitsgemäß ablegen.
 */
export function CloseDayForm({
  today,
  minDate,
  expectedWithoutOpeningCents,
  openingCents,
  needsOpening,
}: {
  today: string;
  minDate: string | null;
  /** Soll-Bestand ohne Anfangsbestand (Bareinnahmen + Bewegungen) */
  expectedWithoutOpeningCents: number;
  openingCents: number;
  needsOpening: boolean;
}) {
  const [state, action, pending] = useActionState(closeDayAction, undefined);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState("");
  const [step, setStep] = useState(0);
  const checkRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const counted = useMemo(() => DENOMINATIONS.reduce((s, d) => s + d * (Number.parseInt(counts[d] ?? "", 10) || 0), 0), [counts]);
  const anyCounted = DENOMINATIONS.some((d) => (counts[d] ?? "") !== "");
  const openingValue = needsOpening ? Math.round((Number(opening.replace(/\./g, "").replace(",", ".")) || 0) * 100) : openingCents;
  const expected = openingValue + expectedWithoutOpeningCents;
  const diff = counted - expected;
  const go = (next: number) => {
    // Schritt 2 → 3: Pflichtangaben des Prüf-Schritts (Buchungstag, Begründung) prüfen, solange sie sichtbar sind
    if (next > step && step === 1) {
      const invalid = Array.from(checkRef.current?.querySelectorAll<HTMLInputElement>("input") ?? []).find((el) => !el.checkValidity());
      if (invalid) {
        invalid.reportValidity();
        return;
      }
    }
    setStep(next);
    requestAnimationFrame(() => headRef.current?.focus());
  };
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-4">
      <FormError message={state?.error} />
      <Card>
        <ol aria-label="Schritte des Tagesabschlusses" className="mb-4 flex flex-wrap gap-x-4 gap-y-2 text-sm font-semibold">
          {CLOSE_STEPS.map((label, i) => (
            <li key={label} aria-current={i === step ? "step" : undefined} className={`flex items-center gap-2 ${i === step ? "text-text" : "text-muted"}`}>
              <span aria-hidden className={`flex size-7 items-center justify-center rounded-full tabular-nums ${i < step ? "bg-primary text-on-primary" : i === step ? "bg-primary-soft text-primary-soft-text ring-2 ring-primary" : "bg-surface-2"}`}>
                {i < step ? "✓" : i + 1}
              </span>
              <span className={i === step ? "underline decoration-primary decoration-2 underline-offset-4" : undefined}>
                <span className="sr-only">Schritt {i + 1}: </span>
                {label}
                {i < step ? <span className="sr-only"> (erledigt)</span> : null}
              </span>
            </li>
          ))}
        </ol>
        <h3 ref={headRef} tabIndex={-1} className="mb-3 font-display text-xl font-semibold focus:outline-none">
          {step === 0 ? "1 · Bargeld zählen" : step === 1 ? "2 · Prüfen" : "3 · Abschließen"}
        </h3>

        <div hidden={step !== 0}>
          <p className="mb-4 text-sm text-muted">Trag je Schein und Münze die Stückzahl ein – leere Felder zählen als 0.</p>
          {needsOpening ? (
            <div className="mb-4 max-w-sm">
              <Field label="Anfangsbestand (€)" hint="Nur beim ersten Abschluss: Wechselgeld, das zu Beginn in der Kasse lag. Danach wird der gezählte Bestand übernommen.">
                <Input name="opening" inputMode="decimal" placeholder="100,00" value={opening} onChange={(e) => setOpening(e.target.value)} />
              </Field>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {DENOMINATIONS.map((d) => {
              const n = Number.parseInt(counts[d] ?? "", 10) || 0;
              return (
                <Field key={d} label={`${isNote(d) ? "Schein" : "Münze"} ${denominationLabel(d)}`}>
                  <Input
                    name={`d_${d}`}
                    type="number"
                    min={0}
                    max={100000}
                    step={1}
                    inputMode="numeric"
                    value={counts[d] ?? ""}
                    onChange={(e) => setCounts((c) => ({ ...c, [d]: e.target.value }))}
                    aria-describedby={`sum_${d}`}
                  />
                  {/* Zwischensumme nur, wenn etwas eingetragen ist – 15-mal „0,00 €“ ist nur Rauschen */}
                  <span id={`sum_${d}`} className="min-h-4 text-xs tabular-nums text-muted">{n ? fmt(d * n) : ""}</span>
                </Field>
              );
            })}
          </div>
          <p className="mt-4 rounded-xl bg-surface-2 p-3 text-[15px]">
            <span className="text-sm text-muted">Gezählt bisher</span>{" "}
            <strong className="font-display text-2xl font-semibold tabular-nums" aria-live="polite">{fmt(counted)}</strong>
          </p>
        </div>

        <div hidden={step !== 1} ref={checkRef}>
          {!anyCounted ? <p className="mb-3 text-sm text-muted">Du hast nichts eingetragen – der gezählte Bestand ist damit 0,00 €.</p> : null}
          <dl className="grid grid-cols-1 gap-3 text-[15px] sm:grid-cols-3">
            <div className="rounded-xl bg-surface-2 p-3"><dt className="text-sm text-muted">Soll laut PodoHero</dt><dd className="font-display text-2xl font-semibold tabular-nums">{fmt(expected)}</dd></div>
            <div className="rounded-xl bg-surface-2 p-3"><dt className="text-sm text-muted">Gezählt (Ist)</dt><dd className="font-display text-2xl font-semibold tabular-nums">{fmt(counted)}</dd></div>
            <div className={`rounded-xl p-3 ${diff === 0 ? "bg-primary-soft text-primary-soft-text" : "bg-accent-soft text-accent-soft-text"}`}>
              <dt className="text-sm">Differenz</dt>
              <dd className="font-display text-2xl font-semibold tabular-nums">{diff > 0 ? "+" : ""}{fmt(diff)}{diff === 0 ? <span className="ml-2 text-sm font-medium">stimmt</span> : null}</dd>
            </div>
          </dl>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Buchungstag" hint="Alle bis dahin nicht abgeschlossenen Zahlungen und Kassenbuch-Einträge gehören in diesen Abschluss.">
              <Input type="date" name="businessDate" defaultValue={today} max={today} min={minDate ?? undefined} required />
            </Field>
            {needsOpening ? null : (
              <Field label="Anfangsbestand" hint="gezählter Bestand des letzten Abschlusses">
                <Input value={fmt(openingCents)} readOnly aria-readonly />
              </Field>
            )}
            {diff !== 0 ? (
              <Field label="Begründung der Differenz (Pflicht)" className="sm:col-span-2" hint="steht unveränderbar im Z-Bon">
                <Input name="differenceReason" maxLength={300} required placeholder="z. B. Wechselgeld falsch herausgegeben" />
              </Field>
            ) : null}
          </div>
        </div>

        <div hidden={step !== 2}>
          <p className="mb-4 text-[15px]">
            Gezählt <strong className="tabular-nums">{fmt(counted)}</strong> · Soll <strong className="tabular-nums">{fmt(expected)}</strong> · Differenz{" "}
            <strong className="tabular-nums">{diff > 0 ? "+" : ""}{fmt(diff)}</strong>
          </p>
          <Field label="Notiz (optional)">
            <Textarea name="note" maxLength={500} />
          </Field>
          <div className="mt-4">
            <Checkbox name="confirm" label="Bestand gezählt. Mir ist klar: Der Abschluss ist endgültig, Zahlungen dieses Tages sind danach gesperrt." required={step === 2} />
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {step < 2 ? (
            <Button type="button" onClick={() => go(step + 1)}>{step === 0 ? "Weiter: Prüfen" : "Weiter: Abschließen"}</Button>
          ) : (
            <Button type="submit" disabled={pending}>{pending ? "Abschluss läuft …" : "Tagesabschluss erstellen (Z-Bon)"}</Button>
          )}
          {step > 0 ? <Button type="button" variant="secondary" onClick={() => go(step - 1)}>Zurück</Button> : null}
        </div>
      </Card>
    </form>
  );
}

/**
 * Umschalten „Eigene Praxiskasse verwenden“ (Praxisinhaber:in). Pflichtfeld Kassensystem/Grund (steht im Protokoll),
 * Bestätigung per Häkchen und Rückfrage; Fehlermeldung statt stiller Aktion.
 */
export function ExternalRegisterForm({ active }: { active: boolean }) {
  const [state, action, pending] = useActionState(setExternalRegisterAction, undefined);
  const question = active
    ? "Wieder mit der PodoHero-Kasse arbeiten? Bar-, Karten- und Gutscheinzahlungen werden dann wieder von PodoHero signiert, belegt und im Tagesabschluss erfasst."
    : "Eigene Praxiskasse verwenden? PodoHero vermerkt Bar-, Karten- und Gutscheinzahlungen dann nur noch an der Rechnung – Beleg, TSE und Tagesabschluss kommen aus deiner Praxiskasse.";
  return (
    <form
      onSubmit={(e) => {
        if (!window.confirm(question)) {
          e.preventDefault();
          return;
        }
        keepValues(action)(e);
      }}
      className="mt-3 flex flex-col gap-3"
    >
      <FormError message={state?.error} />
      <FormSuccess message={state?.ok} />
      <input type="hidden" name="on" value={active ? "0" : "1"} />
      <Field
        label="Kassensystem / Grund *"
        hint={
          active
            ? "z. B. „Praxiskasse außer Betrieb, ab heute wieder PodoHero“ – steht im Protokoll, keine Patientendaten"
            : "z. B. Hersteller und Modell der Praxiskasse mit TSE-Seriennummer – steht im Protokoll, keine Patientendaten"
        }
      >
        <Input name="reason" minLength={3} maxLength={200} required placeholder={active ? "Grund für das Zurückschalten" : "Hersteller, Modell, TSE-Seriennummer"} />
      </Field>
      <Checkbox
        name="confirm"
        required
        label={
          active
            ? "Mir ist klar: Ab jetzt signiert und belegt wieder PodoHero; die Praxiskasse erfasst diese Zahlungen nicht mehr."
            : "Mir ist klar: Jede Bar-, Karten- und Gutscheinzahlung muss zuerst in der Praxiskasse erfasst werden; PodoHero vermerkt sie nur."
        }
      />
      <div>
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? "…" : active ? "Wieder mit PodoHero-Kasse arbeiten" : "Eigene Praxiskasse verwenden"}
        </Button>
      </div>
    </form>
  );
}
