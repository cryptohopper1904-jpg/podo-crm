"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Rückfrage beim Verlassen eines Formulars mit ungespeicherten Eingaben: Neuladen/Schließen (beforeunload), Links (Menü,
 * Zurück-Link), Abmelden/Praxis wechseln (Formulare mit `data-leaves-page`), Suche (leaveAllowed) und Zurück-Taste. Gefragt wird nur, wenn sich der Inhalt gegenüber dem Öffnen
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

/** Gleiche Seite, nur andere Sprungmarke („Zum Inhalt springen“)? Löst popstate aus, verlässt die Seite aber nicht */
export function onlyHashChanged(from: string, to: string): boolean {
  return from !== to && from.split("#")[0] === to.split("#")[0];
}

/** So lange gilt ein „Verlassen“, bis die Seite wirklich weg ist; bleibt sie doch stehen, wird danach wieder gefragt */
const LEAVE_MS = 5000;

/**
 * `off`: gerade nicht fragen (Speichern läuft und leitet danach selbst weiter).
 * Ergebnis: um ein Nachladen der Seite (router.refresh) herum aufrufen – `begin` davor, `end` danach. Neue Daten vom Server
 * können Felder ergänzen (z. B. ein inzwischen angelegter Termin); das ist keine Eingabe. War bis dahin nichts geändert und wurde
 * währenddessen nichts eingegeben, gilt der neue Inhalt als Ausgangsstand.
 */
export function useUnsavedGuard(form: RefObject<HTMLFormElement | null>, off: boolean) {
  /** Stand beim Öffnen und Verlaufseintrag bleiben, auch wenn ein Speichern fehlschlägt und der Effekt neu läuft */
  const initial = useRef<string | null>(null);
  const armed = useRef(false);
  /** Eingaben und Klicks im Formular, gezählt */
  const edits = useRef(0);
  const [reload] = useState(() => {
    let from: number | null = null;
    const read = () => (form.current ? formSignature(new FormData(form.current)) : null);
    return {
      begin() {
        from = read() === initial.current ? edits.current : null;
      },
      end() {
        if (from !== null && from === edits.current) initial.current = read();
        from = null;
      },
    };
  });
  useEffect(() => {
    const el = form.current;
    if (!el || off) return;
    const read = () => formSignature(new FormData(el));
    // schon vor dem Laden der Seitenprogramme getippt (langsames Netz): zählt als Änderung, nicht als Ausgangsstand
    const opened = () => {
      const data = new FormData(el);
      for (const f of el.elements) if ((f instanceof HTMLTextAreaElement || (f instanceof HTMLInputElement && f.type === "text")) && f.name && f.value !== f.defaultValue) data.set(f.name, f.defaultValue);
      return formSignature(data);
    };
    initial.current ??= opened();
    const dirty = () => read() !== initial.current;
    let leaving = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stay = () => {
      clearTimeout(timer);
      leaving = false;
    };
    const ask = () => {
      if (leaving || !dirty()) return true;
      if (!window.confirm(QUESTION)) return false;
      leaving = true;
      timer = setTimeout(stay, LEAVE_MS);
      return true;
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
    const onSubmit = (e: SubmitEvent) => {
      if (!(e.target instanceof HTMLFormElement) || !e.target.hasAttribute("data-leaves-page") || ask()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // Zurück-Taste: ein zusätzlicher Verlaufseintrag derselben Seite fängt das erste „Zurück“ ab
    const arm = () => {
      if (armed.current || !dirty()) return;
      armed.current = true;
      history.pushState(history.state, "", location.href);
    };
    const onEdit = () => {
      edits.current++;
      stay();
      setTimeout(arm);
    };
    let here = location.href;
    const onPop = () => {
      const from = here;
      here = location.href;
      // reine Sprungmarke, oder die Seite ist schon gewechselt: nichts zu fragen
      if (!armed.current || leaving || onlyHashChanged(from, here) || from.split("#")[0] !== here.split("#")[0]) return;
      if (ask()) {
        armed.current = false;
        history.back();
      } else history.pushState(history.state, "", location.href);
    };
    current = ask;
    addEventListener("beforeunload", onUnload);
    addEventListener("popstate", onPop);
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    el.addEventListener("input", onEdit);
    el.addEventListener("click", onEdit);
    return () => {
      if (current === ask) current = null;
      clearTimeout(timer);
      removeEventListener("beforeunload", onUnload);
      removeEventListener("popstate", onPop);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      el.removeEventListener("input", onEdit);
      el.removeEventListener("click", onEdit);
    };
  }, [form, off]);
  return reload;
}
