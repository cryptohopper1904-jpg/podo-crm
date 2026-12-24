"use client";

import { UserPlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { NewPatientInline } from "@/app/(app)/kalender/neu/new-patient-inline";
import { fieldCls, fieldLabelCls, hintCls, SearchInput } from "@/components/ui";
import { splitNewName, type PickerPatient } from "@/lib/calendar-patient-search";
import { SUGGEST_MAX_CHARS } from "@/lib/patient-search";
import { birthLabel, fetchSuggestions, SUGGEST_DEBOUNCE_MS, suggestQuery, type SuggestResult } from "@/lib/patient-suggest-client";

const display = (p: PickerPatient) => `${p.lastName}${p.firstName ? `, ${p.firstName}` : ""}`;
const details = (p: PickerPatient) => [birthLabel(p.birthDate) ? `geb. ${birthLabel(p.birthDate)}` : null, `#${p.number}`].filter(Boolean).join(" · ");

/** Live-Suche für die Auswahl: entprellt, ältere Anfragen werden abgebrochen; das Ergebnis trägt seinen Suchtext. */
function useSuggestions() {
  const [state, setState] = useState<{ q: string; result: SuggestResult | null; failed: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inflight = useRef<AbortController | null>(null);
  const cancel = () => {
    clearTimeout(timer.current);
    inflight.current?.abort();
    inflight.current = null;
  };
  useEffect(() => cancel, []);
  const search = (raw: string) => {
    cancel();
    const q = suggestQuery(raw);
    if (!q) {
      setState(null);
      return;
    }
    const ctrl = new AbortController();
    inflight.current = ctrl;
    timer.current = setTimeout(async () => {
      try {
        const result = await fetchSuggestions(q, ctrl.signal);
        if (!ctrl.signal.aborted) setState({ q, result, failed: false });
      } catch {
        if (!ctrl.signal.aborted) setState({ q, result: null, failed: true });
      }
    }, SUGGEST_DEBOUNCE_MS);
  };
  return { state, search };
}

/**
 * Patient:in für ein Formular wählen – ein Feld für alle Stellen (Neuer Termin, Zuordnen, Pflegeheim, Posteingang,
 * Rechnung): tippen (Name, Geburtsdatum oder Nummer), Vorschlag antippen. Gesucht wird auf dem Server (gleiche Suche
 * wie in der Kopfzeile, ganze Praxis – keine vorab geladene Teilliste). Danach steht die Auswahl als Zeile mit
 * „ändern“ da; der Fokus liegt dort und die gewählte Person wird angesagt. Tastatur: Pfeil hoch/runter, Enter wählt
 * (nie einen Vorschlag zu einem älteren Suchtext). Escape schließt zuerst die Vorschläge, dann leert es das Feld –
 * erst danach erreicht es ein umgebendes Fenster (das sich dann schließt).
 * Ähnliche Namen („Meintest du“) stehen nur ohne direkten Treffer unter dem Feld und werden nie per Enter gewählt.
 * `canCreate` (patients.write): „Neue:n Patient:in … anlegen“ steht immer als letzte Zeile der Vorschläge (auch
 * wenn es Treffer gibt – Namensgleichheit ist häufig) bzw. ohne Treffer unter dem Feld; es öffnet ein kleines
 * Formular darunter, die neue Person ist danach ausgewählt (ohne Seitenwechsel).
 */
export function PatientSelect({
  initial = null,
  name,
  label = "Patient:in",
  error,
  hint,
  canCreate = false,
  blockDeceased = false,
  onChange,
}: {
  /** schon feststehende Person (vom Server geladen, z. B. aus der Akte) */
  initial?: PickerPatient | null;
  name: string;
  label?: string;
  error?: string | null;
  hint?: string;
  canCreate?: boolean;
  /** Verstorbene anzeigen, aber nicht wählbar (der Server prüft zusätzlich) */
  blockDeceased?: boolean;
  /** gewählte Person geändert (null = keine) – z. B. für die Verordnungsauswahl im Terminformular */
  onChange?: (p: PickerPatient | null) => void;
}) {
  const [creating, setCreating] = useState<{ firstName: string; lastName: string } | null>(null);
  const [picked, setPicked] = useState<PickerPatient | null>(initial);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const { state, search } = useSuggestions();
  const input = useRef<HTMLInputElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const id = useId();
  const listId = `${id}-liste`;

  const q = suggestQuery(query);
  const text = query.trim();
  /** Ergebnis gehört zum aktuellen Suchtext (sonst läuft die Suche noch – ältere Vorschläge nicht mehr anbieten) */
  const ready = !!state && state.q === q;
  const result = ready ? state.result : null;
  const failed = ready && state.failed;
  const loading = !!q && !ready;
  const hits: PickerPatient[] = result?.hits ?? [];
  const similar: PickerPatient[] = (!hits.length && result?.didYouMean?.patients) || [];
  const show = open && hits.length > 0;
  const newName = splitNewName(query);
  /** letzte Zeile „Neue:n Patient:in anlegen“ in der Vorschlagsliste (nur wenn es Treffer gibt) */
  const createRow = canCreate && !!newName.lastName && hits.length > 0;
  const rowCount = hits.length + (createRow ? 1 : 0);
  const createId = `${listId}-neu`;
  const blocked = (p: PickerPatient) => blockDeceased && !!p.deceased;

  const type = (v: string) => {
    setQuery(v);
    setActive(0);
    search(v);
  };
  const startCreate = () => {
    setCreating(splitNewName(query));
    setOpen(false);
  };
  const select = (p: PickerPatient | null) => {
    setPicked(p);
    onChange?.(p);
  };
  const choose = (p: PickerPatient) => {
    if (blocked(p)) return;
    select(p);
    type("");
    setOpen(false);
    // das Suchfeld verschwindet: Fokus auf „ändern“ statt auf die Seite (sonst erreicht Escape das Fenster nicht mehr)
    requestAnimationFrame(() => change.current?.focus());
  };
  const personRow = (p: PickerPatient) => (
    <>
      <span className="min-w-0">
        <span className="font-semibold wrap-break-word">{display(p)}</span>
        {p.deceased ? <span className="ml-2 rounded-md bg-surface-2 px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-muted">verstorben{blocked(p) ? ", nicht wählbar" : ""}</span> : null}
      </span>
      <span className="shrink-0 text-sm text-muted tabular-nums">{details(p)}</span>
    </>
  );

  const status = picked
    ? `Ausgewählt: ${display(picked)}, ${details(picked)}`
    : !text
      ? ""
      : failed
        ? "Suche gerade nicht möglich."
        : loading || !ready
          ? ""
          : hits.length
            ? open
              ? `${hits.length} Vorschl${hits.length === 1 ? "ag" : "äge"}${result?.more ? ", weitere vorhanden – bitte genauer suchen" : ""}${createRow ? ", danach „Neu anlegen“" : ""}`
              : ""
            : `Keine Patient:in gefunden.${similar.length ? ` ${similar.length} ähnliche Namen darunter.` : ""}${canCreate ? " Neu anlegen möglich." : ""}`;

  return (
    <div className={fieldCls}>
      {picked ? (
        <span id={`${id}-label`} className={fieldLabelCls}>
          {label}
        </span>
      ) : (
        <label htmlFor={`${id}-suche`} className={fieldLabelCls}>
          {label}
        </label>
      )}
      <div className="flex min-w-0 flex-col gap-1.5">
        <input type="hidden" name={name} value={picked?.id ?? ""} />
        {picked ? (
          <div role="group" aria-labelledby={`${id}-label`} className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface-2 py-1 pr-1 pl-3.5">
            <span id={`${id}-auswahl`} className="min-w-0 flex-1 truncate text-[15px] font-semibold">
              {display(picked)} <span className="font-normal text-muted">{details(picked)}{picked.deceased ? " · verstorben" : ""}</span>
            </span>
            <button
              ref={change}
              type="button"
              aria-describedby={`${id}-auswahl`}
              onClick={() => {
                select(null);
                setOpen(true);
                requestAnimationFrame(() => input.current?.focus());
              }}
              className="inline-flex h-11 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-surface"
            >
              <X size={16} aria-hidden /> ändern<span className="sr-only"> ({label})</span>
            </button>
          </div>
        ) : (
          <div className="relative">
            <SearchInput
              ref={input}
              id={`${id}-suche`}
              role="combobox"
              aria-expanded={show}
              aria-controls={show ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={show ? (hits[active] ? `${listId}-${hits[active].id}` : createRow && active === hits.length ? createId : undefined) : undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={[error ? `${id}-fehler` : null, hint ? `${id}-hinweis` : null].filter(Boolean).join(" ") || undefined}
              placeholder="Name, Geburtsdatum oder Nummer"
              maxLength={SUGGEST_MAX_CHARS}
              spellCheck={false}
              value={query}
              onChange={(e) => {
                type(e.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setTimeout(() => setOpen(false), 150)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  // innen zuerst: Vorschläge schließen, dann Suchtext leeren – erst danach schließt Escape das Fenster
                  if (show) setOpen(false);
                  else if (query) type("");
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Enter" && text) {
                  // Enter schickt nie das Formular ab, solange gesucht wird; ohne Treffer öffnet es „Neu anlegen“
                  e.preventDefault();
                  if (show) {
                    if (hits[active]) choose(hits[active]);
                    else if (createRow) startCreate();
                  } else if (failed) search(query);
                  else if (hits.length) setOpen(true);
                  else if (ready && canCreate && newName.lastName) startCreate();
                  return;
                }
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                if (!hits.length) return;
                e.preventDefault();
                if (!open) setOpen(true);
                else setActive((a) => (e.key === "ArrowDown" ? (a + 1) % rowCount : (a - 1 + rowCount) % rowCount));
              }}
            />
            {show ? (
              <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-lg">
                <ul id={listId} role="listbox" aria-label="Vorschläge">
                  {hits.map((p, i) => (
                    <li
                      key={p.id}
                      id={`${listId}-${p.id}`}
                      ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                      role="option"
                      aria-selected={i === active}
                      aria-disabled={blocked(p) || undefined}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => choose(p)}
                      className={`flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-1 text-[15px] ${blocked(p) ? "cursor-not-allowed text-muted" : "cursor-pointer"} ${i === active ? "bg-primary-soft text-primary-soft-text" : "hover:bg-surface-2"}`}
                    >
                      {personRow(p)}
                    </li>
                  ))}
                  {createRow ? (
                    <li
                      id={createId}
                      ref={active === hits.length ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                      role="option"
                      aria-selected={active === hits.length}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={startCreate}
                      className={`mt-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border-t border-border px-3 text-[15px] font-semibold text-primary ${active === hits.length ? "bg-primary-soft" : "hover:bg-primary-soft"}`}
                    >
                      <UserPlus size={18} aria-hidden className="shrink-0" />
                      <span className="min-w-0 truncate">Neue:n Patient:in „{text}“ anlegen</span>
                    </li>
                  ) : null}
                </ul>
                {result?.more ? <p aria-hidden className="border-t border-border px-3 py-2 text-sm text-muted">Weitere Treffer – bitte genauer suchen, z. B. mit Vorname oder Geburtsdatum.</p> : null}
              </div>
            ) : failed && !creating ? (
              <p className="mt-1 px-1 text-sm text-danger">Suche gerade nicht möglich – mit Enter erneut versuchen.</p>
            ) : ready && !hits.length && !creating ? (
              // ohne Treffer: fester Hinweis unter dem Feld (bleibt auch ohne Fokus stehen)
              <div
                className="mt-1 flex flex-col gap-1 rounded-xl border border-border bg-surface p-1"
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  e.stopPropagation();
                  type("");
                  input.current?.focus();
                }}
              >
                <p aria-hidden className="px-3 py-2 text-sm text-muted">
                  Keine Patient:in gefunden.
                </p>
                {similar.length ? (
                  <ul aria-label="Meintest du …?" className="flex flex-col border-t border-border pt-1">
                    <li aria-hidden className="px-3 py-1 text-sm font-semibold">Meintest du …?</li>
                    {similar.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={blocked(p)}
                          onClick={() => choose(p)}
                          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-1 text-left text-[15px] hover:bg-surface-2 disabled:cursor-not-allowed disabled:text-muted"
                        >
                          {personRow(p)}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canCreate && newName.lastName ? (
                  <button
                    type="button"
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={startCreate}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-[15px] font-semibold text-primary hover:bg-primary-soft"
                  >
                    <UserPlus size={18} aria-hidden className="shrink-0" />
                    <span className="min-w-0">
                      Neue:n Patient:in „{text}“ anlegen
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        {creating && !picked ? (
          <NewPatientInline
            initial={creating}
            onCreated={(p) => {
              setCreating(null);
              choose(p);
            }}
            onCancel={() => {
              setCreating(null);
              requestAnimationFrame(() => input.current?.focus());
            }}
          />
        ) : null}
        <span role="status" className="sr-only">
          {status}
        </span>
        {error ? <span id={`${id}-fehler`} className="text-[13px] leading-5 font-medium text-danger">{error}</span> : null}
        {hint ? (
          <span id={`${id}-hinweis`} className={hintCls}>
            {hint}
          </span>
        ) : null}
      </div>
    </div>
  );
}
