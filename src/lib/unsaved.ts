"use client";

import { useEffect, useRef, type RefObject } from "react";

/**
 * Rückfrage beim Verlassen eines Formulars mit ungespeicherten Eingaben: Neuladen/Schließen (beforeunload), Links (Menü,
 * Zurück-Link), Suche (leaveAllowed) und Zurück-Taste. Gefragt wird nur, wenn sich der Inhalt gegenüber dem Öffnen
 * geändert hat. Der Vergleich läuft im Arbeitsspeicher der Seite – im Browser wird nichts abgelegt (Gesundheitsdaten).
 */
const QUESTION = "Deine Eingaben sind noch nicht gespeichert. Seite trotzdem verlassen? Die Eingaben gehen dabei verloren.";

let current: (() => boolean) | null = null;

/** Vor einem Seitenwechsel per Code (router.push): true = weiter, false = hierbleiben */
export function leaveAllowed(): boolean {
  return !current || current();
}

/** Inhalt eines Formulars als Vergleichswert; Dateien zählen mit Name und Größe */
export function formSignature(entries: Iterable<[string, FormDataEntryValue]>): string {
  return JSON.stringify([...entries].map(([k, v]) => [k, typeof v === "string" ? v : `${v.name}:${v.size}`]));
}

/** Muss dieser Klick nachfragen? Nur Links, die diese Seite im selben Fenster ersetzen */
export function replacesPage(a: { href: string; target: string; download: boolean }, here: string, e: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || a.download || (a.target && a.target !== "_self")) return false;
  if (!/^https?:/.test(a.href)) return false; // tel:, mailto:
  return a.href.split("#")[0] !== here.split("#")[0];
}

/** `off`: gerade nicht fragen (Speichern läuft und leitet danach selbst weiter) */
export function useUnsavedGuard(form: RefObject<HTMLFormElement | null>, off: boolean) {
  /** Stand beim Öffnen und Verlaufseintrag bleiben, auch wenn ein Speichern fehlschlägt und der Effekt neu läuft */
  const initial = useRef<string | null>(null);
  const armed = useRef(false);
  useEffect(() => {
    const el = form.current;
    if (!el || off) return;
    const read = () => formSignature(new FormData(el));
    const start = (initial.current ??= read());
    const dirty = () => read() !== start;
    let leaving = false;
    const ask = () => {
      if (leaving || !dirty()) return true;
      leaving = window.confirm(QUESTION);
      return leaving;
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!leaving && dirty()) e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || !replacesPage({ href: a.href, target: a.target, download: a.hasAttribute("download") }, location.href, e)) return;
      if (ask()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // Zurück-Taste: ein zusätzlicher Verlaufseintrag derselben Seite fängt das erste „Zurück“ ab
    const arm = () => {
      if (armed.current || !dirty()) return;
      armed.current = true;
      history.pushState(history.state, "", location.href);
    };
    const onEdit = () => setTimeout(arm);
    const onPop = () => {
      if (!armed.current || leaving) return;
      if (ask()) {
        leaving = true;
        history.back();
      } else history.pushState(history.state, "", location.href);
    };
    current = ask;
    addEventListener("beforeunload", onUnload);
    addEventListener("popstate", onPop);
    document.addEventListener("click", onClick, true);
    el.addEventListener("input", onEdit);
    el.addEventListener("click", onEdit);
    return () => {
      if (current === ask) current = null;
      removeEventListener("beforeunload", onUnload);
      removeEventListener("popstate", onPop);
      document.removeEventListener("click", onClick, true);
      el.removeEventListener("input", onEdit);
      el.removeEventListener("click", onEdit);
    };
  }, [form, off]);
}
