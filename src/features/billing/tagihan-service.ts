import "server-only";
import { aliasedTable, and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  invoices,
  paketInternet,
  pelanggan,
  receiptTagihanLinks,
  tagihan,
  tenants,
  users,
} from "@/lib/db/schema";
import { canCancelRecordedPayment } from "@/features/billing/payment-cancellation";
import {
  addMonths,
  isPastDue,
  resolveActiveBillingPeriod,
  startOfDay,
} from "@/features/jobs/due-date";
import type { BillingSettings } from "@/features/jobs/billing";
import { getTenantBillingSettings } from "@/features/billing/settings";
import {
  OUTSTANDING_TAGIHAN_STATUSES,
  tagihanBalance,
} from "@/features/billing/tagihan-balance";
import { isAutoIsolationEligibleStatus } from "@/features/billing/isolation-policy";
import { setIsolasi } from "@/features/customers/service";
import { emitWebhookEvent } from "@/features/webhooks/dispatch";
import { shouldGenerateInvoice } from "@/features/jobs/billing";
import { newId } from "@/lib/utils";
import { amountAfterDiscount } from "@/features/billing/discounts";
import type { TagihanPelangganRow, TagihanPelangganStatus } from "./tagihan-types";

export type { TagihanPelangganRow, TagihanPelangganStatus } from "./tagihan-types";

export type PaymentSelection = "bulan_ini" | "tunggakan" | "keduanya";

export interface TagihanSummary {
  bulanIni: typeof tagihan.$inferSelect | null;
  tunggakan: (typeof tagihan.$inferSelect)[];
  totalTunggakan: number;
  hasBulanIni: boolean;
  activePeriode: string;
  activeDueDate: Date;
}

export async function getTagihanForPelanggan(tenantId: string, pelangganId: string) {
  return db.query.tagihan.findMany({
    where: and(eq(tagihan.tenantId, tenantId), eq(tagihan.pelangganId, pelangganId)),
    orderBy: [desc(tagihan.periode)],
  });
}

export async function getTagihanSummary(
  tenantId: string,
  pelangganId: string
): Promise<TagihanSummary> {
  const cust = await db.query.pelanggan.findFirst({
    where: and(eq(pelanggan.tenantId, tenantId), eq(pelanggan.id, pelangganId)),
  });
  if (!cust) {
    return {
      bulanIni: null,
      tunggakan: [],
      totalTunggakan: 0,
      hasBulanIni: false,
      activePeriode: "",
      activeDueDate: new Date(),
    };
  }

  const { periode, dueDate: activeDueDate } = resolveActiveBillingPeriod(
    cust.tglDaftar ?? cust.createdAt,
    cust.tglJatuhTempo
  );

  const rows = await db.query.tagihan.findMany({
    where: and(
      eq(tagihan.tenantId, tenantId),
      eq(tagihan.pelangganId, pelangganId),
      inArray(tagihan.status, [...OUTSTANDING_TAGIHAN_STATUSES])
    ),
    orderBy: [desc(tagihan.periode)],
  });

  const today = startOfDay(new Date());
  const tunggakan = rows
    .filter(
      (r) =>
        r.status === "tunggakan" ||
        (r.status === "partial" && startOfDay(r.dueDate) < today)
    )
    .sort((a, b) => a.periode.localeCompare(b.periode));
  const bulanIni =
    rows
      .filter(
        (r) =>
          r.status === "open" ||
          (r.status === "partial" && startOfDay(r.dueDate) >= today)
      )
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())[0] ?? null;
  const totalTunggakan = tunggakan.reduce((s, r) => s + tagihanBalance(r), 0);

  return {
    bulanIni,
    tunggakan,
    totalTunggakan,
    hasBulanIni: !!bulanIni,
    activePeriode: periode,
    activeDueDate,
  };
}

