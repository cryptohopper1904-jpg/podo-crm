"use client";

import { keepValues } from "@/lib/forms";
import Link from "next/link";
import { useActionState, useRef, useState } from "react";
import { Button, Card, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { DEPOSIT_METHODS, PAYMENT_METHOD_LABEL, type DepositMethod } from "@/lib/invoice-labels";
import { defaultVoucherValidUntil } from "@/lib/invoice-math";
import { PRAXISKASSE_BON_PATTERN } from "@/lib/kasse/labels";
import { newRequestId } from "@/lib/request-id";
import { createVoucherAction } from "./actions";

type Origin = "sold" | "gift" | "legacy";

/** Gutschein verkaufen (mit Zahlung und Beleg), verschenken oder einen früher ausgestellten Gutschein nachtragen */
export function VoucherForm({
  today,
  smallBusiness,
  externalRegister,
  buyer,
  canGift,
}: {
  today: string;
  smallBusiness: boolean;
  /** Praxis nutzt die eigene Praxiskasse: Bar/Karte nur vermerken */
  externalRegister: boolean;
  buyer: { id: string; name: string } | null;
  /** Inhaber:in: darf auch ohne Zahlung ausstellen (verschenkt, Altbestand) */
  canGift: boolean;
}) {
  // Kennung dieses Formulars: Doppelklick oder erneutes Absenden stellt nur einen Gutschein aus
  const requestId = useRef<string | null>(null);
  const [state, action, pending] = useActionState((prev: Awaited<ReturnType<typeof createVoucherAction>>, fd: FormData) => {
    fd.set("requestId", (requestId.current ??= newRequestId()));
    return createVoucherAction(prev, fd);
  }, undefined);
  const [origin, setOrigin] = useState<Origin>("sold");
  const [purpose, setPurpose] = useState<"multi" | "single">("multi");
  const [method, setMethod] = useState<DepositMethod>("cash");
  const [issuedAt, setIssuedAt] = useState(today);
  const [validUntil, setValidUntil] = useState(defaultVoucherValidUntil(today));
  const sold = origin === "sold";
  const single = purpose === "single";
  const register = method === "cash" || method === "card";
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-6">
      {state?.link ? (
        <p role="alert" className="rounded-xl bg-danger-soft p-3 text-sm font-semibold text-danger">
          {state.error} <Link href={state.link.href} className="underline">{state.link.label}</Link>
        </p>
      ) : (
        <FormError message={state?.error} />
      )}
      <input type="hidden" name="patientId" value={sold ? (buyer?.id ?? "") : ""} />
      <Card>
        <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
          <Field
            label="Verkauft oder verschenkt?"
            className="sm:col-span-2"
            hint={
              sold
                ? `Die Zahlung wird gebucht, du bekommst einen Beleg für die Käufer:in.${canGift ? "" : " Verschenkte und ältere Gutscheine stellt die Inhaber:in aus."}`
                : origin === "gift"
                  ? "Kein Geldeingang, kein Beleg. Umsatz und Umsatzsteuer entstehen erst bei der Einlösung."
                  : "Früher außerhalb von PodoHero verkauft: Hier wird nur der Gutschein nachgetragen, keine Zahlung gebucht."
            }
          >
            <Select
              name="origin"
              value={origin}
              onChange={(e) => {
                const next = e.target.value as Origin;
                setOrigin(next);
                if (next !== "legacy") {
                  setIssuedAt(today);
                  setValidUntil(defaultVoucherValidUntil(today));
                }
              }}
            >
              <option value="sold">Verkauft – Zahlung jetzt buchen</option>
              {canGift ? (
                <>
                  <option value="gift">Verschenkt – ohne Zahlung</option>
                  <option value="legacy">Altbestand – früher ausgestellt</option>
                </>
              ) : null}
            </Select>
          </Field>
          <Field label="Betrag (€) *">
            <Input name="amount" inputMode="decimal" placeholder="50,00" required />
          </Field>
          {sold ? (
            <Field label="Zahlart">
              <Select name="method" value={method} onChange={(e) => setMethod(e.target.value as DepositMethod)}>
                {DEPOSIT_METHODS.map((m) => (
                  <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field
            label="Art"
            className="sm:col-span-2"
            hint={
              single
                ? "Einzweck: Leistung und Steuersatz stehen fest. Die Umsatzsteuer wird schon beim Verkauf fällig, bei der Einlösung nicht noch einmal."
                : "Mehrzweck: für alle Leistungen und Produkte. Der Verkauf ist noch kein Umsatz, die Umsatzsteuer entsteht erst bei der Einlösung."
            }
          >
            <Select name="purpose" value={purpose} onChange={(e) => setPurpose(e.target.value as "multi" | "single")}>
              <option value="multi">Mehrzweck-Gutschein (Wertgutschein)</option>
              <option value="single">Einzweck-Gutschein (bestimmte Leistung)</option>
            </Select>
          </Field>
          {sold && single ? (
            <>
              <Field label="Leistung *" hint="steht auf dem Beleg, z. B. Fußpflege – keine Diagnosen">
                <Input name="serviceText" maxLength={200} required />
              </Field>
              <Field label="USt" hint={smallBusiness ? "Kleinunternehmer (§ 19 UStG)" : "0 % nur, wenn der therapeutische Zweck schon feststeht"}>
                {smallBusiness ? (
                  <>
                    <input type="hidden" name="vatRate" value={0} />
                    <Input value="0 % (§ 19)" disabled />
                  </>
                ) : (
                  <Select name="vatRate" defaultValue={19}>
                    {[19, 7, 0].map((r) => <option key={r} value={r}>{r} %</option>)}
                  </Select>
                )}
              </Field>
            </>
          ) : null}
          {origin === "legacy" ? (
            <Field label="Ausgestellt am">
              <Input
                type="date"
                name="issuedAt"
                value={issuedAt}
                max={today}
                onChange={(e) => {
                  setIssuedAt(e.target.value);
                  if (e.target.value) setValidUntil(defaultVoucherValidUntil(e.target.value));
                }}
                required
              />
            </Field>
          ) : null}
          <Field label="Gültig bis" hint="Standard: 31.12. des dritten Folgejahres (Verjährung § 195/§ 199 BGB). Kürzere Fristen rechtlich prüfen.">
            <Input type="date" name="validUntil" value={validUntil} min={issuedAt} onChange={(e) => setValidUntil(e.target.value)} required />
          </Field>
          {sold && externalRegister && register ? (
            <Field label="Bon-Nr. Praxiskasse (optional)">
              <Input name="registerReceiptNo" maxLength={40} pattern={PRAXISKASSE_BON_PATTERN} title="Nur Buchstaben, Ziffern, - und /; am Anfang ein Buchstabe oder eine Ziffer" autoComplete="off" />
            </Field>
          ) : null}
          <Field label="Notiz (intern, z. B. Anlass)" className="sm:col-span-2">
            <Textarea name="note" maxLength={300} />
          </Field>
        </div>
        {sold && register ? (
          <p className={`mt-4 rounded-xl px-3 py-2 text-xs ${externalRegister ? "bg-info-soft text-info-soft-text" : "bg-surface-2 text-muted"}`}>
            {externalRegister
              ? "Eigene Praxiskasse: Verkauf bitte zuerst dort erfassen – PodoHero vermerkt die Zahlung nur (ohne Kassenbuch und Tagesabschluss)."
              : "Der Verkauf erscheint im Kassenbuch und im Tagesabschluss."}
          </p>
        ) : null}
      </Card>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Speichern …" : sold ? "Verkaufen und Beleg erstellen" : "Gutschein ausstellen"}</Button>
        <Link href="/gutscheine" className="inline-flex h-11 items-center px-4 font-semibold text-muted">Abbrechen</Link>
      </div>
    </form>
  );
}
