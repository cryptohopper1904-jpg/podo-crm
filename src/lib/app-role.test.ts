import { describe, expect, it } from "vitest";
import { appRoleProblem } from "./app-role";

describe("App-Rolle nach den Migrationen (Sicherheitsprüfung M4)", () => {
  it("fehlende Rolle: mit DB_APP_ROLE Fehler, ohne nur Warnung", () => {
    expect(appRoleProblem("podo_app", null, true)).toMatchObject({ fatal: true });
    expect(appRoleProblem("podo_app", null, false)).toMatchObject({ fatal: false });
  });
  it("Superuser oder BYPASSRLS ist immer ein Fehler", () => {
    expect(appRoleProblem("podo_owner", { rolsuper: true, rolbypassrls: false }, false)).toMatchObject({ fatal: true });
    expect(appRoleProblem("x", { rolsuper: false, rolbypassrls: true }, true)).toMatchObject({ fatal: true });
  });
  it("normale Rolle: kein Problem", () => {
    expect(appRoleProblem("podo_app", { rolsuper: false, rolbypassrls: false }, true)).toBeNull();
  });
});
