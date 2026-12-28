"use client";

import { useToggleFocus } from "@/lib/toggle-focus";
import { useBooking } from "@/lib/booking";
import { keepValues, withConnection } from "@/lib/forms";
import { useActionState, useState } from "react";
import { Ban, Copy, CreditCard, FlaskConical, Link2, Mail, Printer, Send, Smartphone } from "lucide-react";
import { Button, Card, Checkbox, Field, FormError, FormSuccess, Input, Select } from "@/components/ui";
import {
  addPaymentAction,
  cancelInvoiceAction,
  createPaymentLinkAction,
  pushToLexofficeAction,
  resolveAccountingAction,
  sendInvoiceEmailAction,
  sendPaymentReceiptEmailAction,
  createMissingReceiptAction,
  sendPaymentLinkAction,
  simulatePaymentAction,
  startTerminalAction,
} from "../actions";
import { money } from "@/lib/format";
import { newPaymentRow, PaymentsEditor, paymentsToJson, type PaymentRow } from "../payments-editor";

/** Zahlungsbeleg für eine gebuchte Kassenzahlung nachträglich erstellen (Anlegen war gescheitert) */
export function CreateMissingReceiptButton({ invoiceId, paymentId, label }: { invoiceId: string; paymentId: string; label: string }) {
  const [state, action, pending] = useActionState(createMissingReceiptAction, undefined);
  return (
    <form
      onSubmit={(e) => {
        if (!window.confirm(`Zahlungsbeleg für ${label} nachträglich erstellen?`)) return e.preventDefault();
        keepValues(action)(e);
      }}
      className="flex flex-col gap-1"
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="paymentId" value={paymentId} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Erstelle …" : "Zahlungsbeleg nachträglich erstellen"}
      </Button>
      <FormError message={state?.error} />
    </form>
  );
}

