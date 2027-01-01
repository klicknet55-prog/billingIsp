/**
 * Deploy aplikasi dari dashboard superadmin (background).
 * Usage: npm run deploy:app
 *
 * Env production:
 *   DEPLOY_ENABLED=true
 *   DEPLOY_GIT_BRANCH=netmanage-implementation
 *   DEPLOY_PM2_APP=billingisp
 *   DEPLOY_PM2_WORKER_APP=billingisp-worker  (opsional; default otomatis jika REDIS_URL aktif)
 *   DEPLOY_USE_SYSTEMD=true  (gunakan systemd restart, bukan PM2)
 */
import { execSync, spawn } from "node:child_process";
import { copyFile, mkdir, readFile, unlink, writeFile, appendFile, access } from "node:fs/promises";
import path from "node:path";
import { compareWithRemote, resolveDeployBranch, runGit } from "../src/features/platform-deploy/git-update";
import {
  buildDeployStepNames,
  buildPm2DeployRestartCommand,
  isDeployWorkerEnabled,
  resolveDeployPm2WebApp,
  resolveDeployPm2WorkerApp,
} from "../src/features/platform-deploy/pm2-targets";
import { runCommand } from "../src/features/platform-deploy/run-command";
import { buildSystemdRestartArgs } from "../src/features/platform-deploy/systemd-targets";
import { isPostgresDriver } from "../src/lib/db/driver";
import { runPgDump } from "../src/lib/db/pg-backup";

const ROOT = process.cwd();
const DEPLOY_DIR = path.join(ROOT, "data", "deploy");
const STATUS_FILE = path.join(DEPLOY_DIR, "status.json");
const LOG_FILE = path.join(DEPLOY_DIR, "deploy.log");
const LOCK_FILE = path.join(DEPLOY_DIR, "deploy.lock");
const UPDATE_CHECK_FILE = path.join(DEPLOY_DIR, "update-check.json");

type StepStatus = "pending" | "running" | "ok" | "failed";
type DeployStatus = "idle" | "running" | "success" | "failed";

interface DeployState {
  status: DeployStatus;
  startedAt: string | null;
  finishedAt: string | null;
  startedBy: string | null;
  commitBefore: string | null;
  commitAfter: string | null;
  branch: string | null;
  steps: { name: string; status: StepStatus; at: string | null; detail?: string }[];
  error: string | null;
}

const STEPS = buildDeployStepNames();

/** File yang Next.js/build ubah di server — restore sebelum pull agar deploy tidak gagal. */
const GIT_GENERATED_PATHS = ["next-env.d.ts"] as const;

function restoreGeneratedGitFiles() {
  for (const file of GIT_GENERATED_PATHS) {
    try {
      git(`restore --source=HEAD --staged --worktree ${file}`);
    } catch {
      try {
        git(`checkout -- ${file}`);
      } catch {
        /* belum pernah ada di working tree */
      }
    }
  }
}

function git(subcommand: string): string {
  return runGit(subcommand, ROOT);
}

function run(cmd: string, opts?: { allowFail?: boolean }): string {
  try {
    return execSync(cmd, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      shell: process.platform === "win32" ? "powershell.exe" : "/bin/bash",
    }).trim();
  } catch (err) {
    if (opts?.allowFail) return "";
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(msg.slice(0, 2000));
  }
}

async function log(line: string) {
  const ts = new Date().toISOString();
  const row = `[${ts}] ${line}\n`;
  await appendFile(LOG_FILE, row, "utf8");
  process.stdout.write(row);
}

async function readState(): Promise<DeployState> {
  try {
    const raw = await readFile(STATUS_FILE, "utf8");
    return JSON.parse(raw) as DeployState;
  } catch {
    return emptyState();
  }
}

function emptyState(): DeployState {
  return {
    status: "idle",
    startedAt: null,
    finishedAt: null,
    startedBy: null,
    commitBefore: null,
    commitAfter: null,
    branch: null,
    steps: STEPS.map((name) => ({ name, status: "pending", at: null })),
    error: null,
  };
}

async function writeState(state: DeployState) {
  await mkdir(DEPLOY_DIR, { recursive: true });
  await writeFile(STATUS_FILE, JSON.stringify(state, null, 2), "utf8");
}

