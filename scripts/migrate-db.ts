import { spawnSync } from "node:child_process";

const driver = process.env.DATABASE_DRIVER?.trim().toLowerCase();
const isPostgres = driver === "postgres" || driver === "postgresql";
const args = isPostgres
  ? [
      "--env-file=.env",
      "./node_modules/drizzle-kit/bin.cjs",
      "migrate",
      "--config=drizzle.config.postgres.ts",
    ]
  : ["--env-file=.env", "--import", "tsx", "src/lib/db/ensure-schema.ts"];

const result = spawnSync(process.execPath, args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
});

if (result.error) {
  console.error(`Database migration failed to start: ${result.error.message}`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
