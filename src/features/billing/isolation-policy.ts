export function isAutoIsolationEligibleStatus(status: string): boolean {
  return status === "open" || status === "partial" || status === "tunggakan";
}