export function resolvePayableTagihan(
  summary: TagihanSummary,
  selection: PaymentSelection
): (typeof tagihan.$inferSelect)[] {
  const withBalance = (items: (typeof tagihan.$inferSelect)[]) =>
    items.filter((t) => tagihanBalance(t) > 0);

  switch (selection) {
    case "bulan_ini":
      return summary.bulanIni && tagihanBalance(summary.bulanIni) > 0 ? [summary.bulanIni] : [];
    case "tunggakan":
      return withBalance(summary.tunggakan);
    case "keduanya": {
      const ids = new Set<string>();
      const items: (typeof tagihan.$inferSelect)[] = [];
      for (const t of withBalance([
        ...(summary.bulanIni ? [summary.bulanIni] : []),
        ...summary.tunggakan,
      ])) {
        if (!ids.has(t.id)) {
          ids.add(t.id);
          items.push(t);
        }
      }
      return items;
    }
  }
}

export function resolvePayableBalance(items: (typeof tagihan.$inferSelect)[]) {
  return items.reduce((s, t) => s + tagihanBalance(t), 0);
}

export async function hasAnyOutstanding(tenantId: string, pelangganId: string) {
  const summary = await getTagihanSummary(tenantId, pelangganId);
  return summary.hasBulanIni || summary.tunggakan.length > 0;
}

/** Buat tagihan periode jika belum ada (dipanggil cron / halaman tagihan). */
export async function ensureTagihanForCustomer(
  tenantId: string,
  pelangganId: string,
  hargaBulanan: number,
  now: Date = new Date(),
  billingSettings?: BillingSettings
): Promise<typeof tagihan.$inferSelect | null> {
  if (hargaBulanan <= 0) return null;
  const settings = billingSettings ?? (await getTenantBillingSettings(tenantId));

  for (let attempt = 0; attempt < 2; attempt++) {
    const cust = await db.query.pelanggan.findFirst({
      where: and(eq(pelanggan.tenantId, tenantId), eq(pelanggan.id, pelangganId)),
    });
    if (!cust) return null;

    const tglDaftar = cust.tglDaftar ?? cust.createdAt;
    const { periode, dueDate } = resolveActiveBillingPeriod(tglDaftar, cust.tglJatuhTempo, now);

    const existing = await db.query.tagihan.findFirst({
      where: and(
        eq(tagihan.tenantId, tenantId),
        eq(tagihan.pelangganId, pelangganId),
        eq(tagihan.periode, periode)
      ),
    });

    if (existing) {
      if (existing.status === "paid" && attempt === 0) {
        await advancePelangganDueDate(tenantId, pelangganId);
        continue;
      }
      return existing.status === "paid" ? null : existing;
    }

    const priorCount = await db.$count(
      tagihan,
      and(eq(tagihan.tenantId, tenantId), eq(tagihan.pelangganId, pelangganId))
    );

    const pastDue = isPastDue(dueDate, now);

    if (priorCount === 0) {
      if (!pastDue) {
        const graceEnd = new Date(
          tglDaftar.getTime() + settings.firstInvoiceDays * 24 * 60 * 60 * 1000
        );
        if (startOfDay(now) < startOfDay(graceEnd)) return null;
      }
    } else if (!shouldGenerateInvoice(now, dueDate, settings.generateDays) && !pastDue) {
      return null;
    }

    const id = newId("tgh");
    const amount = isPastDue(dueDate, now)
      ? hargaBulanan
      : amountAfterDiscount(
          hargaBulanan,
          cust.diskonRegulerTipe,
          cust.diskonRegulerNilai
        );
    const diskonReguler = hargaBulanan - amount;
    await db.insert(tagihan).values({
      id,
      tenantId,
      pelangganId,
      periode,
      amount,
      diskonReguler,
      dueDate,
      kind: priorCount === 0 ? "first" : "recurring",
      status: amount === 0 ? "paid" : "open",
      paidAt: amount === 0 ? now : null,
      metodeBayar: amount === 0 ? "Diskon reguler" : null,
    });

    if (amount === 0) {
      await advancePelangganDueDate(tenantId, pelangganId);
      continue;
    }

    return (await db.query.tagihan.findFirst({ where: eq(tagihan.id, id) })) ?? null;
  }

  return null;
}

/** Tandai tagihan lewat jatuh tempo sebagai tunggakan (manual admin — lihat catatNunggakPelanggan). */
export async function markOverdueTagihan(now: Date = new Date()) {
  const today = startOfDay(now);
  const rows = await db.query.tagihan.findMany({
    where: eq(tagihan.status, "open"),
  });
  let count = 0;
  for (const row of rows) {
    if (startOfDay(row.dueDate) < today) {
      await db.update(tagihan).set({ status: "tunggakan" }).where(eq(tagihan.id, row.id));
      count++;
    }
  }
  return count;
}

