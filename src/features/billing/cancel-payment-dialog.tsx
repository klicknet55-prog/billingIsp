"use client";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cancelRecordedPaymentAction } from "@/features/billing/actions";

export function CancelPaymentDialog({
  receiptId,
  noNota,
  pelangganId,
}: {
  receiptId: string;
  noNota: string;
  pelangganId: string;
}) {
  return (
    <Dialog
      trigger={
        <Button type="button" size="sm" variant="destructive">
          Batalkan
        </Button>
      }
      title="Batalkan pembayaran"
      description={`Nota ${noNota} beserta semua alokasi tagihannya akan dibatalkan.`}
    >
      <form action={cancelRecordedPaymentAction} className="space-y-4">
        <input type="hidden" name="receiptId" value={receiptId} />
        <input type="hidden" name="pelangganId" value={pelangganId} />
        <div className="space-y-2">
          <Label htmlFor={`cancellation-reason-${receiptId}`}>Alasan pembatalan</Label>
          <Textarea
            id={`cancellation-reason-${receiptId}`}
            name="reason"
            minLength={5}
            maxLength={500}
            required
            placeholder="Contoh: penagih salah memilih pelanggan."
          />
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="destructive">
            Konfirmasi pembatalan
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
