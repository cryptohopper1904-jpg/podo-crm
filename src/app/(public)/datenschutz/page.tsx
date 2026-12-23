import { LegalDoc } from "../_content/legal-doc";
import { pageMeta } from "../_content/site";

export const metadata = pageMeta({ title: "Datenschutzerklärung", description: "Datenschutzerklärung für die Website von PodoHero und die Konten der Praxen: Zwecke, Rechtsgrundlagen, Speicherdauer und Ihre Rechte.", path: "/datenschutz" });

export default function Page() {
  return <LegalDoc doc="datenschutz" />;
}
