export const DUITKU_PAYMENT_METHODS = [
  { code: "SQ", name: "NUSAPAY QRIS" },
  { code: "SP", name: "QRIS Shopee Pay" },
  { code: "SA", name: "Shopee Pay" },
  { code: "DA", name: "DANA" },
  { code: "OV", name: "OVO" },
  { code: "BR", name: "BRIVA" },
  { code: "M2", name: "Mandiri" },
  { code: "VA", name: "Maybank" },
  { code: "I1", name: "BNI" },
  { code: "B1", name: "CIMB Niaga" },
  { code: "BT", name: "Permata Bank" },
  { code: "NQ", name: "QRIS Nobu" }
] as const;

export type DuitkuPaymentMethodCode = (typeof DUITKU_PAYMENT_METHODS)[number]["code"];

export function isDuitkuPaymentMethodCode(value: unknown): value is DuitkuPaymentMethodCode {
  return (
    typeof value === "string" &&
    DUITKU_PAYMENT_METHODS.some((method) => method.code === value)
  );
}

export function formatDuitkuPaymentMethodForReceipt(value: string): string {
  const method = DUITKU_PAYMENT_METHODS.find((item) => item.code === value);
  return method ? `Via online ${method.name}` : value;
}

export function resolveDuitkuPaymentMethodCode(
  value: unknown,
  fallback: string
): DuitkuPaymentMethodCode {
  if (isDuitkuPaymentMethodCode(value)) return value;
  if (isDuitkuPaymentMethodCode(fallback)) return fallback;
  return DUITKU_PAYMENT_METHODS[0].code;
}
