import { assertEquals, assertThrows } from "@std/assert";
import {
  demuxDockerBuffer,
  demuxDockerFrames,
} from "../../src/docker/stream.ts";

function frame(streamType: number, payload: string): Uint8Array {
  const data = new TextEncoder().encode(payload);
  const out = new Uint8Array(8 + data.length);
  out[0] = streamType;
  new DataView(out.buffer).setUint32(4, data.length, false);
  out.set(data, 8);
  return out;
}

function concatAll(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

async function* chunked(
  buf: Uint8Array,
  size: number,
): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < buf.length; i += size) {
    yield buf.slice(i, i + size);
  }
}

Deno.test("demuxDockerBuffer parses single stdout frame", () => {
  const frames = demuxDockerBuffer(frame(1, "hello"));
  assertEquals(frames.length, 1);
  assertEquals(frames[0].stream, "stdout");
  assertEquals(new TextDecoder().decode(frames[0].data), "hello");
});

Deno.test("demuxDockerBuffer parses multiple frames incl stderr", () => {
  const buf = concatAll([frame(1, "out"), frame(2, "err")]);
  const frames = demuxDockerBuffer(buf);
  assertEquals(frames.map((f) => f.stream), ["stdout", "stderr"]);
  assertEquals(new TextDecoder().decode(frames[1].data), "err");
});

Deno.test("demuxDockerBuffer throws on trailing garbage", () => {
  assertThrows(() =>
    demuxDockerBuffer(concatAll([frame(1, "x"), new Uint8Array([1, 2])]))
  );
});

Deno.test("demuxDockerFrames handles 1-byte chunks", async () => {
  const buf = frame(1, "hello world");
  const out: string[] = [];
  for await (const f of demuxDockerFrames(chunked(buf, 1))) {
    out.push(new TextDecoder().decode(f.data));
  }
  assertEquals(out.join(""), "hello world");
});

Deno.test("demuxDockerFrames handles split header and payload across irregular chunks", async () => {
  const buf = concatAll([frame(1, "abc"), frame(2, "defgh"), frame(1, "ij")]);
  const chunks = [
    buf.slice(0, 3),
    buf.slice(3, 11),
    buf.slice(11, 12),
    buf.slice(12),
  ];
  async function* gen() {
    for (const c of chunks) yield c;
  }
  const frames: { stream: string; text: string }[] = [];
  for await (const f of demuxDockerFrames(gen())) {
    frames.push({ stream: f.stream, text: new TextDecoder().decode(f.data) });
  }
  assertEquals(frames, [
    { stream: "stdout", text: "abc" },
    { stream: "stderr", text: "defgh" },
    { stream: "stdout", text: "ij" },
  ]);
});

Deno.test("demuxDockerFrames throws when stream ends mid-frame", async () => {
  const buf = frame(1, "hello").slice(0, 10);
  let threw = false;
  try {
    for await (const _ of demuxDockerFrames(chunked(buf, 3))) {
      // consume
    }
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});
