export function appStartedAfterRestartRequest(
  restartRequestedAt: string | null,
  appStartedAt: number
): boolean {
  if (!restartRequestedAt || !Number.isFinite(appStartedAt)) return false;

  const requestedAt = Date.parse(restartRequestedAt);
  return Number.isFinite(requestedAt) && appStartedAt >= requestedAt;
}
