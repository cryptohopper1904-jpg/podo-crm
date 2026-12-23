import Link from "next/link";
import { LogoutForm } from "@/components/pwa/logout-form";
import { LogOut, Settings, SlidersHorizontal, Sparkles } from "lucide-react";
import { AccessBanner } from "@/components/access-banner";
import { cookies, headers } from "next/headers";
import { BottomNav } from "@/components/app-nav";
import { Sidebar } from "@/components/sidebar";
import { NAV_COOKIE, showSettings } from "@/lib/nav";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { LoginChangelog } from "@/components/login-changelog";
import { getAuth, getSession, requireAuth } from "@/lib/auth/session";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import { pendingInvites } from "@/server/invites";
import { navAllowed, navBadges } from "@/server/nav";
import { currentViewLevel } from "@/server/view-level";
import { OrgSwitcher } from "@/components/org-switcher";
import { PatientSearch } from "@/components/patient-search";
import { loadSwitcherModel } from "@/server/org-switcher";
import type { SwitcherModel } from "@/lib/org-switcher";
import { logoutAction } from "../(auth)/actions";
import { assertPatientRouteExists } from "@/server/patient-route";
import { readonlyDeletionNotice } from "@/server/readonly-expiry";
import type { Metadata } from "next";
import { appLayoutMetadata } from "@/lib/pwa/app-meta";
import { PwaClient } from "@/components/pwa/pwa-client";
import { InstallBanner } from "@/components/pwa/install-banner";
import { AccountMenu } from "@/components/account-menu";
import { VIEW_LEVEL_LABELS, type ViewLevel } from "@/lib/view-level";

/** iOS-Startbildschirme der installierten App (src/lib/pwa/startup-images.ts) */
export const metadata: Metadata = appLayoutMetadata();

/**
 * Kopfzeile: in der installierten App (viewport-fit=cover) Abstand zu Statusleiste/Notch und im Querformat zu den
 * seitlichen Aussparungen des iPhones (env(safe-area-inset-*), sonst 0).
 */
const headerCls =
  "no-print sticky top-0 z-20 flex min-h-[calc(4rem+env(safe-area-inset-top))] min-w-0 items-center gap-2 sm:gap-3 border-b border-border bg-surface/90 pt-[env(safe-area-inset-top)] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] backdrop-blur lg:pr-[max(2rem,env(safe-area-inset-right))] lg:pl-8";

/** Dauerhafter Zugang zu den Neuigkeiten (Popup „Neu in PodoHero“ erscheint einmal je Anmeldung) */
function NewsLink() {
  return (
    <Link href="/neuigkeiten" aria-label="Neuigkeiten" title="Neuigkeiten" className="inline-flex size-11 items-center justify-center rounded-xl border border-border bg-surface hover:bg-surface-2">
      <Sparkles size={19} aria-hidden />
    </Link>
  );
}

const logoutBtnCls = "inline-flex size-11 items-center justify-center rounded-xl border border-border bg-surface hover:bg-surface-2";
/** Zeile im Konto-Menü (Handy/Tablet) */
const menuItemCls = "flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium hover:bg-surface-2";

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");

/**
 * Konto-Menü unter lg (Handy, Tablet hochkant): ersetzt Praxis-Umschalter, Neuigkeiten, Hell/Dunkel und Abmelden in
 * der Kopfzeile – so bleibt sie auch auf 320 px einzeilig (Logo · Suche · Konto). Ab lg stehen die Knöpfe einzeln da.
 */
