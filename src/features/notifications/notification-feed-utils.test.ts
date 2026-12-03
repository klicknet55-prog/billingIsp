import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAdminTicketNotifications,
  mergeAdminNotifications,
  type MobileNotificationItem,
} from "./notification-feed-utils";

const ticket = {
  id: "ticket-1",
  judul: "Internet terputus",
  pelangganNama: "Pelanggan A",
  createdAt: new Date("2026-12-03T08:00:00.000Z"),
};

test("admin ticket notifications are available without push delivery", () => {
  const ticketItems = buildAdminTicketNotifications([ticket]);
  const items = mergeAdminNotifications([], [], ticketItems, 40);

  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Tiket gangguan baru");
  assert.equal(items[0].body, "Pelanggan A: Internet terputus");
  assert.equal(items[0].href, "/dashboard/tiket");
});

test("admin feed avoids duplicating a ticket already present in push logs", () => {
  const ticketItems = buildAdminTicketNotifications([ticket]);
  const sentTicket: MobileNotificationItem = {
    ...ticketItems[0],
    id: "push-1",
  };
  const payment: MobileNotificationItem = {
    id: "push-2",
    title: "Pembayaran berhasil",
    body: "Pembayaran diterima",
    eventType: "payment.success",
    href: "/dashboard/tagihan",
    createdAt: "2026-12-03T09:00:00.000Z",
  };

  const items = mergeAdminNotifications([], [sentTicket, payment], ticketItems, 40);

  assert.deepEqual(items.map((item) => item.id), ["push-2", "ticket:ticket-1"]);
});
