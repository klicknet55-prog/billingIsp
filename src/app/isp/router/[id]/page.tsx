import { unstable_noStore as noStore } from "next/cache";
import { notFound } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  RefreshCw,
  Router as RouterIcon,
  Wifi,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { listPelanggan, type PelangganRow } from "@/features/customers/service";
import {
  getRouterConnectionSnapshots,
  getRouterForTenant,
  getRouterStatusSnapshot,
} from "@/features/routers/service";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

function formatBytes(bytes: number | undefined) {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(
    bytes / 1024 ** unitIndex
  )} ${units[unitIndex]}`;
}

function CustomerPanel({
  title,
  description,
  rows,
  routerId,
  emptyLabel,
}: {
  title: string;
  description: string;
  rows: PelangganRow[];
  routerId: string;
  emptyLabel: string;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-base">{title}</CardTitle>
          <Badge variant="outline">{rows.length}</Badge>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyLabel}</p>
        ) : (
          <div className="space-y-3">
            {rows.slice(0, 8).map((customer) => (
              <div key={customer.id} className="flex min-w-0 items-center justify-between gap-3 text-sm">
                <Link
                  href={`/dashboard/pelanggan/${encodeURIComponent(customer.id)}`}
                  className="min-w-0 truncate font-medium hover:text-primary hover:underline"
                >
                  {customer.nama}
                </Link>
                <span className="shrink-0 truncate text-xs text-muted-foreground">
                  {customer.connectionUsername || customer.connectionType.toUpperCase()}
                </span>
              </div>
            ))}
            {rows.length > 8 && (
              <p className="text-xs text-muted-foreground">Menampilkan 8 dari {rows.length} pelanggan.</p>
            )}
          </div>
        )}
        <Button asChild variant="link" size="sm" className="mt-3 h-auto p-0">
          <Link href={`/dashboard/pelanggan?routerId=${encodeURIComponent(routerId)}`}>
            Lihat daftar pelanggan
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export default async function RouterDashboardPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  noStore();
  const user = await requireUser(["owner", "admin", "teknisi"]);
  const { id } = await params;
  const router = await getRouterForTenant(user.tenantId!, id);
  if (!router) notFound();

  const [customers, status] = await Promise.all([
    listPelanggan(user.tenantId!, router.id),
    getRouterStatusSnapshot(user.tenantId!, router.id),
  ]);
  if (!status) notFound();

  const connectionTypes = [...new Set(customers.map((customer) => customer.connectionType))];
  const connectionSnapshot = await getRouterConnectionSnapshots(
    user.tenantId!,
    router.id,
    connectionTypes
  );
  if (!connectionSnapshot) notFound();

  const connectionByCustomerLogin = new Map(
    connectionSnapshot.connections.map((connection) => [
      `${connection.connectionType}:${connection.username}`,
      connection,
    ])
  );
  const getCustomerConnection = (customer: PelangganRow) =>
    customer.connectionUsername
      ? connectionByCustomerLogin.get(
          `${customer.connectionType}:${customer.connectionUsername.trim()}`
        )
      : undefined;
  const activeCustomers = customers.filter((customer) => {
    const connection = getCustomerConnection(customer);
    return connection?.isOnline && !connection.disabled;
  });
  const isolatedCustomers = customers.filter(
    (customer) => getCustomerConnection(customer)?.disabled
  );
  const outageCustomers = customers.filter((customer) => {
    const connection = getCustomerConnection(customer);
    return connection && !connection.isOnline && !connection.disabled;
  });
  const failedConnectionTypes = new Set(
    connectionSnapshot.errors.map((error) => error.connectionType)
  );
  const unknownCustomerCount = customers.filter(
    (customer) =>
      !getCustomerConnection(customer) && !failedConnectionTypes.has(customer.connectionType)
  ).length;
  const system = status.system;
  const hasSystemData = system
    ? Object.values(system).some((value) => value !== undefined)
    : false;

  const systemRows = [
    { label: "RouterOS", value: system?.version ?? "—" },
    { label: "Board", value: system?.boardName ?? "—" },
    {
      label: "Platform / arsitektur",
      value: [system?.platform, system?.architectureName].filter(Boolean).join(" / ") || "—",
    },
    { label: "Uptime", value: status.uptime ?? "—" },
    {
      label: "CPU",
      value: system?.cpu
        ? `${system.cpu}${system.cpuLoad === undefined ? "" : ` · ${system.cpuLoad}%`}`
        : system?.cpuLoad === undefined
          ? "—"
          : `${system.cpuLoad}%`,
    },
    {
      label: "Memori bebas / total",
      value:
        system?.freeMemoryBytes === undefined && system?.totalMemoryBytes === undefined
          ? "—"
          : `${formatBytes(system.freeMemoryBytes)} / ${formatBytes(system.totalMemoryBytes)}`,
    },
    {
      label: "Penyimpanan bebas / total",
      value:
        system?.freeStorageBytes === undefined && system?.totalStorageBytes === undefined
          ? "—"
          : `${formatBytes(system.freeStorageBytes)} / ${formatBytes(system.totalStorageBytes)}`,
    },
    {
      label: "Sesi PPPoE aktif",
      value: status.activeSessions === null ? "—" : String(status.activeSessions),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={router.nama}
        description={`${router.ipAddress}:${router.apiPort} · Dashboard sistem MikroTik`}
        action={
          <div className="flex gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/dashboard/router">
                <ArrowLeft />
                Kembali
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/dashboard/router/${encodeURIComponent(router.id)}`}>
                <RefreshCw />
                Refresh
              </Link>
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex items-center gap-3">
            <RouterIcon className="size-5 text-muted-foreground" />
            <div>
              <p className="font-medium">{router.nama}</p>
              <p className="text-sm text-muted-foreground">
                {router.connectionMode === "rest" ? "REST API" : "Legacy API"}
              </p>
            </div>
          </div>
          <Badge variant={status.online ? "success" : "destructive"}>
            {status.online ? "Online" : "Offline"}
          </Badge>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard compact label="Pelanggan aktif" value={activeCustomers.length} icon={Wifi} />
        <StatCard compact label="Pelanggan terisolir" value={isolatedCustomers.length} icon={WifiOff} />
        <StatCard compact label="Gangguan jaringan" value={outageCustomers.length} icon={AlertTriangle} />
      </div>

      {connectionSnapshot.errors.length > 0 && (
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardContent className="space-y-2 p-4 text-sm">
            <p className="font-medium text-amber-800 dark:text-amber-300">
              Status koneksi sebagian pelanggan tidak dapat dibaca dari MikroTik.
            </p>
            {connectionSnapshot.errors.map((error) => (
              <p key={error.connectionType} className="text-muted-foreground">
                {error.connectionType.toUpperCase()}: {error.message}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {unknownCustomerCount > 0 && (
        <p className="text-sm text-muted-foreground">
          {unknownCustomerCount} pelanggan tidak ditemukan di daftar akun MikroTik atau belum memiliki
          username koneksi, sehingga tidak dimasukkan ke kategori status.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sistem MikroTik</CardTitle>
          <CardDescription>
            {status.online
              ? "Informasi sumber daya terbaru dari router."
              : status.error || "Router sedang offline; informasi sistem tidak tersedia."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {hasSystemData ? (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {systemRows.map((row) => (
                <div key={row.label} className="min-w-0 rounded-lg border p-3">
                  <dt className="text-xs text-muted-foreground">{row.label}</dt>
                  <dd className="mt-1 break-words text-sm font-medium">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">
              Data sistem belum tersedia. Pastikan router dapat dijangkau dan akun API memiliki izin baca.
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <CustomerPanel
          title="Pelanggan aktif"
          description="Akun MikroTik dengan sesi koneksi yang aktif saat ini."
          rows={activeCustomers}
          routerId={router.id}
          emptyLabel="Belum ada pelanggan aktif pada router ini."
        />
        <CustomerPanel
          title="Pelanggan terisolir"
          description="Akun PPPoE atau Hotspot yang dinonaktifkan di MikroTik."
          rows={isolatedCustomers}
          routerId={router.id}
          emptyLabel="Tidak ada pelanggan terisolir pada router ini."
        />
        <CustomerPanel
          title="Pelanggan gangguan jaringan"
          description="Akun yang tidak dinonaktifkan dan tidak memiliki sesi koneksi aktif."
          rows={outageCustomers}
          routerId={router.id}
          emptyLabel="Tidak ada pelanggan offline pada router ini."
        />
      </div>
    </div>
  );
}
