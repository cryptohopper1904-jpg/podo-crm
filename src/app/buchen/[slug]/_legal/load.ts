import "server-only";
import { cache } from "react";
import { loadPracticeLegal } from "@/server/website";

/**
 * Impressum/Datenschutz für Praxen ohne veröffentlichte Website: erreichbar, solange /buchen/<slug> erreichbar ist oder
 * die Praxis Patientenseiten nutzt (Portal, Anamnesebogen, Wartelisten-Angebot verlinken hierher). Sonst dieselbe 404
 * wie bei unbekannter Praxis – über erratene Kürzel sind keine Stammdaten abrufbar. Mit Website gelten die Seiten
 * unter /p/<slug>/….
 */
export const loadBookingLegal = cache(async (slug: string) => {
  const legal = await loadPracticeLegal(slug);
  if (!legal) return null;
  const { portal, anamnesis, offer } = legal.patientPages;
  return legal.onlineBooking || portal || anamnesis || offer ? legal : null;
});
