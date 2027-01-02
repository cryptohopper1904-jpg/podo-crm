-- Idempotent. Hauptadmin der Plattform: nur dieses Konto darf weitere Plattform-Admins ernennen oder entfernen
-- (src/server/platform-admins.ts). Bestand: das älteste Plattform-Admin-Konto wird Hauptadmin, falls es noch keinen gibt.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_platform_owner" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "users" SET "is_platform_owner" = true
 WHERE "id" = (SELECT u."id" FROM "users" u WHERE u."is_platform_admin" ORDER BY u."created_at", u."id" LIMIT 1)
   AND NOT EXISTS (SELECT 1 FROM "users" o WHERE o."is_platform_owner");
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_platform_owner_is_admin";
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_platform_owner_is_admin" CHECK (NOT "is_platform_owner" OR "is_platform_admin");