/** Zahlungsbelege direkt nach „Zahlung erfassen“ ausgeben (Kassenbeleg, § 146a Abs. 2 AO) */
export function ReceiptLinks({ invoiceId, receipts, recipientEmail }: { invoiceId: string; receipts: { id: string; number: string }[]; recipientEmail: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      {receipts.map((r) => (
        <div key={r.id} className="flex flex-wrap items-start gap-2">
          <a
            href={`/api/invoices/${invoiceId}/zahlungsbelege/${r.id}/pdf`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold hover:bg-surface-2"
          >
            <Printer size={18} aria-hidden /> Zahlungsbeleg {r.number} drucken
          </a>
          <a
            href={`/api/invoices/${invoiceId}/zahlungsbelege/${r.id}/pdf?download=1`}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 text-[15px] font-semibold hover:bg-surface-2"
          >
            PDF
          </a>
          <EmailPaymentReceiptButton invoiceId={invoiceId} receiptId={r.id} number={r.number} recipientEmail={recipientEmail} />
        </div>
      ))}
    </div>
  );
}

/** Zahlung erfassen – `openCents` negativ bei Stornorechnung mit offener Erstattung. */
export function PaymentPanel({
  invoiceId,
  openCents,
  note,
  externalRegister = false,
  voucherRefunds = [],
}: {
  invoiceId: string;
  openCents: number;
  /** Erstattung: mit Gutschein bezahlte Teile – gehen nur auf denselben Gutschein zurück */
  voucherRefunds?: { code: string; cents: number; expired: boolean }[];
  /** Hinweis über dem Formular (z. B. übernommene Altrechnung) */
  note?: string;
  /** Praxis nutzt die eigene Praxiskasse: Feld „Bon-Nr. Praxiskasse“, kein TSE-Hinweis */
  externalRegister?: boolean;
}) {
  const refund = openCents < 0;
  const abs = Math.abs(openCents);
  const [open, setOpen] = useState(false);
  const byVoucher = voucherRefunds.reduce((s, v) => s + v.cents, 0);
  const initialRows = () => [...voucherRefunds.map((v) => newPaymentRow(v.cents, "voucher", v.code)), ...(abs > byVoucher ? [newPaymentRow(abs - byVoucher)] : [])];
  const [rows, setRows] = useState<PaymentRow[]>(initialRows);
  const { opener, heading } = useToggleFocus(open);
  const [state, submit, pending] = useBooking(async (prev: Awaited<ReturnType<typeof addPaymentAction>>, fd: FormData) => {
    const r = await addPaymentAction(prev, fd);
    if (r?.success) {
      setOpen(false);
    }
    return r;
  });

  if (!open) {
    return (
      <div className="flex flex-col gap-2">
        <FormSuccess message={state?.success} />
        <Button ref={opener} type="button" onClick={() => { setRows(initialRows()); setOpen(true); }}>
          <CreditCard size={18} aria-hidden /> {refund ? "Erstattung erfassen" : "Zahlung erfassen"}
        </Button>
      </div>
    );
  }
  return (
    <Card className="no-print w-full">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <h2 ref={heading} tabIndex={-1} className="font-display text-lg font-semibold">{refund ? "Erstattung erfassen" : "Zahlung erfassen"}</h2>
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <input type="hidden" name="payments" value={paymentsToJson(rows, refund ? -1 : 1)} />
        {note ? <p className="text-sm text-muted">{note}</p> : null}
        {voucherRefunds.length ? (
          <p className="rounded-xl bg-info-soft px-3 py-2 text-sm text-info-soft-text">
            Mit Gutschein bezahlt: {voucherRefunds.map((v) => `${money(v.cents)} (${v.code})`).join(", ")}. Dieser Teil geht auf den Gutschein zurück, nicht bar oder per Karte.
            {voucherRefunds.some((v) => v.expired) ? ` Achtung: ${voucherRefunds.filter((v) => v.expired).map((v) => v.code).join(", ")} ist abgelaufen und lässt sich auch danach nicht mehr einlösen.` : ""}
          </p>
        ) : null}
        <FormError message={state?.error} revealKey={state} />
        <PaymentsEditor rows={rows} onChange={setRows} openCents={abs} refund={refund} externalRegister={externalRegister} />
        <div className="flex gap-3">
          <Button type="submit" disabled={pending}>{pending ? "Speichern …" : "Buchen"}</Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Abbrechen</Button>
        </div>
      </form>
    </Card>
  );
}

export type CancelProductLine = { id: string; description: string; quantity: string; inTreatment: boolean };

export function CancelPanel({ invoiceId, number, productLines = [], note }: { invoiceId: string; number: string; /** Produktpositionen des Belegs (Rückbuchung ins Lager) */ productLines?: CancelProductLine[]; /** Hinweis (z. B. übernommene Altrechnung) */ note?: string }) {
  const [open, setOpen] = useState(false);
  const { opener, heading } = useToggleFocus(open);
  const [state, submit, pending] = useBooking(cancelInvoiceAction);
  if (!open) {
    return (
      <Button ref={opener} type="button" variant="danger" onClick={() => setOpen(true)}>
        <Ban size={18} aria-hidden /> Stornieren
      </Button>
    );
  }
  return (
    <Card className="no-print w-full">
      <form
        onSubmit={(e) => {
          if (!window.confirm(`${number} wirklich stornieren? Es wird eine Stornorechnung erzeugt.`)) return e.preventDefault();
          submit(e);
        }}
        className="flex flex-col gap-4"
      >
        <h2 ref={heading} tabIndex={-1} className="font-display text-lg font-semibold">Rechnung stornieren</h2>
        <p className="text-sm text-muted">
          Es wird eine Stornorechnung mit negativen Beträgen erzeugt. Die Originalrechnung bleibt erhalten und wird als storniert markiert.
          Bereits gezahlte Beträge bleiben als Erstattung offen.
        </p>
        {note ? <p className="text-sm font-medium">{note}</p> : null}
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <FormError message={state?.error} revealKey={state} />
        <Field label="Grund (optional, keine Diagnosen)">
          <Input name="reason" maxLength={300} placeholder="z. B. falscher Rechnungsempfänger" />
        </Field>
        {productLines.length ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-medium">Verkaufte Produkte: Ware zurück ins Lager?</legend>
            <input type="hidden" name="restockChoice" value="1" />
            {productLines.map((l) =>
              l.inTreatment ? (
                <p key={l.id} className="text-sm text-muted">{l.quantity} × {l.description} – in der Behandlung verbraucht, keine Rückbuchung</p>
              ) : (
                <Checkbox key={l.id} name="restockLine" value={l.id} defaultChecked label={`${l.quantity} × ${l.description}`} />
              ),
            )}
            <span className="text-xs text-muted">Abwählen, wenn die Ware beim Kunden bleibt, angebrochen oder beschädigt ist.</span>
          </fieldset>
        ) : null}
        <div className="flex gap-3">
          <Button type="submit" variant="danger" disabled={pending}>{pending ? "Storniere …" : "Storno ausstellen"}</Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Abbrechen</Button>
        </div>
      </form>
    </Card>
  );
}

export function LexofficeButton({ invoiceId }: { invoiceId: string }) {
  const [state, action, pending] = useActionState(pushToLexofficeAction, undefined);
  return (
    <form onSubmit={keepValues(action)} className="flex flex-col gap-2">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <Button type="submit" variant="secondary" disabled={pending}>
        <Send size={18} aria-hidden /> {pending ? "Sende …" : "An lexoffice senden"}
      </Button>
      <FormSuccess message={state?.success} />
      <FormError message={state?.error} />
    </form>
  );
}

