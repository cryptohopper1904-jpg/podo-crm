"use client";

import { useActionState, useEffect, useRef } from "react";
import { Button, Checkbox, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { BEHANDLER, BEHANDLER_LABEL, KASSE, KASSE_LABEL, MAX, SOFTWARE, SOFTWARE_LABEL, WERBUNG_HINWEIS, WERBUNG_WORTLAUT, WUENSCHE, WUNSCH_LABEL } from "@/lib/kontakt/anfrage";
import { kontaktAction } from "./actions";
import { KONTAKT_OK_TITLE, KONTAKT_SUBMIT } from "./texte";

/**
 * Formular der Seite /kontakt. Fehler stehen am Feld (aria-invalid + aria-describedby über <Field>), die Sammelmeldung
 * oben wird nach dem Absenden angesprungen. Funktioniert auch ohne JavaScript (action + zurückgegebene Werte).
 * `token`: signierter Zeitstempel der Seite (Mindest-Ausfüllzeit, siehe src/lib/kontakt/form-token.ts).
 */
export function KontaktForm({ token }: { token: string }) {
  const [state, run, pending] = useActionState(kontaktAction, undefined);
  const box = useRef<HTMLDivElement>(null);
  const v = state?.values;
  const err = state?.errors ?? {};

  useEffect(() => {
    if (state?.ok) box.current?.focus();
  }, [state]);

  if (state?.ok) {
    return (
      <div ref={box} tabIndex={-1} role="status" className="rounded-[var(--radius-card)] border border-primary bg-primary-soft p-6 text-primary-soft-text outline-none">
        <h2 className="font-display text-xl font-semibold">{KONTAKT_OK_TITLE}</h2>
        <p className="mt-2">{state.ok}</p>
      </div>
    );
  }

  const wunsch = v?.wunsch || "testzugang";
  return (
    <form action={run} onSubmit={keepValues(run)} noValidate className="flex flex-col gap-6" aria-busy={pending || undefined}>
      <FormError message={state?.error} revealKey={state} />
      <input type="hidden" name="t" value={state?.token ?? token} />
      {/* Falle für Automaten: für Menschen unsichtbar und nicht erreichbar */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="kontakt-website">Bitte dieses Feld leer lassen</label>
        <input id="kontakt-website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
        <Field label="Name der Praxis *" error={err.praxis}>
          <Input name="praxis" required maxLength={MAX.praxis} autoComplete="organization" defaultValue={v?.praxis ?? ""} />
        </Field>
        <Field label="Ihr Name *" error={err.name}>
          <Input name="name" required maxLength={MAX.name} autoComplete="name" defaultValue={v?.name ?? ""} />
        </Field>
        <Field label="E-Mail *" error={err.email}>
          <Input name="email" type="email" required maxLength={MAX.email} autoComplete="email" inputMode="email" defaultValue={v?.email ?? ""} />
        </Field>
        <Field label="Telefon (freiwillig)" hint="Nur für den Rückruf oder Rückfragen zu dieser Anfrage." error={err.telefon}>
          <Input name="telefon" type="tel" maxLength={MAX.telefon} autoComplete="tel" defaultValue={v?.telefon ?? ""} />
        </Field>
      </div>

      <fieldset
        role="radiogroup"
        aria-required
        aria-invalid={err.wunsch ? true : undefined}
        aria-describedby={err.wunsch ? "kontakt-wunsch-fehler" : undefined}
        className="flex flex-col gap-1"
      >
        <legend className="text-sm font-medium">Was können wir für Sie tun? *</legend>
        <div className="mt-1 flex flex-col gap-x-6 sm:flex-row sm:flex-wrap">
          {WUENSCHE.map((w) => (
            <label key={w} className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
              <input type="radio" name="wunsch" value={w} defaultChecked={wunsch === w} className="size-5 shrink-0 cursor-pointer accent-[var(--primary)]" />
              {WUNSCH_LABEL[w]}
            </label>
          ))}
        </div>
        {err.wunsch ? <p id="kontakt-wunsch-fehler" className="text-[13px] leading-5 font-medium text-danger">{err.wunsch}</p> : null}
      </fieldset>

      <div className="grid gap-x-4 gap-y-4 sm:grid-cols-3">
        <Field label="Behandler:innen in der Praxis" error={err.behandler}>
          <Select name="behandler" defaultValue={v?.behandler ?? ""}>
            <option value="">keine Angabe</option>
            {BEHANDLER.map((b) => <option key={b} value={b}>{BEHANDLER_LABEL[b]}</option>)}
          </Select>
        </Field>
        <Field label="Bisherige Software" error={err.software}>
          <Select name="software" defaultValue={v?.software ?? ""}>
            <option value="">keine Angabe</option>
            {SOFTWARE.map((s) => <option key={s} value={s}>{SOFTWARE_LABEL[s]}</option>)}
          </Select>
        </Field>
        <Field label="Kassenzulassung" error={err.kasse}>
          <Select name="kasse" defaultValue={v?.kasse ?? ""}>
            <option value="">keine Angabe</option>
            {KASSE.map((k) => <option key={k} value={k}>{KASSE_LABEL[k]}</option>)}
          </Select>
        </Field>
      </div>

      <Field label="Nachricht (freiwillig)" hint="Bitte keine Patientendaten eintragen." error={err.nachricht}>
        <Textarea name="nachricht" rows={5} maxLength={MAX.nachricht} defaultValue={v?.nachricht ?? ""} />
      </Field>

      <div>
        <Checkbox name="werbung" defaultChecked={v?.werbung === "on"} label={WERBUNG_WORTLAUT} aria-describedby="kontakt-werbung-hinweis" />
        <p id="kontakt-werbung-hinweis" className="pl-8 text-[13px] leading-5 text-muted">{WERBUNG_HINWEIS}</p>
      </div>

      <div>
        <Button type="submit" variant="accent" disabled={pending}>{pending ? "Wird gesendet …" : KONTAKT_SUBMIT}</Button>
      </div>
    </form>
  );
}
