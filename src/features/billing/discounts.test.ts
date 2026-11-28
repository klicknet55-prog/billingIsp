import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateDiscountPortion,
  amountAfterDiscount,
  calculateDiscount,
  isDiscountEligibleTagihan,
  resolveTagihanRegularDiscount,
} from "./discounts";

test("arrears and overdue tagihan are excluded from discounts", () => {
  const now = new Date("2026-11-28T13:00:00+07:00");
  assert.equal(
    isDiscountEligibleTagihan(
      { status: "tunggakan", dueDate: new Date("2026-12-01T00:00:00+07:00") },
      now
    ),
    false
  );
  assert.equal(
    isDiscountEligibleTagihan(
      { status: "open", dueDate: new Date("2026-11-27T00:00:00+07:00") },
      now
    ),
    false
  );
  assert.equal(
    isDiscountEligibleTagihan(
      { status: "open", dueDate: new Date("2026-11-28T00:00:00+07:00") },
      now
    ),
    true
  );
});

test("nominal discount is capped at the eligible amount", () => {
  assert.equal(calculateDiscount(100_000, "nominal", 120_000), 100_000);
  assert.equal(amountAfterDiscount(100_000, "nominal", 120_000), 0);
});

test("percentage discount is rounded to whole rupiah and capped at 100 percent", () => {
  assert.equal(calculateDiscount(10_001, "persen", 10), 1_000);
  assert.equal(amountAfterDiscount(10_000, "persen", 100), 0);
});

test("negative values do not create a discount", () => {
  assert.equal(calculateDiscount(10_000, "nominal", -1), 0);
  assert.equal(amountAfterDiscount(10_000, "persen", -1), 10_000);
});

test("regular discount is allocated proportionally across partial payments", () => {
  const firstPayment = allocateDiscountPortion(99_000, 1_000, 0, 400);
  const finalPayment = allocateDiscountPortion(99_000, 1_000, 400, 600);

  assert.equal(firstPayment, 39_600);
  assert.equal(finalPayment, 59_400);
  assert.equal(firstPayment + finalPayment, 99_000);
});

test("legacy tagihan discount is inferred only when its saved amount matches", () => {
  assert.equal(resolveTagihanRegularDiscount(0, 9_000, 10_000, "persen", 10), 1_000);
  assert.equal(resolveTagihanRegularDiscount(0, 10_000, 10_000, "persen", 10), 0);
  assert.equal(resolveTagihanRegularDiscount(500, 9_500, 10_000, "persen", 10), 500);
});
