"use client";

import { useActionState, useMemo, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useBooking } from "@/lib/booking";
import { keepValues } from "@/lib/forms";
import { dateDe, parseMoney } from "@/lib/format";
import { Button, Card, Checkbox, Field, FormError, FormSuccess, Input, Select, Textarea } from "@/components/ui";
import { DENOMINATIONS, denominationLabel, isNote, MOVEMENT_KINDS, MOVEMENT_LABEL } from "@/lib/kasse/labels";
import type { ExpectedCash } from "@/server/kasse";
import { addMovementAction, closeDayAction, expectedCashAction, setExternalRegisterAction } from "./actions";

const eur = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const fmt = (c: number) => eur.format(c / 100);

/** Einlage/Entnahme im Kassenbuch erfassen */
export function MovementForm() {
  const [state, submit, pending] = useBooking(addMovementAction, { reset: true });
  return (
    <form onSubmit={submit} className="@container flex flex-col gap-4">
      <FormError message={state?.error} revealKey={state} />
      <FormSuccess message={state?.ok} />
      {/* Breite nach Karte (steht auf dem iPad halb breit neben dem Kassenbestand), nicht nach Bildschirm */}
      <div className="grid items-start gap-4 @sm:grid-cols-2 @4xl:grid-cols-3">
        <Field label="Art" className="@sm:col-span-2 @4xl:col-span-1">
          <Select name="kind" defaultValue="payout">
            {MOVEMENT_KINDS.map((k) => (
              <option key={k} value={k}>{MOVEMENT_LABEL[k]}</option>
            ))}
          </Select>
        </Field>
        <Field label="Betrag (€)" hint="immer positiv – Einlage/Entnahme ergibt sich aus der Art">
          <Input name="amount" inputMode="decimal" placeholder="20,00" required />
        </Field>
        <Field label="Grund / Beleg *" hint="steht unveränderbar im Z-Bon – keine Namen oder Gesundheitsdaten">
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

/** Stückzahl aus dem Zählfeld wie der Server (ganze Zahl ≥ 0); alles andere zählt erst nach der Korrektur mit */
const pieces = (v: string | undefined) => {
  const n = Number(v || 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

const OPENING_MSG = "Bitte einen Betrag ab 0 € eingeben, z. B. 100,00 – oder das Feld leer lassen.";
/** Anfangsbestand gültig? (leer = 0 €, sonst Betrag von 0 bis 100.000 € – Grenzen wie closingInput auf dem Server) */
const openingValid = (v: string) => {
  if (!v.trim()) return true;
  const c = parseMoney(v);
  return c !== null && c >= 0 && c <= 10_000_000;
};

/** Soll ohne Anfangsbestand zu einem Buchungstag; `opening` = Anfangsbestand laut Server (null: aus Seite/Formular) */
type Soll = { day: string; cents: number; opening: number | null; /** Zahlungen und Kassenbuch-Einträge in diesem Abschluss */ entries: number };
const toSoll = (e: ExpectedCash): Soll => ({ day: e.businessDate, cents: e.expectedWithoutOpeningCents, opening: e.openingCents, entries: e.entries });

/**
 * Tagesabschluss (Z-Bon) als geführter Ablauf in einem Formular: 1 Zählen (Zählprotokoll) → 2 Prüfen (Soll, gezählt,
 * Differenz – erst jetzt, nicht schon vor dem Zählen) → 3 Abschließen (Bestätigung). Alle Felder bleiben im Formular
 * (ausgeblendete Schritte per `hidden`), abgeschickt wird wie bisher; die Kassenlogik (closeDayAction) ist unverändert.
 * Weiter geht es nur, wenn alle Eingaben des sichtbaren Schritts gültig sind. Das Formular ist `noValidate`: der Browser
 * könnte ein ungültiges Feld in einem ausgeblendeten Schritt nicht zeigen und bräche das Absenden stumm ab – stattdessen
 * springt submit() zum betroffenen Schritt und meldet das Feld dort.
 * Der Abschluss ist unumkehrbar: abgeschickt wird nur über den Knopf „Tagesabschluss erstellen“ in Schritt 3. Er ist
 * bewusst kein submit-Knopf (sonst löst Enter in einem Feld ihn aus) und hat einen eigenen `key` (sonst verwendet React
 * den „Weiter“-Knopf weiter). Wer Schritt 3 verlässt, bestätigt neu – die Zahlen können sich geändert haben.
 * Das Soll kommt je Buchungstag vom Server (dieselbe Auswahl wie im Abschluss) und wird in Schritt 2 neu geholt.
 * Das Zählprotokoll je Schein/Münze bleibt Pflichtweg: der Abschluss speichert die Stückzahlen, eine bloße Summe
 * ließe sich darin nicht wahrheitsgemäß ablegen.
 */
export function CloseDayForm({
  today,
  openDays,
  initialDay,
  minDate,
  expectedWithoutOpeningCents,
  entries,
  openingCents,
  needsOpening,
}: {
  today: string;
  /** Tage mit offenen Vorgängen, ältester zuerst */
  openDays: string[];
  /** Vorbelegung: ältester offener Tag */
  initialDay: string;
  minDate: string | null;
  /** Soll-Bestand ohne Anfangsbestand (Bareinnahmen + Bewegungen) */
  expectedWithoutOpeningCents: number;
  /** Anzahl der offenen Vorgänge (Zahlungen + Kassenbuch-Einträge) */
  entries: number;
  openingCents: number;
  needsOpening: boolean;
}) {
  const [state, send, pending] = useBooking(closeDayAction);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState("");
  const [step, setStep] = useState(0);
  const [day, setDay] = useState(initialDay);
  const [confirmed, setConfirmed] = useState(false);
  /** Soll vom Server; bis dahin gelten die Werte der Seite (Stand: Laden, vorgeschlagener Buchungstag) */
  const [soll, setSoll] = useState<Soll>({ day: initialDay, cents: expectedWithoutOpeningCents, opening: null, entries });
  const [sollStatus, setSollStatus] = useState<{ loading: boolean; error?: string }>({ loading: false });
  const sollRequest = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const armed = useRef(false);
  // neue Kassenbewegung auf derselben Seite (revalidatePath) → Soll des vorgeschlagenen Tags mitziehen
  const [seenProp, setSeenProp] = useState(`${expectedWithoutOpeningCents}|${entries}`);
  if (seenProp !== `${expectedWithoutOpeningCents}|${entries}`) {
    setSeenProp(`${expectedWithoutOpeningCents}|${entries}`);
    if (soll.day === initialDay) setSoll({ ...soll, cents: expectedWithoutOpeningCents, entries });
  }
  // abgelehnt, weil der Server anders rechnet: aktuelles Soll zeigen und zurück zu „Prüfen“ (Begründung, neu bestätigen)
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state?.expected) {
      setSoll(toSoll(state.expected));
      setSollStatus({ loading: false });
      setConfirmed(false);
      setStep(1);
    }
  }
  // jede Änderung des Solls (Tag, Betrag, Anfangsbestand, Anzahl) hebt die Bestätigung auf – bestätigt war der alte Stand
  const sollKey = `${soll.day}|${soll.cents}|${soll.opening}|${soll.entries}`;
  const [seenSoll, setSeenSoll] = useState(sollKey);
  if (seenSoll !== sollKey) {
    setSeenSoll(sollKey);
    setConfirmed(false);
  }
  const loadSoll = async (iso: string) => {
    const request = ++sollRequest.current;
    setSollStatus({ loading: true });
    const res = await expectedCashAction(iso).catch(() => ({ error: "Das Soll konnte nicht geladen werden – bitte die Verbindung prüfen." }));
    if (request !== sollRequest.current) return; // inzwischen anderer Tag gewählt
    if ("expected" in res) setSoll(toSoll(res.expected));
    setSollStatus({ loading: false, error: "error" in res ? res.error : undefined });
  };
  const panels = useRef<(HTMLDivElement | null)[]>([]);
  const headRef = useRef<HTMLHeadingElement>(null);
  const counted = useMemo(() => DENOMINATIONS.reduce((s, d) => s + d * pieces(counts[d]), 0), [counts]);
  const anyCounted = DENOMINATIONS.some((d) => (counts[d] ?? "") !== "");
  const openingValue = soll.opening ?? (needsOpening ? (parseMoney(opening) ?? 0) : openingCents);
  const expected = openingValue + soll.cents;
  const diff = counted - expected;
  /** erstes ungültiges Feld eines Schritts (auch wenn der Schritt gerade ausgeblendet ist) */
  const firstInvalid = (i: number) =>
    Array.from(panels.current[i]?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? []).find((el) => {
      if (el.name === "opening") el.setCustomValidity(openingValid(el.value) ? "" : OPENING_MSG);
      return !el.checkValidity();
    });
  const go = (next: number) => {
    // Soll wird gerade geladen: erst die Zahlen zeigen, dann bestätigen lassen (bei einem Ladefehler geht es weiter, der Server prüft)
    if (next === 2 && sollStatus.loading) return;
    // vor jedem Weiterschalten alle Eingaben des sichtbaren Schritts prüfen (Stückzahlen, Anfangsbestand, Tag, Begründung)
    if (next > step) {
      const invalid = firstInvalid(step);
      if (invalid) {
        invalid.reportValidity();
        return;
      }
    }
    if (next !== 2) setConfirmed(false);
    if (next === 1 && day) void loadSoll(day);
    setStep(next);
    requestAnimationFrame(() => headRef.current?.focus());
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    // nur der Klick auf „Tagesabschluss erstellen“ schließt ab – jedes andere Absenden (z. B. Enter) bleibt wirkungslos
    const viaButton = armed.current && step === 2;
    armed.current = false;
    if (!viaButton || pending) {
      e.preventDefault();
      return;
    }
    for (let i = 0; i < CLOSE_STEPS.length; i++) {
      const invalid = firstInvalid(i);
      if (!invalid) continue;
      e.preventDefault();
      flushSync(() => setStep(i));
      invalid.reportValidity();
      return;
    }
    send(e);
  };
  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <FormError message={state?.error} revealKey={state} />
      {/* das angezeigte Soll: weicht es beim Abschluss vom aktuellen ab, lehnt der Server ab */}
      <input type="hidden" name="shownDay" value={soll.day} />
      <input type="hidden" name="shownCents" value={expected} />
      <input type="hidden" name="shownEntries" value={soll.entries} />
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

        <div hidden={step !== 0} ref={(el) => void (panels.current[0] = el)}>
          <p className="mb-4 text-sm text-muted">Trag je Schein und Münze die Stückzahl ein – leere Felder zählen als 0.</p>
          {day && day < today ? (
            <p className="mb-4 text-sm font-medium">Abschluss für den {dateDe(day)}: Bitte den Bestand am Ende dieses Tages eintragen, ohne das Bargeld späterer Tage. Den Buchungstag kannst du unter „Prüfen“ ändern.</p>
          ) : null}
          {needsOpening ? (
            <div className="mb-4 max-w-sm">
              <Field label="Anfangsbestand (€)" hint="Nur beim ersten Abschluss: Wechselgeld, das zu Beginn in der Kasse lag. Danach wird der gezählte Bestand übernommen.">
                <Input name="opening" inputMode="decimal" placeholder="100,00" value={opening} onChange={(e) => {
                    e.target.setCustomValidity("");
                    setOpening(e.target.value);
                  }} />
              </Field>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {DENOMINATIONS.map((d) => {
              const n = pieces(counts[d]);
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

        <div hidden={step !== 1} ref={(el) => void (panels.current[1] = el)}>
          {!anyCounted ? <p className="mb-3 text-sm text-muted">Du hast nichts eingetragen – der gezählte Bestand ist damit 0,00 €.</p> : null}
          <dl aria-busy={sollStatus.loading} className="grid grid-cols-1 gap-3 text-[15px] sm:grid-cols-3">
            <div className="rounded-xl bg-surface-2 p-3"><dt className="text-sm text-muted">Soll laut PodoHero</dt><dd className="font-display text-2xl font-semibold tabular-nums">{fmt(expected)}</dd></div>
            <div className="rounded-xl bg-surface-2 p-3"><dt className="text-sm text-muted">Gezählt (Ist)</dt><dd className="font-display text-2xl font-semibold tabular-nums">{fmt(counted)}</dd></div>
            <div className={`rounded-xl p-3 ${diff === 0 ? "bg-primary-soft text-primary-soft-text" : "bg-accent-soft text-accent-soft-text"}`}>
              <dt className="text-sm">Differenz</dt>
              <dd className="font-display text-2xl font-semibold tabular-nums">{diff > 0 ? "+" : ""}{fmt(diff)}{diff === 0 ? <span className="ml-2 text-sm font-medium">stimmt</span> : null}</dd>
            </div>
          </dl>
          <p role="status" className="mt-2 min-h-5 text-sm text-muted">
            {sollStatus.loading ? "Soll wird aktualisiert …" : (sollStatus.error ?? `${soll.entries} ${soll.entries === 1 ? "Vorgang" : "Vorgänge"} (Zahlungen und Kassenbuch) in diesem Abschluss.`)}
          </p>
          <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Buchungstag" hint="Alle bis dahin nicht abgeschlossenen Zahlungen und Kassenbuch-Einträge gehören in diesen Abschluss.">
              <Input type="date" name="businessDate" value={day} max={today} min={minDate ?? undefined} required
                onChange={(e) => {
                  setDay(e.target.value);
                  // beim Tippen entstehen unvollständige Jahre (0002-…) – erst vollständige, erlaubte Tage abfragen
                  if (e.target.value >= "2000" && e.target.validity.valid) void loadSoll(e.target.value);
                }}
              />
            </Field>
            {day && openDays[0] && openDays[0] < day ? (
              <p role="status" className="rounded-xl bg-accent-soft px-3 py-2 text-sm text-accent-soft-text sm:order-last sm:col-span-2">
                Dieser Abschluss enthält auch Vorgänge vom {dateDe(openDays[0])}. Besser: zuerst den ältesten offenen Tag abschließen, dann hat jeder Tag seinen eigenen Z-Bon.
              </p>
            ) : null}
            {needsOpening ? null : (
              <Field label="Anfangsbestand" hint="gezählter Bestand des letzten Abschlusses">
                <Input value={fmt(openingValue)} readOnly aria-readonly />
              </Field>
            )}
            <Field label={`Begründung der Differenz (${diff !== 0 ? "Pflicht" : "nur bei einer Differenz nötig"})`} className="sm:col-span-2" hint="steht unveränderbar im Z-Bon">
              <Input name="differenceReason" maxLength={300} required={diff !== 0} placeholder="z. B. Wechselgeld falsch herausgegeben" />
            </Field>
          </div>
        </div>

        <div hidden={step !== 2} ref={(el) => void (panels.current[2] = el)}>
          <p className="mb-4 text-[15px]">
            Gezählt <strong className="tabular-nums">{fmt(counted)}</strong> · Soll <strong className="tabular-nums">{fmt(expected)}</strong> · Differenz{" "}
            <strong className="tabular-nums">{diff > 0 ? "+" : ""}{fmt(diff)}</strong>
          </p>
          <Field label="Notiz (optional)">
            <Textarea name="note" maxLength={500} />
          </Field>
          <div className="mt-4">
            <Checkbox name="confirm" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} label="Bestand gezählt. Mir ist klar: Der Abschluss ist endgültig, Zahlungen dieses Tages sind danach gesperrt." required />
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {step < 2 ? (
            <Button key="weiter" type="button" disabled={step === 1 && sollStatus.loading} onClick={() => go(step + 1)}>{step === 0 ? "Weiter: Prüfen" : "Weiter: Abschließen"}</Button>
          ) : (
            <Button
              key="abschluss"
              type="button"
              disabled={pending}
              onClick={() => {
                armed.current = true;
                formRef.current?.requestSubmit();
                armed.current = false;
              }}
            >
              {pending ? "Abschluss läuft …" : "Tagesabschluss erstellen (Z-Bon)"}
            </Button>
          )}
          {step > 0 ? <Button key="zurueck" type="button" variant="secondary" onClick={() => go(step - 1)}>Zurück</Button> : null}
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
      <FormError message={state?.error} revealKey={state} />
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
