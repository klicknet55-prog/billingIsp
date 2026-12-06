export type RouterConnectionMode = "rest" | "legacy_api";

export interface RouterCredentials {
  connectionMode: RouterConnectionMode;
  ipAddress: string;
  apiPort: string;
  username: string;
  password: string;
}

export interface RouterStatus {
  online: boolean;
  uptime?: string;
  activeUsers?: number;
  system?: RouterSystemInfo;
  /** Pesan diagnosa saat online=false */
  error?: string;
}

export interface RouterSystemInfo {
  version?: string;
  boardName?: string;
  architectureName?: string;
  platform?: string;
  cpu?: string;
  cpuLoad?: number;
  freeMemoryBytes?: number;
  totalMemoryBytes?: number;
  freeStorageBytes?: number;
  totalStorageBytes?: number;
}

export function parseRouterOsNumber(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Opsi probe status — `quiet` menekan log error untuk kegagalan koneksi yang diharapkan. */
export interface MikrotikStatusOptions {
  quiet?: boolean;
}

export interface PppoeSecretInput {
  username: string;
  password: string;
  profile: string;
  remoteAddress?: string;
  comment?: string;
}

export interface HotspotUserInput {
  username: string;
  password: string;
  profile: string;
  comment?: string;
}

export type ModemMapStatus = "aktif" | "isolir" | "gangguan" | "unknown";

export interface ConnectionSnapshot {
  username: string;
  disabled: boolean;
  isOnline: boolean;
}

/**
 * Kontrak komunikasi dengan Mikrotik RouterOS.
 * Implementasi nyata (REST/SSH) tinggal mengikuti interface ini.
 */
export interface MikrotikClient {
  getStatus(router: RouterCredentials, opts?: MikrotikStatusOptions): Promise<RouterStatus>;
  /** Daftar nama profile PPPoE atau Hotspot dari router. */
  listProfiles(
    router: RouterCredentials,
    type: "pppoe" | "hotspot"
  ): Promise<string[]>;
  upsertPppoeSecret(router: RouterCredentials, input: PppoeSecretInput): Promise<void>;
  upsertHotspotUser(router: RouterCredentials, input: HotspotUserInput): Promise<void>;
  /** Isolir pelanggan: putus sesi aktif + disable user di Mikrotik. */
  isolate(
    router: RouterCredentials,
    ref: { connectionType: "pppoe" | "hotspot"; username: string }
  ): Promise<void>;
  /** Aktifkan kembali koneksi pelanggan. */
  activate(
    router: RouterCredentials,
    ref: { connectionType: "pppoe" | "hotspot"; username: string }
  ): Promise<void>;
  /** Hapus secret PPPoE atau user Hotspot dari router. */
  removeConnectionUser(
    router: RouterCredentials,
    ref: { connectionType: "pppoe" | "hotspot"; username: string }
  ): Promise<{ removed: boolean; exists: boolean }>;
  /** Cek apakah username PPPoE/Hotspot sudah ada di router. */
  connectionUserExists(
    router: RouterCredentials,
    ref: { connectionType: "pppoe" | "hotspot"; username: string }
  ): Promise<boolean>;
  /** Snapshot secret/user + sesi aktif per router (batch, bukan per pelanggan). */
  snapshotConnections(
    router: RouterCredentials,
    type: "pppoe" | "hotspot"
  ): Promise<ConnectionSnapshot[]>;
}
