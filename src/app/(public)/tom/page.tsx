import { LegalDoc } from "../_content/legal-doc";
import { pageMeta } from "../_content/site";

export const metadata = pageMeta({
  title: "Technische und organisatorische Maßnahmen",
  description: "TOM nach Art. 32 DSGVO (Entwurf): wie PodoHero Praxisdaten schützt – Zugang, Verschlüsselung, Protokoll, Datensicherung. Anlage zum AVV.",
  path: "/tom",
});

export default function Page() {
  return <LegalDoc doc="tom" />;
}
