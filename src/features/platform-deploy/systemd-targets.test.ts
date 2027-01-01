import assert from "node:assert/strict";
import test from "node:test";
import { buildSystemdRestartArgs } from "./systemd-targets";

test("runs service restarts through an isolated transient systemd unit", () => {
  assert.deepEqual(buildSystemdRestartArgs("billisp", "billisp-worker"), [
    "--unit=billisp-deploy-restart.service",
    "--collect",
    "--wait",
    "--pipe",
    "/usr/bin/systemctl",
    "restart",
    "billisp",
    "billisp-worker",
  ]);
});

test("rejects service names that cannot be passed safely to systemd", () => {
  assert.throws(
    () => buildSystemdRestartArgs("billisp; rm -rf /", "billisp-worker"),
    /Nama systemd service tidak valid/
  );
});