async function notifyPelangganIsolated(tenantId: string, pelangganId: string, reason: string) {
  const summary = await getTagihanSummary(tenantId, pelangganId);
  const tunggakanTotal = summary.tunggakan.reduce((s, t) => s + t.amount, 0);
  emitWebhookEvent(tenantId, "pelanggan.isolated", {
    pelangganId,
    reason,
    tunggakanTotal,
  });
}

/**
 * Isolir pelanggan yang lewat jatuh tempo + grace period dan masih punya sisa tagihan.
 */
export async function isolateOverdueUnpaid(
  tenantId?: string,
  now: Date = new Date()
): Promise<number> {
  const today = startOfDay(now);
  const tenantSettings = tenantId
    ? [
        {
          id: tenantId,
          billingIsolationDays: (await getTenantBillingSettings(tenantId)).isolationDays,
        },
      ]
    : await db
        .select({
          id: tenants.id,
          billingReminderDays: tenants.billingReminderDays,
          billingFirstInvoiceDays: tenants.billingFirstInvoiceDays,
          billingGenerateDays: tenants.billingGenerateDays,
          billingIsolationDays: tenants.billingIsolationDays,
          billingDunningStep2Days: tenants.billingDunningStep2Days,
        })
        .from(tenants);
  const isolationDaysByTenant = new Map(
    tenantSettings.map((tenant) => [
      tenant.id,
      tenant.billingIsolationDays,
    ])
  );
  let count = 0;

  const eligibleRows = await db.query.tagihan.findMany({
    where: tenantId
      ? and(
          eq(tagihan.tenantId, tenantId),
          inArray(tagihan.status, ["open", "partial", "tunggakan"])
        )
      : inArray(tagihan.status, ["open", "partial", "tunggakan"]),
  });

  const fromTagihan = new Map<string, { tenantId: string; pelangganId: string }>();
  for (const row of eligibleRows) {
    if (!isAutoIsolationEligibleStatus(row.status)) continue;
    if (tagihanBalance(row) <= 0) continue;
    const isolationDays = isolationDaysByTenant.get(row.tenantId);
    if (isolationDays === undefined) continue;
    const isolationCutoff = new Date(today.getTime() - isolationDays * 24 * 60 * 60 * 1000);
    if (startOfDay(row.dueDate) > isolationCutoff) continue;
    fromTagihan.set(`${row.tenantId}:${row.pelangganId}`, {
      tenantId: row.tenantId,
      pelangganId: row.pelangganId,
    });
  }

  for (const { tenantId: tid, pelangganId } of fromTagihan.values()) {
    const cust = await db.query.pelanggan.findFirst({
      where: and(eq(pelanggan.tenantId, tid), eq(pelanggan.id, pelangganId)),
    });
    if (cust && !cust.isIsolated) {
      await setIsolasi(tid, pelangganId, true);
      await notifyPelangganIsolated(tid, pelangganId, "overdue_unpaid");
      count++;
    }
  }

  const customers = tenantId
    ? await db.query.pelanggan.findMany({ where: eq(pelanggan.tenantId, tenantId) })
    : await db.query.pelanggan.findMany();

  for (const cust of customers) {
    if (!cust.tglJatuhTempo || cust.isIsolated) continue;
    const isolationDays = isolationDaysByTenant.get(cust.tenantId);
    if (isolationDays === undefined) continue;
    const isolationCutoff = new Date(today.getTime() - isolationDays * 24 * 60 * 60 * 1000);
    if (startOfDay(cust.tglJatuhTempo) > isolationCutoff) continue;

    const tglDaftar = cust.tglDaftar ?? cust.createdAt;
    const { periode } = resolveActiveBillingPeriod(tglDaftar, cust.tglJatuhTempo, now);
    const paid = await db.query.tagihan.findFirst({
      where: and(
        eq(tagihan.tenantId, cust.tenantId),
        eq(tagihan.pelangganId, cust.id),
        eq(tagihan.periode, periode),
        eq(tagihan.status, "paid")
      ),
    });
    if (!paid) {
      const hasBalance = await db.query.tagihan.findFirst({
        where: and(
          eq(tagihan.tenantId, cust.tenantId),
          eq(tagihan.pelangganId, cust.id),
          eq(tagihan.periode, periode),
          inArray(tagihan.status, ["open", "partial"])
        ),
      });
      if (
        hasBalance &&
        isAutoIsolationEligibleStatus(hasBalance.status) &&
        tagihanBalance(hasBalance) > 0
      ) {
        await setIsolasi(cust.tenantId, cust.id, true);
        await notifyPelangganIsolated(cust.tenantId, cust.id, "overdue_unpaid");
        count++;
      }
    }
  }

  return count;
}