async function setStep(state: DeployState, name: string, status: StepStatus, detail?: string) {
  const step = state.steps.find((s) => s.name === name);
  if (step) {
    step.status = status;
    step.at = new Date().toISOString();
    if (detail) step.detail = detail.slice(0, 500);
  }
  await writeState(state);
}

async function fileExists(p: string) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function writeUpdateCheckAvailable(available: boolean, branch: string, local: string, remote: string, message: string | null) {
  await writeFile(
    UPDATE_CHECK_FILE,
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        branch,
        localCommit: local,
        remoteCommit: remote,
        remoteMessage: message,
        available,
      },
      null,
      2
    ),
    "utf8"
  );
}

async function restartSystemdServices(webApp: string, workerApp: string | null): Promise<string> {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const executable = isRoot ? "/usr/bin/systemd-run" : "/usr/bin/sudo";
  const restartArgs = buildSystemdRestartArgs(webApp, workerApp);
  const args = isRoot
    ? restartArgs
    : ["-n", "--", "/usr/bin/systemd-run", ...restartArgs];

  const services = workerApp ? `${webApp} + ${workerApp}` : webApp;
  return runCommand(executable, args, ROOT, `Restart systemd ${services}`);
}

async function restartPm2Services(): Promise<string> {
  return runCommand(
    "bash",
    ["-lc", buildPm2DeployRestartCommand()],
    ROOT,
    "Restart PM2"
  );
}

function isSystemdMode(): boolean {
  return process.env.DEPLOY_USE_SYSTEMD === "true";
}

