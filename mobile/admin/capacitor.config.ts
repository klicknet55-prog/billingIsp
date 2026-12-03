import type { CapacitorConfig } from "@capacitor/cli";

const base = (
  process.env.CAPACITOR_SERVER_URL || "https://netmanage.tunnelhost.my.id"
).replace(/\/$/, "");
const isDevServer = base.startsWith("http://");

let appHost = "netmanage.tunnelhost.my.id";
try {
  appHost = new URL(base).hostname;
} catch {
  /* default */
}

const server: CapacitorConfig["server"] = {
  url: `${base}/login?nm_app=admin`,
  androidScheme: isDevServer ? "http" : "https",
  ...(isDevServer ? { cleartext: true } : {}),
  allowNavigation: [appHost, "*.tunnelhost.my.id"],
};

const config: CapacitorConfig = {
  appId: "id.tunnelhost.netmanage.admin",
  appName: "Admin.net",
  webDir: "www",
  server,
  android: {
    allowMixedContent: false,
    appendUserAgent: "Admin.netCapacitorShell/1",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 2000,
      backgroundColor: "#1e40af",
      showSpinner: true,
      spinnerColor: "#ffffff",
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#00000000",
      overlaysWebView: true,
    },
  },
};

export default config;
