import "server-only";
import { and, eq, gte, isNull, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { paketInternet, pelanggan, tagihan, tenants } from "@/lib/db/schema";
import {
  ensureTagihanForCustomer,
  isolateOverdueUnpaid,
  markOverdueTagihan,
} from "@/features/billing/tagihan-service";
import { tagihanBalance, OUTSTANDING_TAGIHAN_STATUSES } from "@/features/billing/tagihan-balance";
import {
  type BillingSettings,
  portalPayLink,
} from "@/features/jobs/billing";
import { startOfDay } from "@/features/jobs/due-date";
import { formatInvoiceMessageFromTemplate } from "@/features/messages/invoice-message";
import { paceAfterSend, waitBeforeSend } from "@/features/messages/throttle";
import { getWhatsAppClient } from "@/lib/integrations/whatsapp";
import { cleanupExpiredPortalAccessCodes } from "@/lib/auth/portal-access-code";
import { createLogger } from "@/lib/logger";

const log = createLogger("jobs");

const DAY = 24 * 60 * 60 * 1000;
let billingSendCount = 0;

async function notifyPelangganWa(phone: string, message: string, tenantId: string): Promise<boolean> {
  const { tenantHasSaasFeature } = await import("@/features/tenants/saas-access");
  if (!(await tenantHasSaasFeature(tenantId, "whatsapp"))) return false;
  try {
    await waitBeforeSend();
    await getWhatsAppClient().sendNotification(phone, message, tenantId);
    billingSendCount++;
    await paceAfterSend(billingSendCount);
    return true;
  } catch (err) {
    log.warn(`WA gagal ke ${phone}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function daysPastDue(dueDate: Date, now: Date): number {
  const due = startOfDay(dueDate).getTime();
  const today = startOfDay(now).getTime();
  return Math.max(0, Math.floor((today - due) / DAY));
}

export interface BillingCycleResult {
  tagihanCreated: number;
  tunggakan: number;
  isolated: number;
  reminded: number;
  preDueReminded: number;
  dunningStep2: number;
  dunningFinal: number;
}

async function syncTagihanForTenants(now: Date, result: BillingCycleResult) {
  const activeTenants = await db
    .select({
      id: tenants.id,
      billingReminderDays: tenants.billingReminderDays,
      billingFirstInvoiceDays: tenants.billingFirstInvoiceDays,
      billingGenerateDays: tenants.billingGenerateDays,
      billingIsolationDays: tenants.billingIsolationDays,
      billingDunningStep2Days: tenants.billingDunningStep2Days,
    })
    .from(tenants)
    .where(eq(tenants.status, "active"));

  for (const tenant of activeTenants) {
    const { id: tenantId } = tenant;
    const settings: BillingSettings = {
      reminderDays: tenant.billingReminderDays,
      firstInvoiceDays: tenant.billingFirstInvoiceDays,
      generateDays: tenant.billingGenerateDays,
      isolationDays: tenant.billingIsolationDays,
      dunningStep2Days: tenant.billingDunningStep2Days,
    };
    const customers = await db
      .select({
        id: pelanggan.id,
        noWa: pelanggan.noWa,
        harga: paketInternet.hargaBulanan,
      })
      .from(pelanggan)
      .innerJoin(paketInternet, eq(pelanggan.paketInternetId, paketInternet.id))
      .where(and(eq(pelanggan.tenantId, tenantId), eq(paketInternet.isActive, true)));

    for (const cust of customers) {
      if (cust.harga <= 0) continue;
      try {
        const created = await ensureTagihanForCustomer(
          tenantId,
          cust.id,
          cust.harga,
          now,
          settings
        );
        if (created) result.tagihanCreated++;
      } catch (err) {
        log.warn(`Gagal buat tagihan ${cust.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

/**
 * Background worker: siklus tagihan otomatis.
 * - Buat tagihan periode.
 * - H+0: tandai tunggakan + WA overdue.
 * - H+N: dunning step 2 dan final/isolir sesuai pengaturan tenant.
 * - H-N: pengingat pre-due sesuai pengaturan tenant.
 */
export async function runBillingCycle(): Promise<BillingCycleResult> {
  const now = new Date();
  billingSendCount = 0;
  await cleanupExpiredPortalAccessCodes();
  const result: BillingCycleResult = {
    tagihanCreated: 0,
    tunggakan: 0,
    isolated: 0,
    reminded: 0,
    preDueReminded: 0,
    dunningStep2: 0,
    dunningFinal: 0,
  };

  await syncTagihanForTenants(now, result);
  result.tunggakan = await markOverdueTagihan(now);

  const upcomingRows = await db
    .select({
      t: tagihan,
      noWa: pelanggan.noWa,
      pelangganId: pelanggan.id,
      reminderDays: tenants.billingReminderDays,
    })
    .from(tagihan)
    .innerJoin(pelanggan, eq(tagihan.pelangganId, pelanggan.id))
    .innerJoin(tenants, eq(tagihan.tenantId, tenants.id))
    .where(
      and(
        eq(tenants.status, "active"),
        eq(tagihan.status, "open"),
        gte(tagihan.dueDate, now),
        isNull(tagihan.preDueRemindedAt)
      )
    );
  const upcoming = upcomingRows.filter(
    ({ t, reminderDays }) => t.dueDate <= new Date(now.getTime() + reminderDays * DAY)
  );

  const preDueRemindedPelanggan = new Set<string>();
  for (const { t, noWa, pelangganId } of upcoming) {
    if (tagihanBalance(t) <= 0) continue;
    const key = `${t.tenantId}:${pelangganId}`;
    if (preDueRemindedPelanggan.has(key)) continue;
    const claimed = await db
      .update(tagihan)
      .set({ preDueRemindedAt: now })
      .where(and(eq(tagihan.id, t.id), isNull(tagihan.preDueRemindedAt)))
      .returning({ id: tagihan.id });
    if (claimed.length === 0) continue;
    preDueRemindedPelanggan.add(key);
    try {
      const msg = await formatInvoiceMessageFromTemplate(t.tenantId, pelangganId, {
        periode: t.periode,
        amount: t.amount,
        amountPaid: t.amountPaid,
        dueDate: t.dueDate,
        kind: "pre_due",
        payUrl: await portalPayLink(t.tenantId, pelangganId),
      });
      if (await notifyPelangganWa(noWa, msg, t.tenantId)) {
        result.preDueReminded++;
      } else {
        await db.update(tagihan).set({ preDueRemindedAt: null }).where(eq(tagihan.id, t.id));
      }
    } catch (err) {
      await db.update(tagihan).set({ preDueRemindedAt: null }).where(eq(tagihan.id, t.id));
      log.warn(`Reminder gagal ${t.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const today = startOfDay(now);
  const overdueRows = await db
    .select({
      t: tagihan,
      noWa: pelanggan.noWa,
      pelangganId: pelanggan.id,
    })
    .from(tagihan)
    .innerJoin(pelanggan, eq(tagihan.pelangganId, pelanggan.id))
    .innerJoin(tenants, eq(tagihan.tenantId, tenants.id))
    .where(
      and(
        eq(tenants.status, "active"),
        lt(tagihan.dueDate, today),
        eq(tagihan.status, "tunggakan"),
        isNull(tagihan.overdueRemindedAt)
      )
    );

  const remindedPelanggan = new Set<string>();
  for (const { t, noWa, pelangganId } of overdueRows) {
    if (tagihanBalance(t) <= 0) continue;
    const past = daysPastDue(t.dueDate, now);
    if (past !== 0) continue;

    const key = `${t.tenantId}:${pelangganId}`;
    if (remindedPelanggan.has(key)) continue;
    const claimed = await db
      .update(tagihan)
      .set({ overdueRemindedAt: now })
      .where(and(eq(tagihan.id, t.id), isNull(tagihan.overdueRemindedAt)))
      .returning({ id: tagihan.id });
    if (claimed.length === 0) continue;
    remindedPelanggan.add(key);
    try {
      const msg = await formatInvoiceMessageFromTemplate(t.tenantId, pelangganId, {
        periode: t.periode,
        amount: t.amount,
        amountPaid: t.amountPaid,
        dueDate: t.dueDate,
        kind: "overdue",
        payUrl: await portalPayLink(t.tenantId, pelangganId),
        daysPastDue: past,
      });
      if (await notifyPelangganWa(noWa, msg, t.tenantId)) {
        result.reminded++;
      } else {
        await db.update(tagihan).set({ overdueRemindedAt: null }).where(eq(tagihan.id, t.id));
      }
    } catch (err) {
      await db.update(tagihan).set({ overdueRemindedAt: null }).where(eq(tagihan.id, t.id));
      log.warn(`Pengingat jatuh tempo gagal ${t.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const dunning2Rows = await db
    .select({
      t: tagihan,
      noWa: pelanggan.noWa,
      pelangganId: pelanggan.id,
      dunningStep2Days: tenants.billingDunningStep2Days,
    })
    .from(tagihan)
    .innerJoin(pelanggan, eq(tagihan.pelangganId, pelanggan.id))
    .innerJoin(tenants, eq(tagihan.tenantId, tenants.id))
    .where(
      and(
        eq(tenants.status, "active"),
        lt(tagihan.dueDate, today),
        isNull(tagihan.dunningStep2At)
      )
    );

  const dunning2RemindedPelanggan = new Set<string>();
  for (const { t, noWa, pelangganId, dunningStep2Days } of dunning2Rows) {
    if (tagihanBalance(t) <= 0) continue;
    const past = daysPastDue(t.dueDate, now);
    if (past < dunningStep2Days) continue;
    if (!OUTSTANDING_TAGIHAN_STATUSES.includes(t.status as (typeof OUTSTANDING_TAGIHAN_STATUSES)[number])) {
      continue;
    }
    const key = `${t.tenantId}:${pelangganId}`;
    if (dunning2RemindedPelanggan.has(key)) continue;
    const claimed = await db
      .update(tagihan)
      .set({ dunningStep2At: now })
      .where(and(eq(tagihan.id, t.id), isNull(tagihan.dunningStep2At)))
      .returning({ id: tagihan.id });
    if (claimed.length === 0) continue;
    dunning2RemindedPelanggan.add(key);
    try {
      const msg = await formatInvoiceMessageFromTemplate(t.tenantId, pelangganId, {
        periode: t.periode,
        amount: t.amount,
        amountPaid: t.amountPaid,
        dueDate: t.dueDate,
        kind: "dunning_2",
        payUrl: await portalPayLink(t.tenantId, pelangganId),
        daysPastDue: past,
      });
      if (await notifyPelangganWa(noWa, msg, t.tenantId)) {
        result.dunningStep2++;
      } else {
        await db.update(tagihan).set({ dunningStep2At: null }).where(eq(tagihan.id, t.id));
      }
    } catch (err) {
      await db.update(tagihan).set({ dunningStep2At: null }).where(eq(tagihan.id, t.id));
      log.warn(`Dunning step 2 gagal ${t.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const finalRows = await db
    .select({
      t: tagihan,
      noWa: pelanggan.noWa,
      pelangganId: pelanggan.id,
      isolationDays: tenants.billingIsolationDays,
    })
    .from(tagihan)
    .innerJoin(pelanggan, eq(tagihan.pelangganId, pelanggan.id))
    .innerJoin(tenants, eq(tagihan.tenantId, tenants.id))
    .where(
      and(
        eq(tenants.status, "active"),
        lt(tagihan.dueDate, today),
        isNull(tagihan.dunningFinalAt)
      )
    );

  const dunningFinalRemindedPelanggan = new Set<string>();
  for (const { t, noWa, pelangganId, isolationDays } of finalRows) {
    if (tagihanBalance(t) <= 0) continue;
    const past = daysPastDue(t.dueDate, now);
    if (past < isolationDays) continue;
    if (!OUTSTANDING_TAGIHAN_STATUSES.includes(t.status as (typeof OUTSTANDING_TAGIHAN_STATUSES)[number])) {
      continue;
    }
    const key = `${t.tenantId}:${pelangganId}`;
    if (dunningFinalRemindedPelanggan.has(key)) continue;
    const claimed = await db
      .update(tagihan)
      .set({ dunningFinalAt: now })
      .where(and(eq(tagihan.id, t.id), isNull(tagihan.dunningFinalAt)))
      .returning({ id: tagihan.id });
    if (claimed.length === 0) continue;
    dunningFinalRemindedPelanggan.add(key);
    try {
      const msg = await formatInvoiceMessageFromTemplate(t.tenantId, pelangganId, {
        periode: t.periode,
        amount: t.amount,
        amountPaid: t.amountPaid,
        dueDate: t.dueDate,
        kind: "dunning_final",
        payUrl: await portalPayLink(t.tenantId, pelangganId),
        daysPastDue: past,
      });
      if (await notifyPelangganWa(noWa, msg, t.tenantId)) {
        result.dunningFinal++;
      } else {
        await db.update(tagihan).set({ dunningFinalAt: null }).where(eq(tagihan.id, t.id));
      }
    } catch (err) {
      await db.update(tagihan).set({ dunningFinalAt: null }).where(eq(tagihan.id, t.id));
      log.warn(`Dunning final gagal ${t.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  result.isolated = await isolateOverdueUnpaid(undefined, now);

  log.info("Siklus tagihan selesai", result);
  return result;
}
