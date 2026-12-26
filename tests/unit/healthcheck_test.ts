import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  buildDockerHealthcheck,
  DEFAULT_HEALTHCHECK,
  HealthcheckConfigSchema,
} from "../../src/bedrock/healthcheck.ts";

Deno.test("auto mode builds CMD-SHELL curl/mc-monitor test with ns timings", () => {
  const hc = buildDockerHealthcheck(DEFAULT_HEALTHCHECK);
  assertEquals(hc.Test[0], "CMD-SHELL");
  assert(hc.Test[1].includes("mc-monitor status-bedrock"), hc.Test[1]);
  assert(hc.Test[1].includes("/v1/join"), hc.Test[1]);
  assertEquals(hc.Interval, 30 * 1e9);
  assertEquals(hc.Timeout, 10 * 1e9);
  assertEquals(hc.Retries, 3);
  assertEquals(hc.StartPeriod, 60 * 1e9);
});

Deno.test("disabled mode produces NONE test", () => {
  const hc = buildDockerHealthcheck({
    ...DEFAULT_HEALTHCHECK,
    mode: "disabled",
  });
  assertEquals(hc.Test, ["NONE"]);
  assertEquals(hc.Interval, undefined);
});

Deno.test("custom string test becomes CMD-SHELL", () => {
  const hc = buildDockerHealthcheck({
    ...DEFAULT_HEALTHCHECK,
    mode: "custom",
    test: "echo ok",
  });
  assertEquals(hc.Test, ["CMD-SHELL", "echo ok"]);
});

Deno.test("custom array test passed verbatim", () => {
  const hc = buildDockerHealthcheck({
    ...DEFAULT_HEALTHCHECK,
    mode: "custom",
    test: ["CMD", "a", "b"],
  });
  assertEquals(hc.Test, ["CMD", "a", "b"]);
});

Deno.test("schema rejects custom mode without test", () => {
  assertThrows(() =>
    HealthcheckConfigSchema.parse({
      mode: "custom",
      interval: 30,
      timeout: 10,
      retries: 3,
      startPeriod: 60,
    })
  );
});

Deno.test("schema enforces ranges and applies defaults", () => {
  assertThrows(() =>
    HealthcheckConfigSchema.parse({ mode: "auto", interval: 1 })
  );
  const parsed = HealthcheckConfigSchema.parse({ mode: "auto" });
  assertEquals(parsed.interval, 30);
  assertEquals(parsed.startPeriod, 60);
});