/** Catat tagihan open lewat jatuh tempo sebagai tunggakan, majukan jatuh tempo, buka isolir. */
export async function catatNunggakPelanggan(
  tenantId: string,
  pelangganId: string,
  now: Date = new Date()
): Promise<{ converted: number }> {
  const harga = await getPaketHarga(tenantId, pelangganId);
  if (harga > 0) {
    await ensureTagihanForCustomer(tenantId, pelangganId, harga, now);
  }

  const today = startOfDay(now);
  const openRows = await db.query.tagihan.findMany({
    where: and(
      eq(tagihan.tenantId, tenantId),
      eq(tagihan.pelangganId, pelangganId),
      eq(tagihan.status, "open")
    ),
  });

  let converted = 0;
  for (const row of openRows) {
    if (startOfDay(row.dueDate) < today) {
      await db.update(tagihan).set({ status: "tunggakan" }).where(eq(tagihan.id, row.id));
      converted++;
    }
  }

  if (converted > 0) {
    await advancePelangganDueDate(tenantId, pelangganId);
  }

  await setIsolasi(tenantId, pelangganId, false);
  return { converted };
}

export async function canCatatNunggak(
  tenantId: string,
  pelangganId: string,
  now: Date = new Date()
): Promise<boolean> {
  const cust = await db.query.pelanggan.findFirst({
    where: and(eq(pelanggan.tenantId, tenantId), eq(pelanggan.id, pelangganId)),
  });
  if (!cust) return false;

  const tglDaftar = cust.tglDaftar ?? cust.createdAt;
  const { dueDate } = resolveActiveBillingPeriod(tglDaftar, cust.tglJatuhTempo, now);
  if (!isPastDue(dueDate, now)) return false;

  const harga = await getPaketHarga(tenantId, pelangganId);
  if (harga <= 0) return false;

  const summary = await getTagihanSummary(tenantId, pelangganId);
  const hasOverdueOpen =
    summary.bulanIni && isPastDue(summary.bulanIni.dueDate, now);
  if (hasOverdueOpen) return true;
  if (summary.tunggakan.length > 0) return true;

  const { periode } = resolveActiveBillingPeriod(tglDaftar, cust.tglJatuhTempo, now);
  const paid = await db.query.tagihan.findFirst({
    where: and(
      eq(tagihan.tenantId, tenantId),
      eq(tagihan.pelangganId, pelangganId),
      eq(tagihan.periode, periode),
      eq(tagihan.status, "paid")
    ),
  });
  return !paid;
}

/** Setelah bayar bulan ini, advance jatuh tempo pelanggan. */
export async function advancePelangganDueDate(
  tenantId: string,
  pelangganId: string
): Promise<Date | null> {
  const cust = await db.query.pelanggan.findFirst({
    where: and(eq(pelanggan.tenantId, tenantId), eq(pelanggan.id, pelangganId)),
  });
  if (!cust) return null;
  const anchor = cust.tglJatuhTempo ?? cust.tglDaftar ?? cust.createdAt;
  const nextDueDate = addMonths(anchor, 1);
  await db
    .update(pelanggan)
    .set({ tglJatuhTempo: nextDueDate })
    .where(and(eq(pelanggan.tenantId, tenantId), eq(pelanggan.id, pelangganId)));
  return nextDueDate;
}

