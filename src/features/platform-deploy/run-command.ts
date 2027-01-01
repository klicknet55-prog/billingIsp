import { spawn } from "node:child_process";

const MAX_OUTPUT_LENGTH = 8_000;

function keepOutputTail(current: string, chunk: Buffer | string): string {
  const next = current + chunk.toString();
  return next.length > MAX_OUTPUT_LENGTH ? next.slice(-MAX_OUTPUT_LENGTH) : next;
}

export function runCommand(
  executable: string,
  args: string[],
  cwd: string,
  label: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout = keepOutputTail(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = keepOutputTail(stderr, chunk);
    });

    child.once("error", (error) => {
      settled = true;
      reject(new Error(`${label} gagal dijalankan: ${error.message}`));
    });

    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;

      const output = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
      if (code !== 0) {
        const result = code === null ? `signal ${signal ?? "unknown"}` : `exit code ${code}`;
        reject(new Error(`${label} gagal (${result})${output ? `: ${output}` : ""}`));
        return;
      }

      resolve(output);
    });
  });
}
