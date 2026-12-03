import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { getCurrentActor } from "@/lib/auth";
import { db } from "@/lib/db";
import { pelanggan, pushNotificationLogs, tickets } from "@/lib/db/schema";
import { notificationHref } from "@/lib/mobile/notification-routes";
import { listAdminSystemNotifications } from "./system-notifications";
import {
  buildAdminTicketNotifications,
  mergeAdminNotifications,
  type MobileNotificationItem,
} from "./notification-feed-utils";

export type { MobileNotificationItem } from "./notification-feed-utils";

export async function listMobileNotificationsForActor(
  app: "admin" | "portal",
  limit = 40
): Promise<MobileNotificationItem[]> {
  const actor = await getCurrentActor();
  if (!actor) return [];

  const subjectType = actor.type === "user" ? "user" : "pelanggan";
  const subjectId = actor.type === "user" ? actor.user.id : actor.pelanggan.id;

  const rows = await db
    .select({
      id: pushNotificationLogs.id,
      title: pushNotificationLogs.title,
      body: pushNotificationLogs.body,
      eventType: pushNotificationLogs.eventType,
      createdAt: pushNotificationLogs.createdAt,
    })
    .from(pushNotificationLogs)
    .where(
      and(
        eq(pushNotificationLogs.subjectType, subjectType),
        eq(pushNotificationLogs.subjectId, subjectId),
        eq(pushNotificationLogs.app, app),
        eq(pushNotificationLogs.status, "sent")
      )
    )
    .orderBy(desc(pushNotificationLogs.createdAt))
    .limit(limit);

  const pushItems = rows.map((row) => ({
    id: row.id,
    title: row.title,
    body: row.body,
    eventType: row.eventType,
    href: notificationHref(row.eventType),
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  }));

  if (app !== "admin") {
    return pushItems;
  }

  const ticketItems: MobileNotificationItem[] = [];
  if (
    actor.type === "user" &&
    actor.user.tenantId &&
    ["owner", "admin", "teknisi"].includes(actor.user.role)
  ) {
    const ticketRows = await db
      .select({
        id: tickets.id,
        judul: tickets.judul,
        pelangganNama: pelanggan.nama,
        createdAt: tickets.createdAt,
      })
      .from(tickets)
      .innerJoin(pelanggan, eq(tickets.pelangganId, pelanggan.id))
      .where(eq(tickets.tenantId, actor.user.tenantId))
      .orderBy(desc(tickets.createdAt))
      .limit(limit);

    ticketItems.push(...buildAdminTicketNotifications(ticketRows));
  }

  const systemItems = await listAdminSystemNotifications();
  return mergeAdminNotifications(systemItems, pushItems, ticketItems, limit);
}
