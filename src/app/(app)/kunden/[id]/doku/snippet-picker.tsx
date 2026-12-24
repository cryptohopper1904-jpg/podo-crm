"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { Select } from "@/components/ui";
import { SNIPPET_FIELD_LABEL, type DocSnippet, type SnippetField } from "@/lib/doc-snippets";

const linkCls = "inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline";

/**
 * „Textbaustein einfügen“ im Doku-Formular: Auswahl der eigenen Bausteine der Praxis; eingefügt wird in das zuletzt
 * angeklickte Freitextfeld (`target`) an der Schreibmarke. PodoHero liefert keine medizinischen Texte mit – der leere
 * Zustand erklärt, wie man welche anlegt. Die Verwaltung öffnet in einem neuen Tab (das Formular bleibt erhalten),
 * „Liste aktualisieren“ lädt die Bausteine nach, ohne Eingaben zu verlieren (router.refresh).
 * Ohne Bearbeitungsrecht (Azubis, `canEdit` false) steht statt des Verwaltungslinks „Textbausteine legt die Praxisleitung an.“
 */
export function SnippetPicker({ snippets, target, canEdit, reload, onInsert }: { snippets: DocSnippet[]; target: SnippetField; canEdit: boolean; /** Nachgeladenes ist keine Eingabe (useUnsavedGuard) */ reload: { begin: () => void; end: () => void }; onInsert: (s: DocSnippet) => string | null }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  useEffect(() => {
    if (!refreshing) reload.end();
  }, [refreshing, reload]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const matching = snippets.filter((s) => s.field === target);
  const others = snippets.filter((s) => s.field !== target);
  const manage = !canEdit ? (
    <p className="flex min-h-11 items-center text-sm text-muted">Textbausteine legt die Praxisleitung an.</p>
  ) : (
    <a href="/einstellungen/textbausteine" target="_blank" rel="noopener" className={linkCls}>
      Textbausteine verwalten<span className="sr-only"> (öffnet in neuem Tab)</span>
    </a>
  );
  const refresh = (
    <button
      type="button"
      className={linkCls}
      disabled={refreshing}
      onClick={() => {
        reload.begin();
        startRefresh(() => router.refresh());
      }}
    >
      <RefreshCw size={16} aria-hidden className={refreshing ? "animate-spin" : undefined} /> Liste aktualisieren
    </button>
  );
  if (snippets.length === 0) {
    return (
      <div className="mb-4 rounded-xl bg-surface-2 p-3 text-sm">
        <p className="font-semibold">Textbausteine</p>
        <p className="mt-1 text-muted">
          {canEdit
            ? "Du hast noch keine eigenen Textbausteine. PodoHero bringt keine fertigen medizinischen Texte mit – lege deine Formulierungen unter Einstellungen → Textbausteine an. Danach fügst du sie hier mit einem Tipp in das angeklickte Feld ein."
            : "Deine Praxis hat noch keine Textbausteine. Sobald welche angelegt sind, fügst du sie hier mit einem Tipp in das angeklickte Feld ein."}
        </p>
        <div className="mt-1 flex flex-wrap gap-x-5">
          {manage}
          {refresh}
        </div>
      </div>
    );
  }
  const option = (s: DocSnippet) => <option key={s.id} value={s.id}>{s.title}</option>;
  return (
    <div className="mb-4 rounded-xl bg-surface-2 p-3">
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Textbaustein einfügen</span>
        <Select
          value=""
          onChange={(e) => {
            const s = snippets.find((x) => x.id === e.target.value);
            if (!s) return;
            const error = onInsert(s);
            setStatus(error ? { ok: false, text: error } : { ok: true, text: `„${s.title}“ in „${SNIPPET_FIELD_LABEL[target]}“ eingefügt.` });
          }}
        >
          <option value="">Baustein wählen …</option>
          {matching.length ? <optgroup label={`Passend zu „${SNIPPET_FIELD_LABEL[target]}“`}>{matching.map(option)}</optgroup> : null}
          {others.length ? matching.length ? <optgroup label="Weitere">{others.map(option)}</optgroup> : others.map(option) : null}
        </Select>
      </label>
      <p className="mt-1.5 text-[13px] leading-5 text-muted">
        Wird eingefügt in: <strong className="font-semibold text-text">{SNIPPET_FIELD_LABEL[target]}</strong> – tippe vorher in das gewünschte Feld.
      </p>
      <p role="status" aria-live="polite" className={status ? `text-[13px] leading-5 font-medium ${status.ok ? "text-primary" : "text-danger"}` : "sr-only"}>{status?.text}</p>
      <div className="flex flex-wrap gap-x-5">
        {manage}
        {refresh}
      </div>
    </div>
  );
}
