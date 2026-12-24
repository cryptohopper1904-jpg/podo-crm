import Link from "next/link";
import { PatientPicker } from "@/components/patient-search";
import { PracticeDataNotice } from "@/components/practice-data-notice";
import { Card, PageHeader } from "@/components/ui";
import { requireAuth } from "@/lib/auth/session";
import { berlinDateIso } from "@/lib/format";
import { externalRegisterEnabled } from "@/server/kasse";
import { voucherBuyer } from "@/server/vouchers";
import { VoucherForm } from "../voucher-form";

export const metadata = { title: "Neuer Gutschein" };

export default async function NewVoucherPage(props: PageProps<"/gutscheine/neu">) {
  const auth = await requireAuth("invoices.write");
  const { person } = await props.searchParams;
  const [buyer, externalRegister] = await Promise.all([voucherBuyer(auth, typeof person === "string" ? person : null), externalRegisterEnabled(auth)]);
  return (
    <div className="max-w-4xl">
      <PageHeader title="Neuer Gutschein" subtitle="Der Code wird fortlaufend vergeben (G2026-0001 …)" />
      <PracticeDataNotice auth={auth} />
      <Card className="mb-6">
        {buyer ? (
          <p className="text-sm">
            Käufer:in: <span className="font-semibold">{buyer.name}</span>{" "}
            <Link href="/gutscheine/neu" className="ml-2 font-semibold text-primary">ohne Person</Link>
          </p>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">Käufer:in auf dem Beleg (optional – nötig beim Einzweck-Gutschein über 250 €). Bitte zuerst auswählen, danach das Formular ausfüllen.</p>
            <PatientPicker hrefPrefix="/gutscheine/neu?person=" label="Käufer:in suchen" />
          </>
        )}
      </Card>
      <VoucherForm today={berlinDateIso()} smallBusiness={auth.organization.smallBusiness} externalRegister={externalRegister} buyer={buyer} canGift={auth.role === "owner" && !auth.support} />
    </div>
  );
}
