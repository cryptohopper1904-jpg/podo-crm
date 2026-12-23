/**
 * Prüfung der App-Rolle nach den Migrationen (scripts/migrate.ts, Sicherheitsprüfung M4). Bewusst ohne DB-/Next-
 * Abhängigkeiten (läuft im migrate-Container).
 *
 * - Rolle fehlt und DB_APP_ROLE ist ausdrücklich gesetzt → Fehler (Deploy bricht ab).
 * - Rolle fehlt ohne DB_APP_ROLE (Standardname) → Warnung, Rechtevergabe wird übersprungen (Entwicklung/Tests).
 * - Rolle ist Superuser oder hat BYPASSRLS → Fehler: Row-Level-Security wäre für die App wirkungslos.
 */
export function appRoleProblem(
  name: string,
  role: { rolsuper?: unknown; rolbypassrls?: unknown } | null,
  explicit: boolean,
): { fatal: boolean; message: string } | null {
  if (!role) {
    return explicit
      ? { fatal: true, message: `App-Rolle „${name}“ (DB_APP_ROLE) existiert nicht – Rechte nicht vergeben. Rolle anlegen (LOGIN, NOSUPERUSER, NOBYPASSRLS) und Migration erneut ausführen.` }
      : { fatal: false, message: `App-Rolle „${name}“ existiert nicht – Rechtevergabe übersprungen. Die App darf sich NICHT mit der Eigentümer-Rolle verbinden (RLS).` };
  }
  if (role.rolsuper === true || role.rolbypassrls === true) {
    return { fatal: true, message: `App-Rolle „${name}“ ist Superuser bzw. hat BYPASSRLS – Row-Level-Security wäre wirkungslos. Rolle mit NOSUPERUSER NOBYPASSRLS verwenden.` };
  }
  return null;
}
