"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth/session";
import { parseMoney } from "@/lib/format";
import { DENOMINATIONS } from "@/lib/kasse/labels";
import { addCashMovement, closeDay, closingInput, type ExpectedCash, expectedCash, EXTERNAL_REGISTER_SUPPORT_DENIED, externalRegisterReason, KasseDifferenceError, KasseError, movementInput, retryClosingRegistration, setExternalRegister } from "@/server/kasse";

/** `expected`: aktuelles Soll, wenn der Abschluss abgelehnt wurde (Soll veraltet oder Differenz ohne Begründung) */
export type KasseState = { error?: string; ok?: string; expected?: ExpectedCash } | undefined;

function errorMessage(e: unknown): string {
  if (e instanceof KasseError) return e.message;
  console.error(e);
  return "Speichern fehlgeschlagen. Bitte erneut versuchen.";
}

export async function addMovementAction(_: KasseState, form: FormData): Promise<KasseState> {
  const auth = await requireAuth("cash.write");
  const amount = parseMoney(String(form.get("amount") ?? ""));
  const parsed = movementInput.safeParse({ kind: form.get("kind"), amountCents: amount ?? 0, reason: form.get("reason") ?? "", requestId: form.get("requestId") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  try {
    await addCashMovement(auth, parsed.data);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath("/kasse");
  return { ok: "Im Kassenbuch erfasst." };
}

export async function closeDayAction(_: KasseState, form: FormData): Promise<KasseState> {
  const auth = await requireAuth("cash.write");
  if (form.get("confirm") !== "on") return { error: "Bitte bestätigen, dass der Bestand gezählt wurde und der Abschluss endgültig ist." };
  const denominations: Record<string, unknown> = {};
  for (const d of DENOMINATIONS) {
    const v = String(form.get(`d_${d}`) ?? "").trim();
    if (v) denominations[String(d)] = v;
  }
  const openingRaw = String(form.get("opening") ?? "").trim();
  const opening = openingRaw ? parseMoney(openingRaw) : undefined;
  if (opening === null) return { error: "Anfangsbestand ungültig." };
  // angezeigtes Soll ist Pflicht (fehlt nur bei einer Seite von vor dem Update)
  const shownDay = form.get("shownDay");
  const shownCents = form.get("shownCents");
  const shownEntries = form.get("shownEntries");
  if (!shownDay || !shownCents || !shownEntries) return { error: "Die Seite ist veraltet – bitte neu laden und den Abschluss erneut prüfen." };
  const parsed = closingInput.safeParse({
    businessDate: form.get("businessDate"),
    denominations,
    openingCents: opening,
    differenceReason: form.get("differenceReason"),
    note: form.get("note"),
    shown: { day: shownDay, cents: Number(shownCents), entries: Number(shownEntries) },
    requestId: form.get("requestId"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Eingaben prüfen." };
  let id: string;
  try {
    id = (await closeDay(auth, parsed.data)).id;
  } catch (e) {
    if (e instanceof KasseDifferenceError) return { error: e.message, expected: e.expected };
    return { error: errorMessage(e) };
  }
  revalidatePath("/kasse");
  redirect(`/kasse/abschluss/${id}`);
}

/** Soll-Bestand zum gewählten Buchungstag (nur Lesen, für Schritt 2 des Tagesabschlusses) */
export async function expectedCashAction(businessDate: string): Promise<{ expected: ExpectedCash } | { error: string }> {
  const auth = await requireAuth("cash.write");
  try {
    return { expected: await expectedCash(auth, String(businessDate)) };
  } catch (e) {
    if (e instanceof KasseError) return { error: e.message };
    console.error(e);
    return { error: "Das Soll konnte nicht geladen werden." };
  }
}

/** TSE-Meldung eines Abschlusses wiederholen (Zustand „ausstehend“). */
export async function retryRegistrationAction(form: FormData) {
  const auth = await requireAuth("cash.write");
  const id = String(form.get("id") ?? "");
  let ok = true;
  try {
    await retryClosingRegistration(auth, id);
  } catch (e) {
    if (!(e instanceof KasseError)) console.error(e);
    ok = false;
  }
  revalidatePath(`/kasse/abschluss/${id}`);
  redirect(`/kasse/abschluss/${encodeURIComponent(id)}${ok ? "" : "?tse=fehler"}`);
}

/**
 * „Eigene Praxiskasse verwenden“ ein-/ausschalten (settings.manage). Pflichtfeld Kassensystem/Grund und Bestätigung;
 * Fehler (z. B. offene PodoHero-Kassenvorgänge → „Bitte zuerst den Tagesabschluss machen.“) werden angezeigt.
 */
export async function setExternalRegisterAction(_: KasseState, form: FormData): Promise<KasseState> {
  const auth = await requireAuth("settings.manage");
  if (auth.support) return { error: EXTERNAL_REGISTER_SUPPORT_DENIED };
  const on = form.get("on") === "1";
  if (form.get("confirm") !== "on") return { error: "Bitte das Umschalten bestätigen." };
  const reason = externalRegisterReason.safeParse(form.get("reason") ?? "");
  if (!reason.success) return { error: reason.error.issues[0]?.message ?? "Bitte Kassensystem bzw. Grund angeben." };
  try {
    await setExternalRegister(auth, on, reason.data);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath("/kasse");
  return { ok: on ? "Eigene Praxiskasse ist eingeschaltet." : "PodoHero-Kasse ist wieder eingeschaltet." };
}