function HeaderAccountMenu({ name, meta, switcher, level, settings = false, className = "" }: { name: string; meta: string; switcher: SwitcherModel | null; level?: ViewLevel; settings?: boolean; className?: string }) {
  return (
    <AccountMenu initials={initialsOf(name)} name={name} meta={meta} className={className}>
      {switcher ? <OrgSwitcher model={switcher} variant="menu" /> : null}
      <Link href="/neuigkeiten" className={menuItemCls}>
        <Sparkles size={19} aria-hidden /> Neuigkeiten
      </Link>
      {settings ? (
        <Link href="/einstellungen" className={menuItemCls}>
          <Settings size={19} aria-hidden /> Einstellungen
        </Link>
      ) : null}
      {level ? (
        <Link href="/einstellungen/ansicht" className={menuItemCls}>
          <SlidersHorizontal size={19} aria-hidden /> Ansicht: {VIEW_LEVEL_LABELS[level]}
        </Link>
      ) : null}
      <ThemeToggle labelled className={menuItemCls} />
      <LogoutForm action={logoutAction} className="mt-1.5 border-t border-border pt-1.5">
        <button type="submit" className={`${menuItemCls} text-danger`}>
          <LogOut size={19} aria-hidden /> Abmelden
        </button>
      </LogoutForm>
    </AccountMenu>
  );
}

/**
 * Plattform-Admin OHNE Praxis-Mitgliedschaft (z. B. per BOOTSTRAP_ADMIN_* angelegt): schlanke Hülle nur für
 * die Plattform-Konsole. Alle anderen Seiten prüfen selbst requireAuth() und leiten mangels Praxis zum Login,
 * das wiederum zur Konsole bzw. zur 2FA-Einrichtung weiterleitet. Die Konsole verlangt aktive 2FA.
 */
