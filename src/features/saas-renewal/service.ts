import "server-only";
import { MIN_DONATION_AMOUNT } from "@/lib/donation/constants";
import { getPlatformSettings } from "@/features/platform-settings/service";
import { extendTenantSubscription, logSaasTransaction } from "@/features/tenants/service";
import { isTenantOnFreePackage } from "@/features/tenants/saas-access";
import { getDuitkuClient } from "@/lib/integrations/duitku";
import { isDuitkuPaymentMethodCode } from "@/lib/integrations/duitku/payment-methods";
import { resolveDuitkuReturnUrl } from "@/lib/integrations/duitku/urls";
import { db } from "@/lib/db";
import { paymentGatewayLogs } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { newId } from "@/lib/utils";
import { eq } from "drizzle-orm";

const log = createLogger("saas-renewal");
const REN_APPLIED_SUFFIX = ":applied";

function parseRenReference(referenceId: string): { tenantId: string; days: number } | null {
  const raw = referenceId.endsWith(REN_APPLIED_SUFFIX)
    ? referenceId.slice(0, -REN_APPLIED_SUFFIX.length)
    : referenceId;
  const match = raw.match(/^REN:([^:]+):(\d+)$/);
  if (!match) return null;
  const days = Number(match[2]);
  if (!Number.isFinite(days) || days <= 0) return null;
  return { tenantId: match[1]!, days };
}

export async function getFreeRenewalSettings() {
  const settings = await getPlatformSettings();
  return {
    extensionDays: settings.freeRenewalExtensionDays ?? 30,
  };
}

export function isPlatformDonationConfigured(): boolean {
  return (
    process.env.DUITKU_DRIVER === "real" &&
    !!process.env.DUITKU_MERCHANT_CODE?.trim() &&
    !!process.env.DUITKU_API_KEY?.trim() &&
    !!process.env.DUITKU_CALLBACK_URL?.trim()
  );
}

export async function createFreePackageRenewal(input: {
  tenantId: string;
  userId: string;
  userName: string;
  amount: number;
  paymentMethod: string;
  returnTo?: string;
}): Promise<{ paymentUrl: string } | { ok: true }> {
  if (!(await isTenantOnFreePackage(input.tenantId))) {
    throw new Error("Perpanjang via donasi hanya untuk paket Free.");
  }

  if (!Number.isInteger(input.amount) || input.amount < MIN_DONATION_AMOUNT) {
    throw new Error(
      `Nominal donasi minimal Rp ${MIN_DONATION_AMOUNT.toLocaleString("id-ID")}.`
    );
  }
  if (!isDuitkuPaymentMethodCode(input.paymentMethod)) {
    throw new Error("Metode pembayaran Duitku tidak valid.");
  }

  const { extensionDays } = await getFreeRenewalSettings();
  if (!Number.isFinite(extensionDays) || extensionDays <= 0) {
    throw new Error("Pengaturan hari perpanjang belum valid. Hubungi administrator platform.");
  }

  const renewalId = newId("ren");
  const orderId = `REN-${renewalId}`;
  const referenceId = `REN:${input.tenantId}:${extensionDays}`;

  const duitku = getDuitkuClient();
  const callbackUrl = process.env.DUITKU_CALLBACK_URL ?? "";
  const baseReturn = resolveDuitkuReturnUrl(callbackUrl);
  const returnUrl =
    input.returnTo && baseReturn
      ? `${baseReturn}${baseReturn.includes("?") ? "&" : "?"}returnTo=${encodeURIComponent(input.returnTo)}`
      : undefined;

  const trx = await duitku.createTransaction({
    orderId,
    amount: input.amount,
    productName: `Perpanjang paket Free (${extensionDays} hari)`,
    customerName: input.userName,
    paymentMethod: input.paymentMethod,
    returnUrl,
  });

  if (process.env.DUITKU_DRIVER === "real") {
    await logSaasTransaction({
      tenantId: input.tenantId,
      referenceId,
      orderId,
      status: "pending",
      amount: input.amount,
      paymentMethod: input.paymentMethod,
    });
    return { paymentUrl: trx.paymentUrl };
  }

  await logSaasTransaction({
    tenantId: input.tenantId,
    referenceId,
    orderId,
    status: "pending",
    amount: input.amount,
    paymentMethod: input.paymentMethod,
  });
  const paid = duitku.simulatePaid(orderId, input.amount);
  await finalizeFreePackageRenewal(orderId, paid.paymentMethod);
  return { ok: true };
}

export async function finalizeFreePackageRenewal(
  orderId: string,
  paymentMethod?: string
): Promise<boolean> {
  if (!orderId.startsWith("REN-")) return false;

  const pgl = await db.query.paymentGatewayLogs.findFirst({
    where: eq(paymentGatewayLogs.duitkuOrderId, orderId),
  });
  if (!pgl) return false;

  if (pgl.referenceId.endsWith(REN_APPLIED_SUFFIX)) return true;
  if (pgl.status === "failed") return false;

  const parsed = parseRenReference(pgl.referenceId);
  if (!parsed) {
    log.error(`Reference REN tidak valid: ${pgl.referenceId}`);
    return false;
  }

  await extendTenantSubscription(parsed.tenantId, { days: parsed.days });
  await db
    .update(paymentGatewayLogs)
    .set({
      status: "success",
      referenceId: `${pgl.referenceId}${REN_APPLIED_SUFFIX}`,
      paymentMethod: paymentMethod ?? pgl.paymentMethod,
    })
    .where(eq(paymentGatewayLogs.id, pgl.id));

  log.info(
    `Perpanjang Free sukses ${orderId} tenant ${parsed.tenantId} +${parsed.days} hari`
  );
  return true;
}

export async function confirmFreeRenewalFromReturn(
  orderId: string,
  resultCode: string | undefined,
  paymentMethod?: string
): Promise<boolean> {
  if (resultCode !== "00" || !orderId.startsWith("REN-")) return false;
  return finalizeFreePackageRenewal(orderId, paymentMethod || "Duitku");
}
