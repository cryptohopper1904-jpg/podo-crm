import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ImprintContent } from "@/app/p/[slug]/_site/legal-content";
import { loadLegalPage } from "../_legal/load";
import { BookingLegalShell, LegalRateLimited } from "../_legal/shell";

export async function generateMetadata(props: PageProps<"/buchen/[slug]/impressum">): Promise<Metadata> {
  const legal = await loadLegalPage(props);
  if (!legal) notFound();
  return { title: { absolute: legal === "limited" ? "Impressum" : `Impressum · ${legal.name}` }, robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** Impressum der Praxis zur Online-Buchung und zu den Patientenseiten (gleicher Inhalt wie /p/<slug>/impressum, ohne Website-Pflicht) */
export default async function BookingLegalPage(props: PageProps<"/buchen/[slug]/impressum">) {
  const legal = await loadLegalPage(props);
  if (!legal) notFound();
  if (legal === "limited") return <LegalRateLimited />;
  return (
    <BookingLegalShell legal={legal}>
      <ImprintContent site={legal} />
    </BookingLegalShell>
  );
}