export async function listOutstandingForKolektor(tenantId: string, kolektorId: string) {
  return db
    .select({
      t: tagihan,
      nama: pelanggan.nama,
      wa: pelanggan.noWa,
      lat: pelanggan.latitude,
      lng: pelanggan.longitude,
      alamat: pelanggan.alamat,
      pelangganId: pelanggan.id,
    })
    .from(tagihan)
    .innerJoin(pelanggan, eq(tagihan.pelangganId, pelanggan.id))
    .where(
      and(
        eq(tagihan.tenantId, tenantId),
        eq(pelanggan.kolektorId, kolektorId),
        inArray(tagihan.status, [...OUTSTANDING_TAGIHAN_STATUSES])
      )
    )
    .orderBy(desc(tagihan.periode));
}

export async function getPaketHarga(tenantId: string, pelangganId: string): Promise<number> {
  const row = await db
    .select({ harga: paketInternet.hargaBulanan })
    .from(pelanggan)
    .innerJoin(paketInternet, eq(pelanggan.paketInternetId, paketInternet.id))
    .where(and(eq(pelanggan.tenantId, tenantId), eq(pelanggan.id, pelangganId)))
    .limit(1);
  return row[0]?.harga ?? 0;
}

function resolvePelangganTagihanStatus(
  summary: Pick<TagihanSummary, "hasBulanIni" | "tunggakan" | "activeDueDate">,
  now: Date,
  isIsolated: boolean,
  generateDays: number
): TagihanPelangganStatus {
  if (summary.tunggakan.length > 0) return "tunggakan";
  if (summary.hasBulanIni) {
    const pastDue = startOfDay(now) > startOfDay(summary.activeDueDate);
    if (pastDue && isIsolated) return "open";
    return "open";
  }
  const inWindow = shouldGenerateInvoice(now, summary.activeDueDate, generateDays);
  const isPastDue = startOfDay(now) > startOfDay(summary.activeDueDate);
  if (inWindow || isPastDue) return "open";
  return "not_due";
}

/** Sinkronkan tagihan satu pelanggan tanpa mengubah status isolasi saat halaman dibuka. */
export async function syncTagihanForPelanggan(
  tenantId: string,
  pelangganId: string,
  now: Date = new Date()
) {
  const settings = await getTenantBillingSettings(tenantId);
  const harga = await getPaketHarga(tenantId, pelangganId);
  if (harga > 0) {
    await ensureTagihanForCustomer(tenantId, pelangganId, harga, now, settings);
  }
}

/** Sinkronkan tagihan tenant tanpa menjalankan otomatisasi isolasi saat halaman dibuka. */
export async function syncTagihanForTenant(
  tenantId: string,
  now: Date = new Date(),
  billingSettings?: BillingSettings
) {
  const settings = billingSettings ?? (await getTenantBillingSettings(tenantId));
  const customers = await db
    .select({
      id: pelanggan.id,
      harga: paketInternet.hargaBulanan,
    })
    .from(pelanggan)
    .innerJoin(paketInternet, eq(pelanggan.paketInternetId, paketInternet.id))
    .where(and(eq(pelanggan.tenantId, tenantId), eq(paketInternet.isActive, true)));

  for (const cust of customers) {
    if (cust.harga <= 0) continue;
    await ensureTagihanForCustomer(tenantId, cust.id, cust.harga, now, settings);
  }

}

