"use client";

import { keepValues } from "@/lib/forms";
import { useActionState, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { AnamnesisFields } from "@/components/anamnesis-fields";
import { revealMessage } from "@/components/form-error";
import { Button, Card, Checkbox, FormActions, FormError } from "@/components/ui";
import { RECALL_CONSENT_TEXT } from "@/lib/consents";
import { submitOnlineAnamnesisAction, type OnlineAnamnesisState } from "./actions";

const PRIVACY_MISSING = "Bitte bestätigen Sie, dass Sie die Datenschutzhinweise erhalten und gelesen haben.";

/** Ausgang für das Praxisteam im Übergabe-Modus: dezent, aber als 44-px-Knopf treffbar (Schloss = Gerät entsperren). */
export function PracticeExitLink({ label = "Praxis: Übergabe beenden" }: { label?: string }) {
  return (
    <a
      href="/entsperren"
      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-muted hover:bg-surface-2 hover:text-text"
    >
      <Lock size={16} aria-hidden /> {label}
    </a>
  );
}

/** Bestätigung nach dem Absenden: ersetzt den Bogen und bekommt den Fokus (sonst fiele er auf <body>, nichts wird vorgelesen) */
function DoneCard({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) revealMessage(ref.current);
  }, []);
  return (
    <div ref={ref} tabIndex={-1} role="region" aria-labelledby="anamnese-danke" className="mt-6 rounded-[var(--radius-card)]">
      <Card className={className}>
        <h2 id="anamnese-danke" className="font-display text-2xl font-semibold">Vielen Dank!</h2>
        {children}
      </Card>
    </div>
  );
}

export function OnlineAnamnesisForm({ token, onSite = false, whatsapp = false, privacyHref }: { token: string; /** Übergabe-Modus am Praxis-Gerät */ onSite?: boolean; /** Praxis nutzt WhatsApp */ whatsapp?: boolean; /** Datenschutzhinweise der Praxis */ privacyHref: string | null }) {
  const [state, action, pending] = useActionState<OnlineAnamnesisState, FormData>(submitOnlineAnamnesisAction, undefined);
  // Pflicht-Einwilligung: Meldung direkt am Feld (statt der flüchtigen Browser-Blase in Systemsprache), Fokus dorthin
  const privacyRef = useRef<HTMLInputElement>(null);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const submit = keepValues(action);
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    if (!privacyRef.current?.checked) {
      e.preventDefault();
      setPrivacyError(PRIVACY_MISSING);
      privacyRef.current?.scrollIntoView({ block: "center" });
      privacyRef.current?.focus({ preventScroll: true });
      return;
    }
    setPrivacyError(null);
    submit(e);
  }
  if (state?.done && onSite) {
    return (
      <DoneCard className="text-center">
        <p className="mt-2 text-lg">Ihre Angaben sind gespeichert. Bitte geben Sie das Gerät jetzt an die Praxis zurück.</p>
        <p className="mt-6">
          <PracticeExitLink label="Praxis: Gerät entsperren" />
        </p>
      </DoneCard>
    );
  }
  if (state?.done) {
    return (
      <DoneCard>
        <p className="mt-2">Ihr Fragebogen ist bei uns angekommen. Wir besprechen Ihre Angaben beim nächsten Termin mit Ihnen.</p>
        <p className="mt-2 text-sm text-muted">Sie können dieses Fenster jetzt schließen. Der Link ist nicht mehr gültig.</p>
      </DoneCard>
    );
  }
  return (
    <form onSubmit={onSubmit} className="mt-6 flex flex-col gap-5">
      <input type="hidden" name="token" value={token} />
      {/* Honeypot gegen Bots */}
      <div aria-hidden className="hidden">
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>
      <FormError message={state?.error} revealKey={state} />
      <AnamnesisFields mode="online" error={!pending && state?.error ? { field: state.field, message: state.error } : null} />
      <Card>
        <h2 className="mb-2 font-display text-lg font-semibold">Einwilligungen</h2>
        <Checkbox
          ref={privacyRef}
          name="privacy"
          aria-required="true"
          aria-invalid={privacyError ? true : undefined}
          aria-describedby={privacyError ? "privacy-fehler" : undefined}
          onChange={(e) => e.target.checked && setPrivacyError(null)}
          label="Ich habe die Datenschutzhinweise der Praxis erhalten und gelesen. (Pflicht)"
        />
        {privacyError ? (
          <p id="privacy-fehler" className="mb-2 ml-8 text-[13px] leading-5 font-medium text-danger">{privacyError}</p>
        ) : null}
        {privacyHref ? (
          <p className="mb-2 ml-8">
            <a href={privacyHref} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-2">
              Datenschutzhinweise lesen (öffnet in neuem Tab)
            </a>
          </p>
        ) : null}
        <p className="mb-2 mt-1 text-[13px] leading-5 text-muted">Die Behandlung und ihre Dokumentation benötigen keine Einwilligung (Art. 9 Abs. 2 lit. h DSGVO). Die folgenden Punkte sind freiwillig und jederzeit in der Praxis widerrufbar. Bereits erteilte Einwilligungen bleiben bestehen.</p>
        <Checkbox name="consent_photo_documentation" label="Fotos meiner Füße zur Behandlungsdokumentation (nur intern)" />
        <Checkbox name="consent_email_reminders" label="Terminerinnerungen per E-Mail" />
        <Checkbox name="consent_sms_reminders" label="Terminerinnerungen per SMS" />
        {whatsapp ? <Checkbox name="consent_whatsapp" label="Terminabsprachen per WhatsApp (nur Organisatorisches, keine Gesundheitsinformationen; WhatsApp ist ein Dienst von Meta, Daten können auch außerhalb der EU verarbeitet werden)" /> : null}
        <Checkbox name="consent_recall_notices" label={RECALL_CONSENT_TEXT} />
      </Card>
      {/* Meldung oben (wird angesprungen und vorgelesen); hier nur die Kurzfassung neben dem Knopf */}
      <FormActions sticky={false} error={pending ? null : state?.error}>
        <Button type="submit" disabled={pending} className="h-14 w-full text-base sm:w-auto">{pending ? "Wird gesendet …" : "Fragebogen absenden"}</Button>
      </FormActions>
    </form>
  );
}