function PlatformOnlyShell({ name, totpEnabled, switcher, children }: { name: string; totpEnabled: boolean; switcher: SwitcherModel | null; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className={headerCls}>
        <Link href="/plattform" aria-label="PodoHero – Plattform-Konsole" className="min-w-0 shrink"><Logo /></Link>
        <span className="hidden text-sm text-muted sm:inline">Plattform-Konsole · {name}</span>
        {totpEnabled ? <Link href="/plattform/vertrieb" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary">Vertrieb</Link> : null}
        <div className="ml-auto hidden items-center gap-2 lg:flex">
          {switcher?.show ? <OrgSwitcher model={{ ...switcher, platformLink: false }} /> : null}
          <NewsLink />
          <ThemeToggle />
          <LogoutForm action={logoutAction}>
            <button type="submit" aria-label="Abmelden" title="Abmelden" className={logoutBtnCls}>
              <LogOut size={19} aria-hidden />
            </button>
          </LogoutForm>
        </div>
        <HeaderAccountMenu name={name} meta="Plattform-Konsole" switcher={switcher?.show ? { ...switcher, platformLink: false } : null} className="ml-auto lg:hidden" />
      </header>
      <main id="inhalt" tabIndex={-1} className="flex-1 pt-6 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(2.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] focus:outline-none lg:px-8">
        {totpEnabled ? children : (
          <div className="mx-auto max-w-xl rounded-[var(--radius-card)] border border-border bg-surface p-6">
            <h1 className="font-display text-2xl font-semibold">Zwei-Faktor-Anmeldung erforderlich</h1>
            <p className="mt-2 text-sm text-muted">Die Plattform-Konsole ist nur mit aktiver Zwei-Faktor-Anmeldung zugänglich.</p>
            <Link href="/login/2fa-einrichten" className="mt-4 inline-block font-semibold text-primary">Jetzt einrichten</Link>
          </div>
        )}
      </main>
      {totpEnabled ? <LoginChangelog /> : null}
    </div>
  );
}

export default async function AppLayout({ children }: LayoutProps<"/">) {
  if (!(await getAuth())) {
    const row = await getSession();
    if (row?.session.verified && !row.session.organizationId && row.user.isPlatformAdmin) {
      const switcher = row.user.totpEnabled
        ? await loadSwitcherModel({ userId: row.user.id, currentOrgId: null, isPlatformAdmin: true, totpEnabled: true, support: false })
        : null;
      return <PlatformOnlyShell name={row.user.name} totpEnabled={row.user.totpEnabled} switcher={switcher}>{children}</PlatformOnlyShell>;
    }
  }
  const auth = await requireAuth();
  // Unbekannte Akte → echte 404 vor der Suspense-Grenze aus ./loading.tsx (Begründung in src/server/patient-route.ts)
  await assertPatientRouteExists(auth, (await headers()).get("x-podo-path"));
  const allowed = navAllowed(auth); // Rechte + Praxis-Schalter (src/server/nav.ts)
  // Nur-Lesen-Modus nach Vertragsende: voraussichtlicher Löschtermin in der Hinweisleiste (AGB § 9 Nr. 2)
  const expiry = auth.access.mode === "readonly" && !auth.support ? await readonlyDeletionNotice(auth.organization.id) : null;

  const switcher = await loadSwitcherModel({
    userId: auth.user.id,
    currentOrgId: auth.organization.id,
    isPlatformAdmin: auth.user.isPlatformAdmin,
    totpEnabled: auth.user.totpEnabled,
    support: !!auth.support,
  });

  // offene Einladungen in weitere Praxen (müssen ausdrücklich bestätigt werden, src/server/invites.ts)
  const openInvites = auth.support ? 0 : (await pendingInvites(auth.user.id)).length;
  const badges = await navBadges(auth);
  const level = await currentViewLevel(); // persönliche Ansicht (src/lib/view-level.ts)

  const navCollapsed = (await cookies()).get(NAV_COOKIE)?.value === "collapsed";

  return (
    <div data-app-shell className="flex min-h-screen">
      {/* Sprunglink: sonst liegen Seitenleiste und Kopfzeile (rund 30 Tab-Stopps) vor dem Inhalt (WCAG 2.4.1) */}
      <a href="#inhalt" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-3 focus:font-semibold focus:shadow-lg">
        Zum Inhalt springen
      </a>
      <Sidebar
        initialCollapsed={navCollapsed}
        allowed={allowed}
        badges={badges}
        userName={auth.user.name}
        userMeta={`${ROLE_LABELS[auth.role]} · ${auth.organization.name}`}
        level={level}
        canChangeView={!auth.support}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header data-app-header className={headerCls}>
          <Link href="/heute" aria-label="PodoHero – Heute" className="min-w-0 shrink lg:hidden">
            <Logo />
          </Link>
          {auth.can("patients.read") ? <PatientSearch /> : null}
          {/* ab lg einzelne Knöpfe; darunter Konto-Menü (Kopfzeile bleibt auch auf 320 px einzeilig) */}
          <div className={`hidden items-center gap-2 lg:flex ${auth.can("patients.read") ? "" : "ml-auto"}`}>
            <OrgSwitcher model={switcher} />
            <NewsLink />
            <ThemeToggle />
            <LogoutForm action={logoutAction}>
              <button type="submit" aria-label="Abmelden" title="Abmelden" className={logoutBtnCls}>
                <LogOut size={19} aria-hidden />
              </button>
            </LogoutForm>
          </div>
          <HeaderAccountMenu
            name={auth.user.name}
            meta={`${ROLE_LABELS[auth.role]} · ${auth.organization.name}`}
            switcher={switcher.show || switcher.platformLink ? switcher : null}
            level={auth.support ? undefined : level}
            settings={showSettings(allowed, !auth.support)}
            className={`lg:hidden ${auth.can("patients.read") ? "" : "ml-auto"}`}
          />
        </header>
        <AccessBanner auth={auth} deletionAt={expiry?.deletionAt ?? null} />
        {openInvites > 0 ? (
          <p role="status" className="bg-info-soft px-4 py-2 text-sm text-info-soft-text lg:px-8">
            {openInvites === 1 ? "Eine weitere Praxis möchte dich in ihr Team aufnehmen." : `${openInvites} Praxen möchten dich in ihr Team aufnehmen.`}{" "}
            <Link href="/login/einladungen" className="font-semibold underline underline-offset-2">Einladung ansehen</Link>
          </p>
        ) : null}
        {auth.support ? null : <InstallBanner />}
        {/* unten Platz für die feste Leiste (BottomNav) samt Home-Indikator des iPhones */}
        <main id="inhalt" tabIndex={-1} data-app-main className="flex-1 pt-6 pr-[max(1rem,env(safe-area-inset-right))] pb-[calc(7rem+env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] focus:outline-none lg:px-8 lg:pb-10">{children}</main>
      </div>
      <BottomNav allowed={allowed} level={level} badges={badges} personal={!auth.support} />
      {auth.support ? null : <LoginChangelog />}
      <PwaClient />
    </div>
  );
}
