import assert from "node:assert/strict";
import test from "node:test";
import { appStartedAfterRestartRequest } from "./restart-verification";

test("confirms a new app process started after the restart request", () => {
  assert.equal(
    appStartedAfterRestartRequest("2027-01-01T09:28:13.000Z", Date.parse("2027-01-01T09:28:14.000Z")),
    true
  );
});

test("does not confirm a process that predates the restart request", () => {
  assert.equal(
    appStartedAfterRestartRequest("2027-01-01T09:28:13.000Z", Date.parse("2027-01-01T09:28:12.000Z")),
    false
  );
});

test("does not confirm invalid or missing restart timestamps", () => {
  assert.equal(appStartedAfterRestartRequest(null, Date.now()), false);
  assert.equal(appStartedAfterRestartRequest("not-a-date", Date.now()), false);
});
