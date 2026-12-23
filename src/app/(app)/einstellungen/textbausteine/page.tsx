import { ActionForm } from "@/components/action-form";
import { Badge, Card, CardTitle, Empty, Field, Input, PageHeader, Select, Textarea } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { SNIPPET_BODY_MAX, SNIPPET_FIELD_LABEL, SNIPPET_FIELDS, SNIPPET_LIMIT, SNIPPET_TITLE_MAX, type DocSnippet } from "@/lib/doc-snippets";
import { canEditSnippets, listDocSnippets } from "@/server/doc-snippets";
import { deleteSnippetAction, saveSnippetAction } from "./actions";

export const metadata = { title: "Textbausteine" };

function SnippetFields({ s }: { s?: DocSnippet }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label="Titel" hint="So findest du den Baustein in der Auswahl.">
        <Input name="title" required maxLength={SNIPPET_TITLE_MAX} defaultValue={s?.title} />
      </Field>
      <Field label="Passt zu Feld (optional)" hint="Der Baustein steht dann bei diesem Feld zuerst. Einfügen kannst du ihn überall.">
        <Select name="field" defaultValue={s?.field ?? ""}>
          <option value="">Alle Felder</option>
          {SNIPPET_FIELDS.map((f) => (
            <option key={f} value={f}>{SNIPPET_FIELD_LABEL[f]}</option>
          ))}
        </Select>
      </Field>
      <Field label="Text" className="sm:col-span-2" hint={`Höchstens ${SNIPPET_BODY_MAX} Zeichen. Keine Namen oder Angaben zu einzelnen Patient:innen – der Text gilt für alle.`}>
        <Textarea name="body" required rows={4} maxLength={SNIPPET_BODY_MAX} defaultValue={s?.body} />
      </Field>
    </div>
  );
}

/**
 * Eigene Textbausteine für die Behandlungsdokumentation. PodoHero liefert bewusst keine medizinischen Texte mit:
 * Die Praxis legt ihre eigenen Formulierungen an und fügt sie im Doku-Formular in das angeklickte Feld ein.
 * Ansehen: Doku-Schreibrecht (medical.write). Anlegen, Ändern, Löschen: nur Inhaber:in und Podolog:in (canEditSnippets) –
 * Azubis sehen die Liste ohne Formulare.
 */
export default async function SnippetsPage() {
  const auth = await requireAuth("medical.write");
  const snippets = await listDocSnippets(auth);
  const canEdit = canEditSnippets(auth) && !auth.readOnly;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Textbausteine" subtitle="Eigene Formulierungen für die Behandlungsdokumentation" />

      {!canEdit ? (
        <p className="rounded-xl bg-surface-2 p-3 text-sm text-muted">Textbausteine legt die Praxisleitung an. Du kannst sie ansehen und in der Behandlungsdokumentation einfügen.</p>
      ) : (
      <Card>
        <CardTitle>Neuer Textbaustein</CardTitle>
        {snippets.length >= SNIPPET_LIMIT ? (
          <p className="text-sm text-muted">Es sind höchstens {SNIPPET_LIMIT} Textbausteine möglich. Lösche zuerst einen, den du nicht mehr brauchst.</p>
        ) : (
          <ActionForm action={saveSnippetAction} submit="Anlegen" key={snippets.length}>
            <SnippetFields />
          </ActionForm>
        )}
      </Card>
      )}

      {snippets.length === 0 ? (
        <Empty title="Noch keine Textbausteine">
          {canEdit
            ? "PodoHero bringt keine fertigen medizinischen Texte mit – die Formulierungen bestimmst du. Lege oben deinen ersten Baustein an (Titel und Text). In der Behandlungsdokumentation tippst du dann in ein Feld, wählst unter „Textbaustein einfügen“ den Baustein aus, und der Text steht an der Schreibmarke."
            : "PodoHero bringt keine fertigen medizinischen Texte mit. Sobald die Praxisleitung Bausteine angelegt hat, findest du sie hier und in der Behandlungsdokumentation."}
        </Empty>
      ) : (
        <ul aria-label="Textbausteine" className="flex flex-col gap-3">
          {snippets.map((s) => (
            <li key={s.id}>
              <Card className="flex flex-col gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="w-full min-w-0 font-display text-lg font-semibold wrap-break-word sm:w-auto sm:flex-1">{s.title}</h2>
                  <Badge tone={s.field ? "primary" : "neutral"}>{s.field ? SNIPPET_FIELD_LABEL[s.field] : "Alle Felder"}</Badge>
                </div>
                <p className="line-clamp-3 text-sm whitespace-pre-wrap text-muted wrap-break-word">{s.body}</p>
                {canEdit ? (
                <details className="group">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center text-sm font-semibold text-primary [&::-webkit-details-marker]:hidden">Ändern oder löschen</summary>
                  <div className="mt-2 flex flex-col gap-6">
                    <ActionForm action={saveSnippetAction} submit="Speichern">
                      <input type="hidden" name="id" value={s.id} />
                      <SnippetFields s={s} />
                    </ActionForm>
                    <ActionForm action={deleteSnippetAction} submit="Textbaustein löschen">
                      <input type="hidden" name="id" value={s.id} />
                      <p className="text-sm text-muted">„{s.title}“ wird gelöscht. Bereits gespeicherte Behandlungseinträge bleiben unverändert.</p>
                    </ActionForm>
                  </div>
                </details>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
