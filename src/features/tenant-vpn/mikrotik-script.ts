export interface MikrotikL2tpScriptInput {
  publicHost: string;
  vpnUsername: string;
  password: string;
}

function quoteRouterOsValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function buildMikrotikL2tpClientScript({
  publicHost,
  vpnUsername,
  password,
}: MikrotikL2tpScriptInput): string {
  const name = `l2tp-${vpnUsername}`.slice(0, 32);

  return [
    "/interface l2tp-client add",
    `name=${quoteRouterOsValue(name)}`,
    `connect-to=${quoteRouterOsValue(publicHost)}`,
    `user=${quoteRouterOsValue(vpnUsername)}`,
    `password=${quoteRouterOsValue(password)}`,
    "use-ipsec=no",
    "add-default-route=no",
    "disabled=no",
  ].join(" ");
}
