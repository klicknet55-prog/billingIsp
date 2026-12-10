import assert from "node:assert/strict";
import test from "node:test";
import { isSessionCookieSecure } from "./session-cookie";

test("session cookie is secure by default in production", () => {
  assert.equal(isSessionCookieSecure({ NODE_ENV: "production" }), true);
});

test("session cookie is not secure by default outside production", () => {
  assert.equal(isSessionCookieSecure({ NODE_ENV: "development" }), false);
});

test("explicit false allows HTTP-only local production testing", () => {
  assert.equal(
    isSessionCookieSecure({ NODE_ENV: "production", AUTH_COOKIE_SECURE: "false" }),
    false
  );
});

test("explicit true keeps the secure cookie flag enabled", () => {
  assert.equal(
    isSessionCookieSecure({ NODE_ENV: "development", AUTH_COOKIE_SECURE: "true" }),
    true
  );
});

test("invalid secure-cookie overrides are rejected", () => {
  assert.throws(
    () => isSessionCookieSecure({ NODE_ENV: "production", AUTH_COOKIE_SECURE: "no" }),
    /AUTH_COOKIE_SECURE must be either true or false/
  );
});
