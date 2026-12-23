import { LegalDoc } from "../_content/legal-doc";
import { pageMeta } from "../_content/site";

export const metadata = pageMeta({ title: "AGB", description: "Allgemeine Geschäftsbedingungen für Praxen, die die Praxissoftware PodoHero nutzen.", path: "/agb" });

export default function Page() {
  return <LegalDoc doc="agb" />;
}
