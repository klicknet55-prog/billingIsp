import assert from "node:assert/strict";
import test from "node:test";
import { buildMikrotikL2tpClientScript } from "./mikrotik-script";

test("builds a copy-paste L2TP client command with the account credentials", () => {
  assert.equal(
    buildMikrotikL2tpClientScript({
      publicHost: "vpn.example.com",
      vpnUsername: "nm-example",
      password: "a_b-123",
    }),
    '/interface l2tp-client add name="l2tp-nm-example" connect-to="vpn.example.com" user="nm-example" password="a_b-123" use-ipsec=no add-default-route=no disabled=no'
  );
});

test("quotes RouterOS values and keeps interface names within the limit", () => {
  const script = buildMikrotikL2tpClientScript({
    publicHost: 'vpn"host',
    vpnUsername: `nm-${"x".repeat(40)}`,
    password: "pass\\word",
  });

  assert.match(script, /connect-to="vpn\\"host"/);
  assert.match(script, /password="pass\\\\word"/);
  assert.match(script, /name="[^"]{1,32}"/);
});
