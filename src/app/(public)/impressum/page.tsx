import { LegalDoc } from "../_content/legal-doc";
import { pageMeta } from "../_content/site";

export const metadata = pageMeta({ title: "Impressum", description: "Impressum von PodoHero: Anbieter, Anschrift und Kontakt.", path: "/impressum" });

export default function Page() {
  return <LegalDoc doc="impressum" />;
}
