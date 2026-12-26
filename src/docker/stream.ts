export interface DockerFrame {
  stream: "stdout" | "stderr";
  data: Uint8Array;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function readFrames(
  buffer: Uint8Array,
): { frames: DockerFrame[]; rest: Uint8Array } {
  const frames: DockerFrame[] = [];
  let offset = 0;
  while (buffer.length - offset >= 8) {
    const streamType = buffer[offset];
    const size = new DataView(
      buffer.buffer,
      buffer.byteOffset,
      buffer.byteLength,
    )
      .getUint32(offset + 4, false);
    if (buffer.length - offset - 8 < size) break;
    frames.push({
      stream: streamType === 2 ? "stderr" : "stdout",
      data: buffer.slice(offset + 8, offset + 8 + size),
    });
    offset += 8 + size;
  }
  return { frames, rest: buffer.slice(offset) };
}

export function demuxDockerBuffer(buf: Uint8Array): DockerFrame[] {
  const { frames, rest } = readFrames(buf);
  if (rest.length > 0) {
    throw new Error(`Incomplete Docker frame: ${rest.length} trailing bytes`);
  }
  return frames;
}

export async function* demuxDockerFrames(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<DockerFrame> {
  let buffer: Uint8Array = new Uint8Array(0);
  for await (const chunk of chunks) {
    buffer = concat(buffer, chunk);
    const { frames, rest } = readFrames(buffer);
    for (const frame of frames) yield frame;
    buffer = rest;
  }
  if (buffer.length > 0) {
    throw new Error("Docker stream ended mid-frame");
  }
}
