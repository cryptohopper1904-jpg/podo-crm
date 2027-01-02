"use client";

import { useActionState } from "react";
import { Button, Checkbox, FormError } from "@/components/ui";
import { keepValues } from "@/lib/forms";
import { LEGAL_VERSIONS } from "@/lib/legal";
import { acceptContractsAction } from "./actions";

const link = "font-semibold text-primary underline";

export function ContractsForm() {
  const [state, action, pending] = useActionState(acceptContractsAction, undefined);
  return (
    <form onSubmit={keepValues(action)} className="mt-6 flex flex-col gap-4">
      <FormError message={state?.error} revealKey={state} />
      <Checkbox name="privacy" required label={<>Ich habe die <a href="/datenschutz" target="_blank" rel="noreferrer" className={link}>Datenschutzhinweise</a> gelesen.</>} />
      <Checkbox name="agb" required label={<>Ich akzeptiere die <a href="/agb" target="_blank" rel="noreferrer" className={link}>AGB</a> (Version {LEGAL_VERSIONS.agb}) und handle als Unternehmer:in (§ 14 BGB).</>} />
      <Checkbox name="avv" required label={<>Ich schließe den <a href="/avv" target="_blank" rel="noreferrer" className={link}>Auftragsverarbeitungsvertrag (AVV)</a> nach Art. 28 DSGVO (Version {LEGAL_VERSIONS.avv}) ab.</>} />
      {/* zugestimmt wird der angezeigten Fassung – nach einem Update mit neuer Fassung muss die Seite neu geladen werden */}
      <input type="hidden" name="version" value={`${LEGAL_VERSIONS.agb}|${LEGAL_VERSIONS.avv}`} />
      <Button type="submit" disabled={pending}>{pending ? "Speichern …" : "Zustimmen und einrichten"}</Button>
    </form>
  );
}
