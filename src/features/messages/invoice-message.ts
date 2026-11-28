import "server-only";
import {
  buildPelangganContext,
  buildTagihanCronContext,
  formatTunggakanLabel,
} from "@/features/messages/context";
import { renderTemplate } from "@/features/messages/render";
import { getTemplateBody } from "@/features/messages/templates";
import type { TenantTemplateKey } from "@/features/messages/types";
import { tagihanBalance } from "@/features/billing/tagihan-balance";
import { formatDate, formatRupiah, formatTime } from "@/lib/utils";
import { formatTagihanPeriode } from "@/features/billing/format-periode";

export type InvoiceCronKind =
  | "new"
  | "pre_due"
  | "overdue"
  | "dunning_2"
  | "dunning_final";

const KIND_TO_KEY: Record<InvoiceCronKind, TenantTemplateKey> = {
  new: "invoice_new",
  pre_due: "invoice_pre_due",
  overdue: "invoice_overdue",
  dunning_2: "invoice_dunning_2",
  dunning_final: "invoice_dunning_final",
};

export async function formatInvoiceMessageFromTemplate(
  tenantId: string,
  pelangganId: string,
  parts: {
    periode: string;
    amount: number;
    amountPaid?: number;
    dueDate: Date;
    kind: InvoiceCronKind;
    payUrl: string;
    daysPastDue?: number;
  }
): Promise<string> {
  const key = KIND_TO_KEY[parts.kind];
  const body = await getTemplateBody("tenant", key, tenantId);
  const vars = await buildTagihanCronContext(tenantId, pelangganId, {
    periode: parts.periode,
    amount: parts.amount,
    dueDate: parts.dueDate,
  });
  const balance = tagihanBalance({ amount: parts.amount, amountPaid: parts.amountPaid ?? 0 });
  return renderTemplate(body, {
    ...vars,
    link_bayar: parts.payUrl,
    sisa_tagihan: formatRupiah(balance),
    sisa_hari: String(parts.daysPastDue ?? 0),
  });
}

export async function formatPaymentSuccessMessageFromTemplate(
  tenantId: string,
  pelangganId: string,
  parts: {
    noNota?: string;
    receiptId?: string;
    amount: number;
    paidAt: Date;
    paidItems: {
      periode: string;
      amount: number;
      discountAmount?: number;
      isArrears: boolean;
    }[];
  }
): Promise<string> {
  const body = await getTemplateBody("tenant", "payment_success", tenantId);
  const vars = await buildPelangganContext(tenantId, pelangganId);
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? "";
  const noteUrl = parts.receiptId
    ? `${baseUrl}/portal/nota/${parts.receiptId}`
    : baseUrl
      ? `${baseUrl}/portal/tagihan`
      : "/portal/tagihan";
  const periods = [...new Set(parts.paidItems.map((item) => item.periode))];
  const arrearsPaid = parts.paidItems
    .filter((item) => item.isArrears)
    .map(({ periode, amount }) => ({ periode, amount }));

  return renderTemplate(body, {
    ...vars,
    tagihan: periods.length ? periods.map(formatTagihanPeriode).join(", ") : "-",
    tunggakan: arrearsPaid.length ? formatTunggakanLabel(arrearsPaid) : "Tidak ada",
    jumlah_tagihan: formatRupiah(parts.amount),
    diskon: formatRupiah(
      parts.paidItems.reduce((sum, item) => sum + (item.discountAmount ?? 0), 0)
    ),
    link_nota: noteUrl,
    no_invoice: parts.noNota ?? vars.no_invoice,
    tanggal_pembayaran: formatDate(parts.paidAt),
    jam_pembayaran: formatTime(parts.paidAt),
  });
}

export async function formatSaasReminderFromTemplate(
  tenantId: string,
  key: "saas_reminder_7d" | "saas_reminder_1d"
): Promise<string> {
  const { buildTenantOwnerContext } = await import("@/features/messages/context");
  const body = await getTemplateBody("platform", key);
  const vars = await buildTenantOwnerContext(tenantId);
  return renderTemplate(body, vars);
}
