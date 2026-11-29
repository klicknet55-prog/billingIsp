"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { changeSubscriptionPackageAction } from "@/features/tenants/actions";
import {
  DUITKU_PAYMENT_METHODS,
  type DuitkuPaymentMethodCode,
} from "@/lib/integrations/duitku/payment-methods";
import { formatRupiah } from "@/lib/utils";

interface PackageOption {
  id: string;
  nama: string;
  hargaBulanan: number;
  diskonTahunanPersen: number;
}
type BillingPeriod = "monthly" | "yearly";

function packageAmount(pkg: PackageOption, billingPeriod: BillingPeriod) {
  if (pkg.hargaBulanan <= 0 || billingPeriod === "monthly") return pkg.hargaBulanan;
  return Math.round((pkg.hargaBulanan * 12 * (100 - pkg.diskonTahunanPersen)) / 100);
}

export function UpgradePackageDialog({
  packages,
  currentPackageId,
  currentBillingPeriod,
  currentPackagePrice,
  defaultPaymentMethod,
  showPaymentMethodSelector,
}: {
  packages: PackageOption[];
  currentPackageId?: string;
  currentBillingPeriod?: BillingPeriod;
  currentPackagePrice?: number;
  defaultPaymentMethod: DuitkuPaymentMethodCode;
  showPaymentMethodSelector: boolean;
}) {
  const [packageId, setPackageId] = useState(currentPackageId ?? packages[0]?.id ?? "");
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>(currentBillingPeriod ?? "monthly");
  const selected = useMemo(() => packages.find((p) => p.id === packageId), [packages, packageId]);
  const selectedIsFree = !!selected && selected.hargaBulanan <= 0;
  const effectiveBillingPeriod = selectedIsFree ? "monthly" : billingPeriod;
  const amount = selected ? packageAmount(selected, effectiveBillingPeriod) : 0;
  const sameAsCurrent =
    !!currentPackageId &&
    currentPackageId === packageId &&
    selectedIsFree;
  const isDowngrade = (pkg: PackageOption) =>
    currentPackagePrice !== undefined && pkg.hargaBulanan < currentPackagePrice;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="packageId">Pilih Paket atau Perpanjang Paket Saat Ini</Label>
        <Select
          id="packageId"
          name="packageId"
          value={packageId}
          onChange={(e) => {
            const nextPackageId = e.target.value;
            setPackageId(nextPackageId);
            const nextPackage = packages.find((pkg) => pkg.id === nextPackageId);
            if (nextPackage && nextPackage.hargaBulanan <= 0) setBillingPeriod("monthly");
          }}
          required
        >
          {packages.map((pkg) => (
            <option key={pkg.id} value={pkg.id} disabled={isDowngrade(pkg)}>
              {pkg.nama} - {formatRupiah(pkg.hargaBulanan)}/bulan
              {isDowngrade(pkg) ? " (downgrade tidak tersedia)" : ""}
            </option>
          ))}
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="billingPeriod">Periode tagihan</Label>
        <Select
          id="billingPeriod"
          name="billingPeriod"
          value={effectiveBillingPeriod}
          onChange={(e) => setBillingPeriod(e.target.value === "yearly" ? "yearly" : "monthly")}
          required
        >
          <option value="monthly">Per bulan</option>
          <option value="yearly" disabled={selectedIsFree}>
            Per tahun
            {selected?.diskonTahunanPersen ? ` - diskon ${selected.diskonTahunanPersen}%` : ""}
          </option>
        </Select>
        {selectedIsFree && (
          <p className="text-xs text-muted-foreground">Khusus paket Free hanya berlaku 1 bulan.</p>
        )}
      </div>

      <Dialog
        trigger={
          <Button type="button" disabled={!selected || sameAsCurrent || isDowngrade(selected)}>
            Konfirmasi
          </Button>
        }
        title="Konfirmasi Paket Langganan"
        description="Upgrade atau perpanjangan akan diproses setelah pembayaran berhasil."
      >
        {(close) => (
          <form action={changeSubscriptionPackageAction} className="space-y-4">
            <input type="hidden" name="returnTo" value="/dashboard/langganan" />
            <input type="hidden" name="packageId" value={packageId} />
            <input type="hidden" name="billingPeriod" value={effectiveBillingPeriod} />
            {showPaymentMethodSelector && (
              <div className="space-y-2">
                <Label htmlFor="subscription-payment-method">Metode pembayaran</Label>
                <Select
                  id="subscription-payment-method"
                  name="paymentMethod"
                  defaultValue={defaultPaymentMethod}
                  required
                >
                  {DUITKU_PAYMENT_METHODS.map((method) => (
                    <option key={method.code} value={method.code}>
                      {method.name}
                    </option>
                  ))}
                </Select>
                <p className="text-xs text-muted-foreground">
                  Ketersediaan metode bergantung pada channel aktif di akun Duitku platform.
                </p>
              </div>
            )}
            <div className="rounded-md border bg-muted/30 p-3 text-sm">
              <div className="font-medium">{selected?.nama ?? "-"}</div>
              <div className="text-muted-foreground">
                Tagihan: {selected ? formatRupiah(amount) : "-"} /{" "}
                {effectiveBillingPeriod === "yearly" ? "tahun" : "bulan"}
              </div>
              {selected?.id === currentPackageId && !selectedIsFree && (
                <div className="text-muted-foreground">
                  Jika langganan masih aktif, durasi perpanjangan ditambahkan setelah tanggal akhir saat ini.
                </div>
              )}
              {selectedIsFree && (
                <div className="text-muted-foreground">Khusus paket Free hanya berlaku 1 bulan.</div>
              )}
              {selected && effectiveBillingPeriod === "yearly" && selected.diskonTahunanPersen > 0 && (
                <div className="text-primary">
                  Diskon tahunan {selected.diskonTahunanPersen}% dari total harga bulanan.
                </div>
              )}
              {selected && effectiveBillingPeriod === "yearly" && (
                <div className="text-xs text-muted-foreground">
                  Harga normal: {formatRupiah(selected.hargaBulanan * 12)}
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>
                Batal
              </Button>
              <Button type="submit">
                Bayar & {selected?.id === currentPackageId ? "Perpanjang" : "Upgrade"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
      {sameAsCurrent && (
        <p className="text-xs text-muted-foreground">
          Paket Free tidak dapat diperpanjang dari sini. Gunakan opsi perpanjangan via donasi.
        </p>
      )}
      {selected && isDowngrade(selected) && (
        <p className="text-xs text-muted-foreground">
          Downgrade ke paket dengan harga bulanan lebih rendah tidak tersedia.
        </p>
      )}
    </div>
  );
}
