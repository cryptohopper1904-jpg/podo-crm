import type { Metadata, Viewport } from "next";
import "./globals.css";
import { appleWebApp, PWA_COLORS, PWA_ICONS } from "@/lib/pwa/app-meta";
import { themeScript } from "@/lib/theme-script";

export const metadata: Metadata = {
  title: { default: "PodoHero", template: "%s · PodoHero" },
  description: "Praxis- und Patientensystem für Podologie",
  applicationName: "PodoHero",
  icons: {
    icon: [
      { url: PWA_ICONS.svg, type: "image/svg+xml" },
      { url: PWA_ICONS.favicon32, sizes: "32x32", type: "image/png" },
      { url: PWA_ICONS.favicon16, sizes: "16x16", type: "image/png" },
    ],
    apple: { url: PWA_ICONS.apple, sizes: "180x180" },
  },
  // Startbilder nur in den App-Layouts ((auth), (app), (plattform) – Letzteres übernimmt das (app)-Layout) – siehe src/lib/pwa/app-meta.ts
  appleWebApp: appleWebApp(false),
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Android/Chrome: die Bildschirmtastatur verkleinert das Layout (statt Inhalte zu überdecken) – zusammen mit der
  // ausgeblendeten unteren Leiste (src/components/app-nav.tsx) bleibt das fokussierte Feld samt Umgebung sichtbar.
  // iOS Safari ignoriert den Wert und verschiebt ohnehin nur den sichtbaren Ausschnitt.
  interactiveWidget: "resizes-content",
  // Farbe der Kopfzeile (--surface): Statusleiste der installierten App bzw. Browserleiste. Der Hell/Dunkel-Umschalter
  // überschreibt sie zur Laufzeit (themeScript), wenn die Wahl von der Systemeinstellung abweicht.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: PWA_COLORS.themeLight },
    { media: "(prefers-color-scheme: dark)", color: PWA_COLORS.themeDark },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="de" suppressHydrationWarning className="h-full antialiased">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
