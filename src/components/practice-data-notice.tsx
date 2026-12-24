import Link from "next/link";
import { eq } from "drizzle-orm";
import { Notice } from "@/components/ui";
import { withOrg } from "@/db";
import { organizations } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { ASK_OWNER, missingAddress, missingTaxId, PRACTICE_DATA_HREF, TAX_ID_HREF } from "@/lib/invoice-required";

/** Hinweis über den Beleg-Formularen, bevor jemand umsonst tippt: Ohne diese Angaben lässt sich kein Beleg ausstellen. */
export async function PracticeDataNotice({ auth }: { auth: AuthContext }) {
  const org = auth.organization.id;
  const [o] = await withOrg(org, (tx) => tx.select().from(organizations).where(eq(organizations.id, org)));
  if (!o) return null;
  const address = missingAddress(o);
  if (!address.length && !missingTaxId(o)) return null;
  return (
    <Notice tone={address.length ? "accent" : "warn"} role="note" className="mb-6">
      {address.length ? (
        <>
          <strong>Belege sind noch gesperrt.</strong> Es fehlen Pflichtangaben deiner Praxis: {address.join(", ")}
          {missingTaxId(o) ? " und die Steuernummer oder USt-IdNr." : ""}.
        </>
      ) : (
        <>
          <strong>Steuernummer fehlt.</strong> Belege über 250 € lassen sich erst ausstellen, wenn die Steuernummer oder USt-IdNr. eingetragen ist.
        </>
      )}{" "}
      {auth.can("settings.manage") ? (
        <>
          {address.length ? <Link href={PRACTICE_DATA_HREF} className="font-semibold underline">Praxisdaten ergänzen</Link> : null}
          {address.length && missingTaxId(o) ? " · " : null}
          {missingTaxId(o) ? <Link href={TAX_ID_HREF} className="font-semibold underline">Steuernummer ergänzen</Link> : null}
        </>
      ) : (
        ASK_OWNER
      )}
    </Notice>
  );
}
