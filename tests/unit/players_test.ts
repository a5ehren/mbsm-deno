import { assert, assertEquals } from "@std/assert";
import {
  parsePlayerListOutput,
  PlayerService,
  sanitizeCommandInput,
  sanitizePlayerName,
} from "../../src/bedrock/players.ts";
import { AppError } from "../../src/errors.ts";

Deno.test("parsePlayerListOutput basic", () => {
  const out = "There are 2/10 players online:\nSteve, Alex\n";
  const parsed = parsePlayerListOutput(out);
  assertEquals(parsed.count, 2);
  assertEquals(parsed.max, 10);
  assertEquals(parsed.players, ["Steve", "Alex"]);
});

Deno.test("parsePlayerListOutput zero players", () => {
  const parsed = parsePlayerListOutput("There are 0/10 players online:\n");
  assertEquals(parsed.count, 0);
  assertEquals(parsed.players, []);
});

Deno.test("parsePlayerListOutput handles spaces in gamertags", () => {
  const parsed = parsePlayerListOutput(
    "There are 2/10 players online:\nCool Steve, Mad Max 3000",
  );
  assertEquals(parsed.players, ["Cool Steve", "Mad Max 3000"]);
});

Deno.test("parsePlayerListOutput handles timestamp/log prefixes", () => {
  const out =
    "[12:34:56 INFO] There are 1/10 players online:\n[12:34:56 INFO] Steve\n";
  const parsed = parsePlayerListOutput(out);
  assertEquals(parsed.count, 1);
  assertEquals(parsed.players, ["Steve"]);
});

Deno.test("parsePlayerListOutput unrecognized output yields empty", () => {
  assertEquals(parsePlayerListOutput("random noise"), {
    count: 0,
    max: 0,
    players: [],
  });
});

Deno.test("sanitizeCommandInput rejects control chars and empty", () => {
  assertEquals(sanitizeCommandInput("say hi"), "say hi");
  for (const bad of ["", "a\nb", "a\rb", "a\0b", "a\x07b", "a\x7fb"]) {
    try {
      sanitizeCommandInput(bad);
      throw new Error(`expected rejection for ${JSON.stringify(bad)}`);
    } catch (err) {
      assertEquals((err as AppError).status, 400);
      assertEquals((err as AppError).code, "VALIDATION_ERROR");
    }
  }
});

Deno.test("sanitizePlayerName rejects quotes, backslash, too long, control chars", () => {
  assertEquals(sanitizePlayerName("Mad Max 3000"), "Mad Max 3000");
  for (const bad of ["", "a".repeat(65), 'a"b', "a\\b", "a\nb"]) {
    try {
      sanitizePlayerName(bad);
      throw new Error(`expected rejection for ${JSON.stringify(bad)}`);
    } catch (err) {
      assertEquals((err as AppError).status, 400);
    }
  }
});

function fakeService(opts: { fetchFn?: typeof fetch } = {}) {
  // minimal stub lifecycle/docker/hub
  const lifecycle = {
    getServer: () => Promise.resolve({ id: "s", container_id: "c" }),
    getServerDir: () => Promise.resolve("/tmp/nope"),
  } as never;
  const docker = {
    execCommand: () =>
      Promise.resolve({
        exitCode: 0,
        output: "There are 1/10 players online:\nSteve\n",
      }),
  } as never;
  const hub = { emit: () => {} } as never;
  return new PlayerService(lifecycle, docker, hub, {
    fetchFn: opts.fetchFn,
    cacheTtlMs: 1000,
    profileTimeoutMs: 50,
  });
}

Deno.test("listPlayers enriches with xuid and caches", async () => {
  let calls = 0;
  const fetchFn = (() => {
    calls++;
    return Promise.resolve(
      new Response(JSON.stringify({ gamertag: "Steve", xuid: "12345" }), {
        status: 200,
      }),
    );
  }) as typeof fetch;
  const service = fakeService({ fetchFn });
  const first = await service.listPlayers("s");
  assertEquals(first.players[0].xuid, "12345");
  const second = await service.listPlayers("s");
  assertEquals(second.players[0].xuid, "12345");
  assertEquals(calls, 1, "profile lookup should be cached");
});

Deno.test("listPlayers gracefully falls back on non-200 and network errors", async () => {
  const fail404 =
    (() =>
      Promise.resolve(new Response("nope", { status: 404 }))) as typeof fetch;
  const service = fakeService({ fetchFn: fail404 });
  const result = await service.listPlayers("s");
  assertEquals(result.players[0].name, "Steve");
  assertEquals(result.players[0].xuid, undefined);

  const failing =
    (() => Promise.reject(new Error("network down"))) as typeof fetch;
  const service2 = fakeService({ fetchFn: failing });
  const result2 = await service2.listPlayers("s");
  assertEquals(result2.players[0].xuid, undefined);
});

Deno.test("listPlayers falls back on timeout", async () => {
  const slow =
    ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response("{}")), 5000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("aborted", "AbortError"));
        });
      })) as typeof fetch;
  const service = fakeService({ fetchFn: slow });
  const start = Date.now();
  const result = await service.listPlayers("s");
  assert(Date.now() - start < 2000, "should not hang");
  assertEquals(result.players[0].xuid, undefined);
});

Deno.test("cache expiry refetches", async () => {
  let calls = 0;
  const fetchFn = (() => {
    calls++;
    return Promise.resolve(
      new Response(JSON.stringify({ gamertag: "Steve", xuid: "x" }), {
        status: 200,
      }),
    );
  }) as typeof fetch;
  const lifecycle = {
    getServer: () => Promise.resolve({ id: "s", container_id: "c" }),
    getServerDir: () => Promise.resolve("/tmp/nope"),
  } as never;
  const docker = {
    execCommand: () =>
      Promise.resolve({
        exitCode: 0,
        output: "There are 1/10 players online:\nSteve\n",
      }),
  } as never;
  const hub = { emit: () => {} } as never;
  const service = new PlayerService(lifecycle, docker, hub, {
    fetchFn,
    cacheTtlMs: 20,
    profileTimeoutMs: 50,
  });
  await service.listPlayers("s");
  await new Promise((r) => setTimeout(r, 40));
  await service.listPlayers("s");
  assertEquals(calls, 2, "expired cache should refetch");
});
