import { describe, expect, it } from "vitest";
import { MAX_PRIVATE_ACK, readPrivateAck } from "./private-ack";

const key = (n: number) => `00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const form = (values: string[]) => {
  const f = new FormData();
  values.forEach((v) => f.append("privateAck", v));
  return f;
};

describe("bestätigte private Belege aus dem Formular", () => {
  it("liest Verordnung und Beleg; ohne Angabe leer", () => {
    expect(readPrivateAck(form([]))).toEqual({ keys: [] });
    expect(readPrivateAck(form([key(1), key(2), key(1)]))).toEqual({ keys: [key(1), key(2)] });
  });
  it("zu viele oder ungültige Angaben: klare Meldung statt stiller Rückfrage", () => {
    expect(readPrivateAck(form(Array.from({ length: MAX_PRIVATE_ACK + 1 }, (_, i) => key(i))))).toEqual({ error: expect.stringMatching(/500.*kleinere/) });
    expect(readPrivateAck(form(["quatsch"]))).toEqual({ error: expect.stringMatching(/neu laden/) });
  });
});
