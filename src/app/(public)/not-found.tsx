import type { Metadata } from "next";
import { NotFoundContent } from "@/components/not-found-content";

/** 404 innerhalb der Website (z. B. unbekannter Artikel): Kopf- und Fußzeile bleiben, deshalb ohne eigenes <main>. */
export const metadata: Metadata = { title: "Seite nicht gefunden" };

export default function PublicNotFound() {
  return <NotFoundContent ctx="public" nested />;
}
