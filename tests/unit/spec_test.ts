import { assert, assertEquals } from "@std/assert";
import {
  BDS_IMAGE,
  buildContainerSpec,
  DEFAULT_CONTAINER_CONFIG,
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
  ]);
});

Deno.test("custom imageTag produces tagged image", () => {
  const spec = buildContainerSpec(
    {
      ...baseInput,
      containerConfig: {
        ...DEFAULT_CONTAINER_CONFIG,
        imageTag: "2026.4.1",
        env: {},
      },
    },
    "/data/test",
  );
  assertEquals(spec.Image, `${BDS_IMAGE}:2026.4.1`);
  // "latest" still yields the untagged image
  const latest = buildContainerSpec(
    {
      ...baseInput,
      containerConfig: {
        imageTag: "latest",
        restartPolicy: "unless-stopped",
        env: {},
      },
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
        containerConfig: { imageTag: "latest", restartPolicy: policy, env: {} },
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
        imageTag: "latest",
        restartPolicy: "unless-stopped",
        env: {
          TZ: "America/New_York",
          OPS: "1234",
          EULA: "FALSE", // reserved — must be skipped
          VERSION: "1.0", // reserved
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
  assert(!spec.Env!.some((e) => e.startsWith("EMPTY")));
  assertEquals(spec.Env![0], "EULA=TRUE"); // core env first, managed values win
  assert(spec.Env!.includes("VERSION=LATEST"));
  // sorted: OPS before TZ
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
});
