export function canCancelRecordedPayment(
  method: string | null | undefined,
  creatorRole: string | null | undefined,
  createdAt: Date | null | undefined,
  now: Date = new Date()
): boolean {
  const normalizedMethod = method?.trim().toLowerCase();
  const allowedMethodOrCreator =
    normalizedMethod === "tunai" ||
    creatorRole === "owner" ||
    creatorRole === "admin";
  if (!allowedMethodOrCreator || !createdAt) return false;

  const cutoff = new Date(now);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 1);
  const lastDayOfMonth = new Date(
    Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)
  ).getUTCDate();
  cutoff.setUTCDate(Math.min(day, lastDayOfMonth));

  return createdAt.getTime() >= cutoff.getTime();
}
