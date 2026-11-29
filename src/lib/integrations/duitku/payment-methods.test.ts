import assert from "node:assert/strict";
import test from "node:test";
import {
  formatDuitkuPaymentMethodForReceipt,
  isDuitkuPaymentMethodCode,
  resolveDuitkuPaymentMethodCode,
} from "./payment-methods";

test("recognizes channel codes from the Duitku payment list", () => {
  assert.equal(isDuitkuPaymentMethodCode("SQ"), true);
  assert.equal(isDuitkuPaymentMethodCode("VC"), false);
  assert.equal(isDuitkuPaymentMethodCode("UNKNOWN"), false);
  assert.equal(isDuitkuPaymentMethodCode(null), false);
});

test("uses a supported configured method or falls back to the first enabled channel", () => {
  assert.equal(resolveDuitkuPaymentMethodCode("SP", "SQ"), "SP");
  assert.equal(resolveDuitkuPaymentMethodCode("UNKNOWN", "SP"), "SP");
  assert.equal(resolveDuitkuPaymentMethodCode("UNKNOWN", "VC"), "SQ");
});

test("formats selected channel codes for payment receipts", () => {
  assert.equal(formatDuitkuPaymentMethodForReceipt("SP"), "Via online QRIS Shopee Pay");
  assert.equal(formatDuitkuPaymentMethodForReceipt("Tunai"), "Tunai");
});
