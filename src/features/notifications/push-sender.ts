import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { devicePushTokens, pelanggan, pushNotificationLogs, users } from "@/lib/db/schema";
import { isFcmConfigured, sendFcmV1Message } from "@/features/notifications/fcm-v1-client";
import { createLogger } from "@/lib/logger";
import { PUSH_PATHS } from "@/lib/mobile/push-navigation";
import { tenantHasSaasFeature } from "@/features/tenants/saas-access";
import { getTenantWhatsAppConfig } from "@/features/integrations/service";
import { getWhatsAppClient } from "@/lib/integrations/whatsapp";
import { formatPaymentSuccessMessageFromTemplate } from "@/features/messages/invoice-message";

const log = createLogger("notif:push");

type TargetApp = "admin" | "portal";
type SubjectType = "user" | "pelanggan";

type PushEnvelope = {
  tenantId: string | null;
  subjectType: SubjectType;
  subjectId: string;
  app: TargetApp;
  eventType: string;
  title: string;
  body: string;
  data?: Record<string, string>;
};

async function sendToFcmToken(
  token: string,
  title: string,
  body: string,
  data: Record<string, string> | undefined
): Promise<{ ok: boolean; attempts: number; response?: string; error?: string; tokenInvalid?: boolean }> {
  return sendFcmV1Message({ token, title, body, data });
}

async function logPush(input: PushEnvelope & { token: string; status: "sent" | "failed" | "skipped"; attemptCount: number; response?: string; error?: string }) {
  await db.insert(pushNotificationLogs).values({
    id: randomUUID(),
    tenantId: input.tenantId,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    app: input.app,
    eventType: input.eventType,
    title: input.title,
    body: input.body,
    token: input.token,
    status: input.status,
    attemptCount: input.attemptCount,
    response: input.response ?? null,
    error: input.error ?? null,
    createdAt: new Date(),
  });
}

export async function sendPushToSubject(input: PushEnvelope): Promise<void> {
  const tokens = await db.query.devicePushTokens.findMany({
    where: and(
      eq(devicePushTokens.subjectType, input.subjectType),
      eq(devicePushTokens.subjectId, input.subjectId),
      eq(devicePushTokens.app, input.app),
      eq(devicePushTokens.isActive, true)
    ),
    columns: { token: true },
  });

  if (tokens.length === 0) {
    log.debug("No active push tokens for subject", {
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      app: input.app,
      eventType: input.eventType,
    });
    return;
  }

  for (const row of tokens) {
    const sent = await sendToFcmToken(row.token, input.title, input.body, input.data);
    if (sent.tokenInvalid) {
      await db
        .update(devicePushTokens)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(devicePushTokens.token, row.token));
    }
    if (sent.ok) {
      await logPush({
        ...input,
        token: row.token,
        status: "sent",
        attemptCount: sent.attempts,
        response: sent.response,
      });
      continue;
    }
    await logPush({
      ...input,
      token: row.token,
      status: isFcmConfigured() ? "failed" : "skipped",
      attemptCount: sent.attempts,
      response: sent.response,
      error: sent.error,
    });
  }
}

export async function sendPushToTenantRoles(input: {
  tenantId: string;
  roles: Array<"owner" | "admin" | "teknisi" | "kolektor">;
  eventType: string;
  title: string;
  body: string;
  app?: TargetApp;
  data?: Record<string, string>;
}): Promise<void> {
  const roleUsers = await db.query.users.findMany({
    where: and(
      eq(users.tenantId, input.tenantId),
      eq(users.isActive, true),
      inArray(users.role, input.roles)
    ),
    columns: { id: true },
  });

  for (const user of roleUsers) {
    await sendPushToSubject({
      tenantId: input.tenantId,
      subjectType: "user",
      subjectId: user.id,
      app: input.app ?? "admin",
      eventType: input.eventType,
      title: input.title,
      body: input.body,
      data: input.data,
    });
  }
}

export async function notifyPaymentSuccess(input: {
  tenantId: string;
  pelangganId: string;
  pelangganNama: string;
  noNota: string;
  total: number;
  paidAt: Date;
  paidItems: {
    periode: string;
    amount: number;
    discountAmount?: number;
    isArrears: boolean;
  }[];
  receiptId?: string;
}): Promise<void> {
  const title = "Pembayaran berhasil";
  const body = `${input.pelangganNama} membayar ${input.noNota} (Rp${input.total.toLocaleString("id-ID")}).`;

  await sendPushToTenantRoles({
    tenantId: input.tenantId,
    roles: ["owner", "admin"],
    eventType: "payment.success",
    title,
    body,
    app: "admin",
    data: {
      eventType: "payment.success",
      path: PUSH_PATHS.adminTagihanPelanggan(input.pelangganId),
      pelangganId: input.pelangganId,
      receiptNo: input.noNota,
    },
  });

  await sendPushToSubject({
    tenantId: input.tenantId,
    subjectType: "pelanggan",
    subjectId: input.pelangganId,
    app: "portal",
    eventType: "payment.success.portal",
    title: "Pembayaran diterima",
    body: `Pembayaran ${input.noNota} sudah kami terima.`,
    data: {
      eventType: "payment.success.portal",
      path: PUSH_PATHS.portalTagihan,
      receiptNo: input.noNota,
    },
  });

  if (!(await tenantHasSaasFeature(input.tenantId, "whatsapp"))) return;
  const tenantWaCfg = await getTenantWhatsAppConfig(input.tenantId);
  if (process.env.WHATSAPP_DRIVER === "real" && !tenantWaCfg) return;

  const cust = await db.query.pelanggan.findFirst({
    where: and(eq(pelanggan.tenantId, input.tenantId), eq(pelanggan.id, input.pelangganId)),
    columns: { noWa: true },
  });
  if (!cust?.noWa?.trim()) return;

  const message = await formatPaymentSuccessMessageFromTemplate(input.tenantId, input.pelangganId, {
    noNota: input.noNota,
    receiptId: input.receiptId,
    amount: input.total,
    paidAt: input.paidAt,
    paidItems: input.paidItems,
  });

  try {
    await getWhatsAppClient().sendNotification(cust.noWa, message, input.tenantId);
  } catch (err) {
    log.warn(`WA payment success gagal untuk ${cust.noWa}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function notifyTicketEvent(input: {
  tenantId: string;
  pelangganNama: string;
  ticketId: string;
  title: string;
  body: string;
}): Promise<void> {
  await sendPushToTenantRoles({
    tenantId: input.tenantId,
    roles: ["owner", "admin", "teknisi"],
    eventType: "ticket.event",
    title: input.title,
    body: `${input.pelangganNama}: ${input.body}`,
    app: "admin",
    data: {
      eventType: "ticket.event",
      path: PUSH_PATHS.adminTiket,
      ticketId: input.ticketId,
    },
  });
}

export async function notifyWhatsAppIntegrationError(input: {
  tenantId: string;
  message: string;
}): Promise<void> {
  const msg = input.message.slice(0, 180);
  await sendPushToTenantRoles({
    tenantId: input.tenantId,
    roles: ["owner", "admin"],
    eventType: "whatsapp.integration.error",
    title: "Error integrasi WhatsApp",
    body: msg,
    app: "admin",
    data: {
      eventType: "whatsapp.integration.error",
      path: PUSH_PATHS.adminIntegrasi,
    },
  });
  log.warn("WhatsApp integration error push emitted", { tenantId: input.tenantId, message: msg });
}