async function main() {
  if (await fileExists(LOCK_FILE)) {
    console.error("Deploy lock aktif — proses lain mungkin masih berjalan.");
    process.exit(1);
  }

  await mkdir(DEPLOY_DIR, { recursive: true });
  await writeFile(LOCK_FILE, String(process.pid), "utf8");
  await writeFile(LOG_FILE, "", "utf8");

  const branch = resolveDeployBranch(ROOT);
  const state = emptyState();
  state.status = "running";
  state.startedAt = new Date().toISOString();
  state.startedBy = process.env.DEPLOY_TRIGGERED_BY?.trim() || null;
  state.branch = branch;

  try {
    state.commitBefore = git("rev-parse --short HEAD");
  } catch {
    state.commitBefore = null;
  }
  await writeState(state);
  const workerEnabled = isDeployWorkerEnabled();
  await log(
    `Deploy dimulai oleh ${state.startedBy ?? "system"} (branch: ${branch}${workerEnabled ? ", worker Redis aktif" : ""})`
  );

  try {
    await setStep(state, "backup_database", "running");
    const backupDir = path.join(ROOT, "data", "backups", "platform");
    await mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");

    if (isPostgresDriver()) {
      const backupPath = path.join(backupDir, `pre-deploy-${stamp}.sql`);
      try {
        runPgDump(backupPath);
        await log(`Backup PG → ${backupPath}`);
        await setStep(state, "backup_database", "ok");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await log(`Lewati backup PG (pg_dump gagal: ${msg.slice(0, 200)})`);
        await setStep(state, "backup_database", "ok", "pg_dump skipped");
      }
    } else {
      const dbPath = path.resolve(process.env.DATABASE_URL ?? "./netmanage.db");
      const backupPath = path.join(backupDir, `pre-deploy-${stamp}.db`);
      if (await fileExists(dbPath)) {
        await copyFile(dbPath, backupPath);
        await log(`Backup DB → ${backupPath}`);
      } else {
        await log(`Lewati backup DB (file tidak ada: ${dbPath})`);
      }
      await setStep(state, "backup_database", "ok");
    }

    await setStep(state, "git_pull", "running");
    const cmp = compareWithRemote(ROOT, branch);
    if (!cmp.available) {
      state.commitBefore = cmp.localShort;
      state.commitAfter = cmp.remoteShort;
      await setStep(state, "git_pull", "ok", "up-to-date");
      await log(`Sudah versi terbaru (${cmp.localShort}) — deploy dilewati`);
      state.status = "success";
      state.finishedAt = new Date().toISOString();
      state.error = null;
      await writeState(state);
      await writeUpdateCheckAvailable(
        false,
        cmp.branch,
        cmp.localShort,
        cmp.remoteShort,
        cmp.remoteMessage
      );
      await log("Deploy sukses (tidak ada perubahan)");
      return;
    }
    if (branch) {
      restoreGeneratedGitFiles();
      git(`checkout ${branch}`);
      git(`pull origin ${branch}`);
    } else {
      restoreGeneratedGitFiles();
      git("pull");
    }
    const afterPull = git("rev-parse --short HEAD");
    state.commitAfter = afterPull;
    await setStep(state, "git_pull", "ok", afterPull);
    await log(`Git pull selesai @ ${afterPull}`);

    await setStep(state, "npm_ci", "running");
    // devDependencies (typescript, tsx, drizzle-kit) diperlukan untuk build & ensure-schema
    run("npm ci --include=dev");
    await setStep(state, "npm_ci", "ok");
    await log("npm ci selesai");

    await setStep(state, "db_ensure_schema", "running");
    run("npm run db:migrate");
    await log(`db:migrate selesai (${isPostgresDriver() ? "PostgreSQL" : "SQLite"})`);

    await setStep(state, "db_ensure_schema", "ok");

    run("npm run uploads:ensure-dirs", { allowFail: true });
    await log("uploads:ensure-dirs selesai");

    await setStep(state, "npm_build", "running");
    run("npm run build");
    await setStep(state, "npm_build", "ok");
    await log("npm run build selesai");

    const useSystemd = isSystemdMode();
    const restartStepName = useSystemd ? "systemd_restart" : "pm2_restart";
    const workerRestartStepName = useSystemd ? "systemd_worker_restart" : "pm2_worker_restart";

    await setStep(state, restartStepName, "running");
    const webApp = resolveDeployPm2WebApp();
    const workerApp = resolveDeployPm2WorkerApp();

    if (process.platform === "win32") {
      await log(`Windows: lewati ${useSystemd ? 'systemd' : 'pm2'} restart (restart dev server manual jika perlu)`);
      await setStep(state, restartStepName, "ok", "skipped-windows");
      if (workerApp) {
        await setStep(state, workerRestartStepName, "ok", "skipped-windows");
      }
      state.status = "success";
      state.finishedAt = new Date().toISOString();
      state.error = null;
    } else {
      await setStep(state, restartStepName, "running", `${webApp} restart diminta`);
      if (workerApp) {
        await setStep(state, workerRestartStepName, "running", `${workerApp} restart diminta`);
      }

      let output: string;
      if (useSystemd) {
        await log(
          workerApp
            ? `Menjalankan systemd restart ${webApp} + worker ${workerApp}…`
            : `Menjalankan systemd restart ${webApp}…`
        );
        output = await restartSystemdServices(webApp, workerApp);
      } else {
        await log(
          workerApp
            ? `Menjalankan PM2 restart ${webApp} + worker ${workerApp}…`
            : `Menjalankan PM2 restart ${webApp}…`
        );
        output = await restartPm2Services();
      }

      if (output) {
        await log(`Output restart:\n${output.slice(-2_000)}`);
      }
      await setStep(state, restartStepName, "ok", `${webApp} restart terkonfirmasi`);
      if (workerApp) {
        await setStep(state, workerRestartStepName, "ok", `${workerApp} restart terkonfirmasi`);
      }
      state.status = "success";
      state.finishedAt = new Date().toISOString();
      state.error = null;
    }

    await writeState(state);
    const head = state.commitAfter ?? state.commitBefore;
    if (head && branch) {
      await writeUpdateCheckAvailable(false, branch, head, head, null);
    }
    await log("Deploy sukses");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.status = "failed";
    state.finishedAt = new Date().toISOString();
    state.error = message;
    for (const runningStep of state.steps.filter((s) => s.status === "running")) {
      runningStep.status = "failed";
      runningStep.detail = message.slice(0, 500);
    }
    await writeState(state);
    await log(`Deploy gagal: ${message}`);
    process.exitCode = 1;
  } finally {
    await unlink(LOCK_FILE).catch(() => {});
  }
}

main();
