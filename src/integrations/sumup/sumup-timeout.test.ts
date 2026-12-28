import { expect, it } from "vitest";
import { IntegrationHttpError } from "../errors";
import { SumupAdapter } from "./sumup";

it("SumUp antwortet nicht: Abbruch nach dem Zeitlimit, nicht als Ablehnung", async () => {
  const hang = (_u: string, i?: RequestInit) => new Promise<Response>((_, reject) => i!.signal!.addEventListener("abort", () => reject(i!.signal!.reason)));
  const sumup = new SumupAdapter({ accessToken: "t", merchantCode: "M", fetch: hang, timeoutMs: 20 });
  const e = await sumup.startTerminalPayment({ readerId: "r", amountCents: 100, description: "x", reference: "y" }).catch((x: unknown) => x);
  expect(e).toMatchObject({ name: "TimeoutError" });
  expect(e).not.toBeInstanceOf(IntegrationHttpError);
});
