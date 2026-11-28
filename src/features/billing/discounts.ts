import { startOfDayInAppTz } from "@/lib/app-timezone";

export type DiscountType = "nominal" | "persen";

export function isDiscountEligibleTagihan(
  tagihan: { status: string; dueDate: Date },
  now: Date = new Date()
): boolean {
  return (
    tagihan.status !== "tunggakan" &&
    startOfDayInAppTz(tagihan.dueDate).getTime() >= startOfDayInAppTz(now).getTime()
  );
}

export function calculateDiscount(
  amount: number,
  type: DiscountType,
  value: number
): number {
  const base = Math.max(0, Math.floor(amount));
  const discountValue = Math.max(0, Math.floor(value));
  const requested =
    type === "persen"
      ? Math.round((base * Math.min(discountValue, 100)) / 100)
      : discountValue;
  return Math.min(base, requested);
}

export function amountAfterDiscount(
  amount: number,
  type: DiscountType,
  value: number
): number {
  const base = Math.max(0, Math.floor(amount));
  return base - calculateDiscount(base, type, value);
}

export function resolveTagihanRegularDiscount(
  recordedDiscount: number,
  billAmount: number,
  packageAmount: number,
  type: DiscountType,
  value: number
): number {
  if (recordedDiscount > 0) return recordedDiscount;
  const expectedDiscount = calculateDiscount(packageAmount, type, value);
  return packageAmount - expectedDiscount === billAmount ? expectedDiscount : 0;
}

export function allocateDiscountPortion(
  discountAmount: number,
  billAmount: number,
  paidBefore: number,
  paymentAmount: number
): number {
  const billTotal = Math.max(0, Math.floor(billAmount));
  if (billTotal === 0) return 0;

  const discountTotal = Math.max(0, Math.floor(discountAmount));
  const paidPreviously = Math.min(billTotal, Math.max(0, Math.floor(paidBefore)));
  const paidAfter = Math.min(
    billTotal,
    paidPreviously + Math.max(0, Math.floor(paymentAmount))
  );
  const allocatedBefore = Math.round((discountTotal * paidPreviously) / billTotal);
  const allocatedAfter = Math.round((discountTotal * paidAfter) / billTotal);
  return allocatedAfter - allocatedBefore;
}
