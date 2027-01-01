import assert from "node:assert/strict";
import test from "node:test";
import { runCommand } from "./run-command";

test("returns command output when the process succeeds", async () => {
  const output = await runCommand(
    process.execPath,
    ["-e", "process.stdout.write('restart complete')"],
    process.cwd(),
    "test command"
  );

  assert.equal(output, "restart complete");
});

test("surfaces stderr and exit code when the process fails", async () => {
  await assert.rejects(
    runCommand(
      process.execPath,
      ["-e", "process.stderr.write('permission denied'); process.exit(7)"],
      process.cwd(),
      "test command"
    ),
    /test command gagal \(exit code 7\): permission denied/
  );
});
