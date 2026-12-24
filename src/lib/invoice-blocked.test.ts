import { describe, expect, it } from "vitest";
import { issueBlockedReason } from "./invoice-blocked";
import { missingForDoc, practiceDataHref, practiceGaps } from "./invoice-required";

const ready = { ofDoc: "der Rechnung", loadingReceiver: false, missingPracticeData: [] as string[], alreadyBilled: false, totalCents: 30000, productError: false, needsConfirm: false, openAfterDepositsCents: 30000, duplicateUnconfirmed: false };
const org = { name: "Praxis Test", street: "Weg 1", zip: "10115", city: "Berlin", taxNumber: null, vatId: null };

describe("Sperrgrund am Knopf „ausstellen“: Pflichtangaben der Praxis", () => {
  it("nennt, was fehlt; Steuernummer erst über 250 €; Sprungmarke zum passenden Abschnitt", () => {
    expect(issueBlockedReason(ready)).toBeNull();
    const reason = (o: typeof org | (Omit<typeof org, "street"> & { street: null }), totalCents: number) => {
      const missing = missingForDoc(practiceGaps(o), { kind: "invoice", totalCents });
      return [issueBlockedReason({ ...ready, totalCents, missingPracticeData: missing }), missing.length ? practiceDataHref(missing) : null];
    };
    expect(reason(org, 25000)).toEqual([null, null]);
    expect(reason(org, 25001)).toEqual([expect.stringMatching(/Steuernummer oder USt-IdNr/), "/einstellungen/praxis#bankverbindung"]);
    expect(reason({ ...org, street: null }, 1000)).toEqual([expect.stringMatching(/Pflichtangaben deiner Praxis \(Straße\)/), "/einstellungen/praxis#anschrift"]);
  });
});
