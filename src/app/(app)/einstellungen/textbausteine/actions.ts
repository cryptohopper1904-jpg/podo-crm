"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/session";
import { canEditSnippets, deleteDocSnippet, saveDocSnippet } from "@/server/doc-snippets";

type State = { error?: string; ok?: string } | undefined;
const PATH = "/einstellungen/textbausteine";

const DENIED = "Textbausteine legt die Praxisleitung an. Dafür fehlt dir die Berechtigung.";

/** Textbaustein anlegen oder ändern (nur Inhaber:in und Podolog:in – canEditSnippets; im Nur-Lesen-Modus gesperrt – requireAuth) */
export async function saveSnippetAction(_: State, form: FormData): Promise<State> {
  const auth = await requireAuth("medical.write");
  if (!canEditSnippets(auth)) return { error: DENIED };
  const rawId = form.get("id");
  const id = rawId ? z.uuid().safeParse(rawId) : null;
  if (id && !id.success) return { error: "Textbaustein nicht gefunden." };
  const res = await saveDocSnippet(auth, { id: id?.data, title: form.get("title"), body: form.get("body"), field: form.get("field") });
  if ("error" in res) return { error: res.error };
  revalidatePath(PATH);
  return { ok: id ? "Gespeichert." : "Textbaustein angelegt." };
}

export async function deleteSnippetAction(_: State, form: FormData): Promise<State> {
  const auth = await requireAuth("medical.write");
  if (!canEditSnippets(auth)) return { error: DENIED };
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success || !(await deleteDocSnippet(auth, id.data))) return { error: "Textbaustein nicht gefunden." };
  revalidatePath(PATH);
  return { ok: "Gelöscht." };
}
