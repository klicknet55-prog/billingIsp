import { notificationHref } from "@/lib/mobile/notification-routes";

export type MobileNotificationItem = {
  id: string;
  title: string;
  body: string;
  eventType: string;
  href: string | null;
  createdAt: string;
};

export type AdminTicketNotificationSource = {
  id: string;
  judul: string;
  pelangganNama: string;
  createdAt: Date | string;
};

export function buildAdminTicketNotifications(
  tickets: AdminTicketNotificationSource[]
): MobileNotificationItem[] {
  return tickets.map((ticket) => ({
    id: `ticket:${ticket.id}`,
    title: "Tiket gangguan baru",
    body: `${ticket.pelangganNama}: ${ticket.judul}`,
    eventType: "ticket.event",
    href: notificationHref("ticket.event"),
    createdAt:
      ticket.createdAt instanceof Date ? ticket.createdAt.toISOString() : ticket.createdAt,
  }));
}

export function mergeAdminNotifications(
  systemItems: MobileNotificationItem[],
  pushItems: MobileNotificationItem[],
  ticketItems: MobileNotificationItem[],
  limit: number
): MobileNotificationItem[] {
  const ticketKeys = new Set(ticketItems.map((item) => `${item.title}\n${item.body}`));
  const uniquePushItems = pushItems.filter(
    (item) =>
      item.eventType !== "ticket.event" || !ticketKeys.has(`${item.title}\n${item.body}`)
  );

  return [...systemItems, ...uniquePushItems, ...ticketItems]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limit);
}
