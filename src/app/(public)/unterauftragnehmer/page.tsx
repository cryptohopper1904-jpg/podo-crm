import { LegalDoc } from "../_content/legal-doc";
import { pageMeta } from "../_content/site";

export const metadata = pageMeta({ title: "Unterauftragnehmer", description: "Liste der Unterauftragnehmer von PodoHero und der Dienste, die Praxen selbst aktivieren können.", path: "/unterauftragnehmer" });

export default function Page() {
  return <LegalDoc doc="unterauftragnehmer" />;
}
