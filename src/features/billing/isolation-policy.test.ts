import assert from "node:assert/strict";
import test from "node:test";
import { isAutoIsolationEligibleStatus } from "./isolation-policy";

test("only open and partially paid bills can trigger automatic isolation", () => {
  assert.equal(isAutoIsolationEligibleStatus("open"), true);
  assert.equal(isAutoIsolationEligibleStatus("partial"), true);
  assert.equal(isAutoIsolationEligibleStatus("tunggakan"), false);
  assert.equal(isAutoIsolationEligibleStatus("paid"), false);
});
