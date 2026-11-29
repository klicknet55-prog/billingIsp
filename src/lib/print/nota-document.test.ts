import assert from "node:assert/strict";
import test from "node:test";
import { buildNotaPlainText, NOTA_CHAR_WIDTH } from "./nota-document";

test("online Duitku receipt shows the selected channel without an operator label", () => {
  const paymentMethod = "Via online QRIS Shopee Pay";
  const text = buildNotaPlainText({
    namaUsaha: "Demo Net",
    noNota: "NOTA-0018",
    pelangganNama: "Pelanggan",
    tglBayar: null,
    metodeBayar: paymentMethod,
    operatorLabel: "Payment Gateway",
    lineItems: [],
    total: 40_000,
  });

  const methodLine = text.split("\n").find((line) => line.startsWith("Via online"));
  assert.ok(methodLine);
  assert.equal(methodLine.length, NOTA_CHAR_WIDTH);
  assert.ok(methodLine.startsWith("Via online"));
  assert.ok(methodLine.endsWith("QRIS Shopee Pay"));
  assert.equal(text.includes("Payment Gateway"), false);
});