/** Daftar pelanggan dengan ringkasan tagihan untuk halaman admin. */
export async function listTagihanPelanggan(
  tenantId: string,
  now: Date = new Date()
): Promise<TagihanPelangganRow[]> {
  const settings = await getTenantBillingSettings(tenantId);
  await syncTagihanForTenant(tenantId, now, settings);

  const [customers, tagihanRows] = await Promise.all([
    db
      .select({
        id: pelanggan.id,
        nama: pelanggan.nama,
        noWa: pelanggan.noWa,
        tglJatuhTempo: pelanggan.tglJatuhTempo,
        tglDaftar: pelanggan.tglDaftar,
        createdAt: pelanggan.createdAt,
        isIsolated: pelanggan.isIsolated,
        paketNama: paketInternet.nama,
      })
      .from(pelanggan)
      .leftJoin(paketInternet, eq(pelanggan.paketInternetId, paketInternet.id))
      .where(eq(pelanggan.tenantId, tenantId))
      .orderBy(pelanggan.nama),
    db.query.tagihan.findMany({
      where: and(
        eq(tagihan.tenantId, tenantId),
        inArray(tagihan.status, [...OUTSTANDING_TAGIHAN_STATUSES])
      ),
    }),
  ]);

  const tagihanByPelanggan = new Map<string, (typeof tagihan.$inferSelect)[]>();
  for (const row of tagihanRows) {
    const list = tagihanByPelanggan.get(row.pelangganId) ?? [];
    list.push(row);
    tagihanByPelanggan.set(row.pelangganId, list);
  }

  const result: TagihanPelangganRow[] = [];
  for (const c of customers) {
    const rows = tagihanByPelanggan.get(c.id) ?? [];
    const { periode: activePeriode, dueDate: activeDueDate } = resolveActiveBillingPeriod(
      c.tglDaftar ?? c.createdAt,
      c.tglJatuhTempo,
      now
    );
    const tunggakan = rows
      .filter(
        (r) =>
          r.status === "tunggakan" ||
          (r.status === "partial" && startOfDay(r.dueDate) < startOfDay(now))
      )
      .sort((a, b) => a.periode.localeCompare(b.periode));
    const tunggakanTotal = tunggakan.reduce((s, r) => s + tagihanBalance(r), 0);
    const bulanIni =
      rows
        .filter(
          (r) =>
            r.status === "open" ||
            (r.status === "partial" && startOfDay(r.dueDate) >= startOfDay(now))
        )
        .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())[0] ?? null;
    const summary = {
      hasBulanIni: !!bulanIni,
      tunggakan,
      activeDueDate,
    };
    const status = resolvePelangganTagihanStatus(
      summary,
      now,
      c.isIsolated,
      settings.generateDays
    );
    const canNunggak = await canCatatNunggak(tenantId, c.id, now);

    result.push({
      pelangganId: c.id,
      nama: c.nama,
      noWa: c.noWa,
      paketNama: c.paketNama,
      tglJatuhTempo: c.tglJatuhTempo,
      activePeriode,
      activeDueDate,
      bulanIni,
      tunggakanTotal,
      tunggakanCount: tunggakan.length,
      status,
      isIsolated: c.isIsolated,
      canCatatNunggak: canNunggak,
    });
  }

  return result;
}

/** Riwayat pembayaran per tagihan (via receipt_tagihan_link). */
export async function getTagihanPaymentHistory(tenantId: string, pelangganId: string) {
  const paymentCreator = aliasedTable(users, "payment_creator");
  const cancellationAdmin = aliasedTable(users, "cancellation_admin");
  const rows = await db
    .select({
      linkId: receiptTagihanLinks.id,
      tagihanId: receiptTagihanLinks.tagihanId,
      amount: receiptTagihanLinks.amount,
      periode: tagihan.periode,
      receiptId: invoices.id,
      noNota: invoices.noInvoice,
      metode: invoices.metodeBayar,
      paidAt: invoices.tglLunas,
      receiptCreatedAt: invoices.createdAt,
      receiptStatus: invoices.status,
      creatorRole: paymentCreator.role,
      cancelledAt: invoices.cancelledAt,
      cancelledByName: cancellationAdmin.nama,
      cancellationReason: invoices.cancellationReason,
    })
    .from(receiptTagihanLinks)
    .innerJoin(tagihan, eq(receiptTagihanLinks.tagihanId, tagihan.id))
    .innerJoin(invoices, eq(receiptTagihanLinks.receiptId, invoices.id))
    .leftJoin(paymentCreator, eq(invoices.createdBy, paymentCreator.id))
    .leftJoin(cancellationAdmin, eq(invoices.cancelledBy, cancellationAdmin.id))
    .where(and(eq(tagihan.tenantId, tenantId), eq(tagihan.pelangganId, pelangganId)))
    .orderBy(desc(invoices.tglLunas));

  return rows.map((row) => ({
    ...row,
    canCancel:
      row.receiptStatus === "paid" &&
      canCancelRecordedPayment(
        row.metode,
        row.creatorRole,
        row.receiptCreatedAt
      ),
  }));
}
