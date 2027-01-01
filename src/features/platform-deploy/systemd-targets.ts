export function buildSystemdRestartArgs(webApp: string, workerApp: string | null): string[] {
  if (!/^[a-zA-Z0-9_.@-]+$/.test(webApp) || (workerApp && !/^[a-zA-Z0-9_.@-]+$/.test(workerApp))) {
    throw new Error("Nama systemd service tidak valid untuk restart.");
  }

  const services = workerApp ? [webApp, workerApp] : [webApp];
  return [
    `--unit=${webApp}-deploy-restart.service`,
    "--collect",
    "--wait",
    "--pipe",
    "/usr/bin/systemctl",
    "restart",
    ...services,
  ];
}
