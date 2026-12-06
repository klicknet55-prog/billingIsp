import assert from "node:assert/strict";
import test from "node:test";
import { canCancelRecordedPayment } from "./payment-cancellation";

test("cash payments can be cancelled regardless of who recorded them", () => {
  const now = new Date("2026-01-15T00:00:00.000Z");
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(canCancelRecordedPayment("Tunai", "kolektor", createdAt, now), true);
  assert.equal(canCancelRecordedPayment(" tunai ", null, createdAt, now), true);
});

test("admin-recorded payments can be cancelled for manual methods", () => {
  const now = new Date("2026-01-15T00:00:00.000Z");
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(canCancelRecordedPayment("Transfer Manual", "admin", createdAt, now), true);
  assert.equal(canCancelRecordedPayment("QRIS", "owner", createdAt, now), true);
});

test("gateway payments recorded by a customer cannot be cancelled", () => {
  const now = new Date("2026-01-15T00:00:00.000Z");
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(canCancelRecordedPayment("QRIS", null, createdAt, now), false);
  assert.equal(canCancelRecordedPayment("VA", "kolektor", createdAt, now), false);
});

test("payments older than one calendar month cannot be cancelled", () => {
  const now = new Date("2026-03-31T12:00:00.000Z");
  assert.equal(
    canCancelRecordedPayment("Tunai", "kolektor", new Date("2026-02-28T12:00:00.000Z"), now),
    true
  );
  assert.equal(
    canCancelRecordedPayment("Tunai", "kolektor", new Date("2026-02-27T12:00:00.000Z"), now),
    false
  );
});
