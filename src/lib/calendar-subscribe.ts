/**
 * Abo-Adressen für den persönlichen iCal-Feed (src/app/api/calendar/[token]/route.ts). Die Dienste rufen den Feed selbst
 * ab – der Link steckt deshalb in der Adresse, mit der sich ihre Hinzufügen-Seite öffnet.
 * Outlook.com fehlt bewusst: Privatkonten sind für Patiententermine ungeeignet (kein AVV).
 */
export type CalendarSubscribeLinks = { apple: string; google: string; microsoft365: string };

export function calendarSubscribeLinks(feedUrl: string, name = "PodoHero Termine"): CalendarSubscribeLinks {
  const webcal = feedUrl.replace(/^https?:/i, "webcal:");
  return {
    apple: webcal,
    google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`,
    microsoft365: `https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(feedUrl)}&name=${encodeURIComponent(name)}`,
  };
}
