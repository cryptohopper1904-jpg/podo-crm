import { LegalDoc } from "../_content/legal-doc";
import { pageMeta } from "../_content/site";

export const metadata = pageMeta({ title: "AVV", description: "Vertrag zur Auftragsverarbeitung nach Art. 28 DSGVO für Praxen, die PodoHero nutzen.", path: "/avv" });

export default function Page() {
  return <LegalDoc doc="avv" />;
}