/** Ausgang der letzten Übertragung unklar: erst in lexoffice nachsehen, dann entscheiden – nie blind erneut senden */
export function LexofficeResolve({ invoiceId, number }: { invoiceId: string; number: string }) {
  const [state, action, pending] = useActionState(resolveAccountingAction, undefined);
  return (
    <form action={action} className="flex w-full flex-col gap-2 rounded-xl bg-accent-soft p-3 text-sm text-accent-soft-text">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <p>
        <strong>Übertragung an lexoffice unklar.</strong> Suche dort nach {number}. Ist der Beleg vorhanden?
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="found" value="ja" variant="secondary" disabled={pending}>Ja, ist vorhanden</Button>
        <Button type="submit" name="found" value="nein" variant="secondary" disabled={pending}>Nein, fehlt dort</Button>
      </div>
      <FormSuccess message={state?.success} />
      <FormError message={state?.error} />
    </form>
  );
}

export function EmailInvoiceButton({ invoiceId, sentTo, sentAt, recipientEmail }: { invoiceId: string; sentTo: string | null; sentAt: string | null; recipientEmail: string | null }) {
  const [state, action, pending] = useActionState(sendInvoiceEmailAction, undefined);
  return (
    <form
      onSubmit={(e) => {
        if (!recipientEmail) return e.preventDefault();
        if (!window.confirm(`Rechnung als PDF an ${recipientEmail} senden?`)) return e.preventDefault();
        keepValues(action)(e);
      }}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <Button type="submit" variant="secondary" disabled={pending || !recipientEmail} title={recipientEmail ? undefined : "Keine E-Mail-Adresse hinterlegt"}>
        <Mail size={18} aria-hidden /> {pending ? "Sende …" : sentAt ? "Erneut per E-Mail senden" : "Per E-Mail senden"}
      </Button>
      {sentAt && !state ? <p className="text-xs text-muted">Zuletzt gesendet an {sentTo} am {sentAt}</p> : null}
      {!recipientEmail ? <p className="text-xs text-muted">Keine E-Mail-Adresse hinterlegt</p> : null}
      <FormSuccess message={state?.success} />
      <FormError message={state?.error} />
    </form>
  );
}

/** Zahlungsbeleg (Kassenbeleg über einen späteren Zahlungseingang) per E-Mail senden */
export function EmailPaymentReceiptButton({ invoiceId, receiptId, number, recipientEmail }: { invoiceId: string; receiptId: string; number: string; recipientEmail: string | null }) {
  const [state, action, pending] = useActionState(sendPaymentReceiptEmailAction, undefined);
  return (
    <form
      onSubmit={(e) => {
        if (!recipientEmail) return e.preventDefault();
        if (!window.confirm(`Zahlungsbeleg ${number} als PDF an ${recipientEmail} senden?`)) return e.preventDefault();
        keepValues(action)(e);
      }}
      className="flex flex-col gap-1"
    >
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="receiptId" value={receiptId} />
      <Button type="submit" variant="secondary" disabled={pending || !recipientEmail} title={recipientEmail ? undefined : "Keine E-Mail-Adresse hinterlegt"}>
        <Mail size={18} aria-hidden /> {pending ? "Sende …" : "Per E-Mail"}
      </Button>
      <FormSuccess message={state?.success} />
      <FormError message={state?.error} />
    </form>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          window.prompt("Link kopieren:", value);
        }
      }}
    >
      <Copy size={18} aria-hidden /> {copied ? "Kopiert" : "Kopieren"}
    </Button>
  );
}

const startTerminalSafe = withConnection(
  startTerminalAction,
  "Die Verbindung ist abgebrochen. Bitte am Terminal nachsehen, ob der Betrag dort steht. Du kannst den Knopf danach gefahrlos noch einmal drücken: PodoHero prüft zuerst, ob schon bezahlt wurde.",
);

