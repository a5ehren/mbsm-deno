import { assert, assertEquals } from "@std/assert";
import {
  BDS_IMAGE,
  buildContainerSpec,
  DEFAULT_CONTAINER_CONFIG,
  DEFAULT_NOFILE_LIMIT,
  parseContainerConfig,
} from "../../src/docker/spec.ts";
import { DEFAULT_HEALTHCHECK } from "../../src/bedrock/healthcheck.ts";

const baseInput = {
  id: "test",
  name: "Test",
  version: "LATEST",
  memoryMb: 1024,
  gamePort: 19132,
  udpStart: 20000,
  transport: "nethernet" as const,
  healthcheck: DEFAULT_HEALTHCHECK,
};

Deno.test("default spec uses bare image, unless-stopped, core env only", () => {
  const spec = buildContainerSpec(baseInput, "/data/test");
  assertEquals(spec.Image, BDS_IMAGE);
  assertEquals(spec.HostConfig?.RestartPolicy?.Name, "unless-stopped");
  assertEquals(spec.Env, [
    "EULA=TRUE",
    "VERSION=LATEST",
    "SERVER_PORT=19132",
    "SERVER_NAME=Test",
    "TRANSPORT=nethernet",
    "SERVER_UDP_PORTS=20000-20015:20000-20015",
  ]);
});

Deno.test("OpenStdin set, Tty unset, nofile ulimit default 65536", () => {
  const spec = buildContainerSpec(baseInput, "/data/test");
  assertEquals(spec.OpenStdin, true);
  assertEquals((spec as { Tty?: boolean }).Tty, undefined);
  assertEquals(spec.HostConfig?.Ulimits, [
    { Name: "nofile", Soft: DEFAULT_NOFILE_LIMIT, Hard: DEFAULT_NOFILE_LIMIT },
  ]);
  assertEquals(DEFAULT_NOFILE_LIMIT, 65536);
});

Deno.test("nofileLimit 0 omits Ulimits", () => {
  const spec = buildContainerSpec(
    {
      ...baseInput,
      containerConfig: { ...DEFAULT_CONTAINER_CONFIG, nofileLimit: 0 },
    },
    "/data/test",
  );
  assertEquals(spec.HostConfig?.Ulimits, undefined);
});

Deno.test("raknet transport omits SERVER_UDP_PORTS", () => {
  const spec = buildContainerSpec(
    { ...baseInput, transport: "raknet" as const },
    "/data/test",
  );
  assert(spec.Env!.includes("TRANSPORT=raknet"));
  assert(!spec.Env!.some((e) => e.startsWith("SERVER_UDP_PORTS=")));
});

Deno.test("SERVER_PUBLIC_IP from server.publicIp", () => {
  const spec = buildContainerSpec(
    { ...baseInput, publicIp: "192.168.1.10" },
    "/data/test",
  );
  assert(spec.Env!.includes("SERVER_PUBLIC_IP=192.168.1.10"));
});

Deno.test("containerConfig.publicIp overrides server.publicIp", () => {
  const spec = buildContainerSpec(
    {
      ...baseInput,
      publicIp: "192.168.1.10",
      containerConfig: { ...DEFAULT_CONTAINER_CONFIG, publicIp: "10.0.0.5" },
    },
    "/data/test",
  );
  assert(spec.Env!.includes("SERVER_PUBLIC_IP=10.0.0.5"));
  assert(!spec.Env!.includes("SERVER_PUBLIC_IP=192.168.1.10"));
});

Deno.test("no SERVER_PUBLIC_IP when both empty", () => {
  const spec = buildContainerSpec(baseInput, "/data/test");
  assert(!spec.Env!.some((e) => e.startsWith("SERVER_PUBLIC_IP=")));
});

