"use client";

import { useRef, useState, useTransition } from "react";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { payTagihanPortalAction } from "@/features/billing/actions";
import { TagihanPayCards } from "@/features/billing/tagihan-pay-cards";
import { DUITKU_PAYMENT_METHODS, type DuitkuPaymentMethodCode } from "@/lib/integrations/duitku/payment-methods";

export function PortalPayPanel({
  bulanIniAmount,
  tunggakanTotal,
  gatewayDiscountAmount = 0,
  hasBulanIni,
  hasTunggakan,
  onlinePayEnabled = true,
  showPaymentMethodSelector = false,
  defaultPaymentMethod = DUITKU_PAYMENT_METHODS[0].code,
}: {
  bulanIniAmount: number;
  tunggakanTotal: number;
  gatewayDiscountAmount?: number;
  hasBulanIni: boolean;
  hasTunggakan: boolean;
  onlinePayEnabled?: boolean;
  showPaymentMethodSelector?: boolean;
  defaultPaymentMethod?: DuitkuPaymentMethodCode;
}) {
  const [pending, startTransition] = useTransition();
  const idempotencyRef = useRef(crypto.randomUUID());
  const [paymentMethod, setPaymentMethod] = useState<DuitkuPaymentMethodCode>(
    defaultPaymentMethod
  );

  function pay(selection: "bulan_ini" | "tunggakan" | "keduanya") {
    if (pending) return;
    const fd = new FormData();
    fd.set("selection", selection);
    fd.set("metode", paymentMethod);
    fd.set("paymentMethod", paymentMethod);
    fd.set("idempotencyKey", idempotencyRef.current);
    startTransition(async () => {
      try {
        await payTagihanPortalAction(fd);
      } catch {
        idempotencyRef.current = crypto.randomUUID();
      }
    });
  }

  return (
    <div className="space-y-3">
      {onlinePayEnabled && showPaymentMethodSelector && (
        <div className="max-w-sm space-y-2">
          <Label htmlFor="duitku-payment-method">Metode pembayaran</Label>
          <Select
            id="duitku-payment-method"
            value={paymentMethod}
            onChange={(event) =>
              setPaymentMethod(event.target.value as DuitkuPaymentMethodCode)
            }
          >
            {DUITKU_PAYMENT_METHODS.map((method) => (
              <option key={method.code} value={method.code}>
                {method.name}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground">
            Metode yang berhasil diproses bergantung pada channel aktif di akun Duitku ISP.
          </p>
        </div>
      )}
      <TagihanPayCards
        bulanIniAmount={bulanIniAmount}
        tunggakanTotal={tunggakanTotal}
        gatewayDiscountAmount={gatewayDiscountAmount}
        hasBulanIni={hasBulanIni}
        hasTunggakan={hasTunggakan}
        pending={pending}
        onlinePayEnabled={onlinePayEnabled}
        onPay={pay}
      />
    </div>
  );
}