/** SumUp: Kartenzahlung am Terminal, Zahlungslink (anzeigen, kopieren, senden) und im Testmodus „Testzahlung simulieren“. */
export function SumupPanel({
  invoiceId,
  paymentLinkUrl,
  mock,
  channels,
}: {
  invoiceId: string;
  paymentLinkUrl: string | null;
  mock: boolean;
  channels: { value: "email" | "sms" | "whatsapp"; label: string }[];
}) {
  const [terminal, startTerminal, terminalPending] = useActionState(startTerminalSafe, undefined);
  const [link, createLink, linkPending] = useActionState(createPaymentLinkAction, undefined);
  const [sent, sendLink, sendPending] = useActionState(sendPaymentLinkAction, undefined);
  const [sim, simulate, simPending] = useActionState(simulatePaymentAction, undefined);
  const url = link?.url ?? paymentLinkUrl;
  return (
    <Card className="no-print w-full">
      <h2 className="mb-1 font-display text-lg font-semibold">Kartenzahlung (SumUp){mock ? " – Testmodus" : ""}</h2>
      <p className="mb-4 text-sm text-muted">Die Zahlung wird nach Bestätigung durch SumUp automatisch gebucht. An SumUp geht nur die Rechnungsnummer. Es gilt immer nur ein Zahlungslink: Ein neuer schaltet den alten ab.</p>
      <div className="flex flex-wrap items-start gap-3">
        <form onSubmit={keepValues(startTerminal)} className="flex flex-col gap-2">
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <Button type="submit" disabled={terminalPending}>
            <CreditCard size={18} aria-hidden /> {terminalPending ? "Sende an Terminal …" : "Kartenzahlung am Terminal"}
          </Button>
        </form>
        <form onSubmit={keepValues(createLink)} className="flex flex-col gap-2">
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <Button type="submit" variant="secondary" disabled={linkPending}>
            <Link2 size={18} aria-hidden /> {linkPending ? "Erzeuge …" : url ? "Neuen Zahlungslink erzeugen" : "Zahlungslink erzeugen"}
          </Button>
        </form>
        {mock ? (
          <form onSubmit={keepValues(simulate)} className="flex flex-col gap-2">
            <input type="hidden" name="invoiceId" value={invoiceId} />
            <Button type="submit" variant="ghost" disabled={simPending}>
              <FlaskConical size={18} aria-hidden /> {simPending ? "Buche …" : "Testzahlung simulieren"}
            </Button>
          </form>
        ) : null}
      </div>
      {terminal?.confirmRef ? (
        <form onSubmit={keepValues(startTerminal)} role="alert" className="mt-3 flex flex-col items-start gap-3 rounded-xl bg-warn-soft p-3 text-warn-soft-text">
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <input type="hidden" name="confirmRef" value={terminal.confirmRef} />
          <p>
            Für diese Rechnung wurde schon eine Kartenzahlung gestartet, und ihr Ergebnis steht noch nicht fest oder sie wurde bei SumUp erstattet. Bitte erst am Terminal nachsehen.
            Hat sie geklappt, nicht neu starten: kurz warten und die Seite neu laden. Ist die Rechnung dann noch offen, im Posteingang und bei
            SumUp nachsehen und die Zahlung von Hand eintragen. Starte nur neu, wenn am Terminal nichts mehr läuft und die Zahlung nicht
            geklappt hat – sonst wird die Karte doppelt belastet.
          </p>
          <Button type="submit" variant="secondary" disabled={terminalPending}>Nicht bezahlt – neu starten</Button>
        </form>
      ) : null}
      <div className="mt-3 flex flex-col gap-2">
        <FormSuccess message={terminal?.error ? undefined : terminal?.success ?? sim?.success} />
        {terminal?.success && !terminal.error ? (
          <p className="text-xs text-muted">
            Nach erfolgreicher Kartenzahlung erscheint der Zahlungsbeleg (Kassenbeleg) unten unter „Zahlungseingang nach Ausstellung“ – Seite neu
            laden, dann drucken oder per E-Mail senden.
          </p>
        ) : null}
        <FormError message={terminal?.error ?? link?.error ?? sim?.error} />
      </div>
      {url ? (
        <div className="mt-4 flex flex-col gap-3 rounded-xl bg-surface-2 p-3">
          <Field label="Zahlungslink">
            <div className="flex flex-wrap gap-2">
              <Input readOnly value={url} className="min-w-0 flex-1" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton value={url} />
            </div>
          </Field>
          {link?.success ? <FormSuccess message={link.success} /> : null}
          {channels.length ? (
            <form onSubmit={keepValues(sendLink)} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="invoiceId" value={invoiceId} />
              <Field label="Link senden per">
                <Select name="channel" defaultValue={channels[0].value}>
                  {channels.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </Select>
              </Field>
              <Button type="submit" variant="secondary" disabled={sendPending}>
                <Smartphone size={18} aria-hidden /> {sendPending ? "Sende …" : "Senden"}
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted">Keine E-Mail-Adresse/Mobilnummer hinterlegt – Link bitte kopieren.</p>
          )}
          <FormSuccess message={sent?.success} />
          <FormError message={sent?.error} />
        </div>
      ) : null}
    </Card>
  );
}
