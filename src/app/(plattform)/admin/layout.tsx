import { requirePlatformAdmin } from "@/server/platform";
import { AdminTabs } from "./admin-tabs";

/** Backend des Betreibers: nur Plattform-Admin mit aktiver 2FA (sonst 404). Jede Seite und Action prüft zusätzlich selbst. */
export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  await requirePlatformAdmin();
  return (
    <>
      <AdminTabs />
      {children}
    </>
  );
}