Deno.test("custom imageTag produces tagged image", () => {
  const spec = buildContainerSpec(
    {
      ...baseInput,
      containerConfig: {
        ...DEFAULT_CONTAINER_CONFIG,
        imageTag: "2026.4.1",
      },
    },
    "/data/test",
  );
  assertEquals(spec.Image, `${BDS_IMAGE}:2026.4.1`);
  const latest = buildContainerSpec(
    {
      ...baseInput,
      containerConfig: { ...DEFAULT_CONTAINER_CONFIG, imageTag: "latest" },
    },
    "/data/test",
  );
  assertEquals(latest.Image, BDS_IMAGE);
});

Deno.test("restartPolicy honored", () => {
  for (
    const policy of ["unless-stopped", "always", "on-failure", "no"] as const
  ) {
    const spec = buildContainerSpec(
      {
        ...baseInput,
        containerConfig: { ...DEFAULT_CONTAINER_CONFIG, restartPolicy: policy },
      },
      "/data/test",
    );
    assertEquals(spec.HostConfig?.RestartPolicy?.Name, policy);
  }
});

Deno.test("env vars appended sorted, reserved keys skipped, empties skipped", () => {
  const spec = buildContainerSpec(
    {
      ...baseInput,
      containerConfig: {
        ...DEFAULT_CONTAINER_CONFIG,
        env: {
          TZ: "America/New_York",
          OPS: "1234",
          EULA: "FALSE", // reserved — must be skipped
          VERSION: "1.0", // reserved
          SERVER_PUBLIC_IP: "1.2.3.4", // reserved — managed centrally
          EMPTY: "",
        },
      },
    },
    "/data/test",
  );
  assert(spec.Env!.includes("TZ=America/New_York"));
  assert(spec.Env!.includes("OPS=1234"));
  assert(!spec.Env!.some((e) => e.startsWith("EULA=FALSE")));
  assert(!spec.Env!.some((e) => e.startsWith("VERSION=1.0")));
  assert(!spec.Env!.some((e) => e.startsWith("SERVER_PUBLIC_IP=1.2.3.4")));
  assert(!spec.Env!.some((e) => e.startsWith("EMPTY")));
  assertEquals(spec.Env![0], "EULA=TRUE"); // core env first, managed values win
  assert(spec.Env!.includes("VERSION=LATEST"));
  assert(
    spec.Env!.indexOf("OPS=1234") < spec.Env!.indexOf("TZ=America/New_York"),
  );
});

Deno.test("parseContainerConfig handles empty/corrupt/valid input", () => {
  assertEquals(parseContainerConfig(undefined), DEFAULT_CONTAINER_CONFIG);
  assertEquals(parseContainerConfig(""), DEFAULT_CONTAINER_CONFIG);
  assertEquals(parseContainerConfig("not json"), DEFAULT_CONTAINER_CONFIG);
  assertEquals(parseContainerConfig("[]"), DEFAULT_CONTAINER_CONFIG);
  const parsed = parseContainerConfig(
    '{"imageTag":"stable","env":{"TZ":"UTC"}}',
  );
  assertEquals(parsed.imageTag, "stable");
  assertEquals(parsed.env, { TZ: "UTC" });
  assertEquals(parsed.restartPolicy, "unless-stopped");
  assertEquals(parsed.nofileLimit, DEFAULT_NOFILE_LIMIT);
  assertEquals(parsed.publicIp, "");
});

Deno.test("parseContainerConfig validates nofileLimit and publicIp", () => {
  const parsed = parseContainerConfig(
    '{"nofileLimit":1024,"publicIp":"192.168.1.5"}',
  );
  assertEquals(parsed.nofileLimit, 1024);
  assertEquals(parsed.publicIp, "192.168.1.5");
  // invalid values fall back to defaults entirely
  assertEquals(
    parseContainerConfig('{"nofileLimit":512}'),
    DEFAULT_CONTAINER_CONFIG,
  );
  assertEquals(
    parseContainerConfig('{"publicIp":"not-an-ip"}'),
    DEFAULT_CONTAINER_CONFIG,
  );
});
