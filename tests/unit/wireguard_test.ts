import { assert, assertEquals } from "@std/assert";
import { generateWireguardConfigs } from "../../src/bedrock/wireguard.ts";

const settings = {
  public_ip: "203.0.113.10",
  wg_public_iface: "eth0",
  wg_interface: "wg0",
  wg_home_ip: "10.8.0.2",
};

Deno.test("vps config contains DNAT and MASQUERADE rules for all servers", () => {
  const { vps } = generateWireguardConfigs(settings, [
    { id: "a", name: "alpha", gamePort: 19132, udpStart: 20000 },
    { id: "b", name: "beta", gamePort: 19133, udpStart: 20016 },
  ]);
  assert(
    vps.includes(
      "iptables -t nat -A PREROUTING -i eth0 -p tcp --dport 19132 -j DNAT --to-destination 10.8.0.2:19132",
    ),
  );
  assert(vps.includes("-p udp --dport 19133 -j DNAT"));
  assert(vps.includes("-p udp --dport 20000:20015 -j DNAT"));
  assert(vps.includes("-p udp --dport 20016:20031 -j DNAT"));
  assert(vps.includes("MASQUERADE"));
  assert(vps.includes("PostDown"));
  assert(vps.includes("ListenPort = 51820"));
});

Deno.test("home config uses public ip endpoint", () => {
  const { home } = generateWireguardConfigs(settings, []);
  assert(home.includes("Endpoint = 203.0.113.10:51820"));
  assert(home.includes("Address = 10.8.0.2/24"));
});

Deno.test("summary lists server port blocks", () => {
  const { summary } = generateWireguardConfigs(settings, [
    { id: "a", name: "alpha", gamePort: 19132, udpStart: 20000 },
  ]);
  assertEquals(summary.servers, [
    { id: "a", name: "alpha", gamePort: 19132, udpStart: 20000, udpEnd: 20015 },
  ]);
});

Deno.test("empty public ip falls back to placeholder endpoint", () => {
  const { home } = generateWireguardConfigs({ ...settings, public_ip: "" }, []);
  assert(home.includes("<VPS_PUBLIC_IP>"));
});
