import {
  configure,
  TextReader,
  Uint8ArrayWriter,
  ZipWriter,
} from "@zip.js/zip.js";

configure({ useWebWorkers: false });

export async function makeZip(
  entries: Record<string, string>,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for (const [name, content] of Object.entries(entries)) {
    await writer.add(name, new TextReader(content));
  }
  const data = await writer.close();
  return new Uint8Array(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  ) as Uint8Array<ArrayBuffer>;
}

export function packManifest(opts: {
  uuid: string;
  name: string;
  type: string;
  deps?: string[];
  jsonc?: boolean;
}): string {
  const deps = opts.deps?.length
    ? `"dependencies": [${
      opts.deps.map((u) => `{ "uuid": "${u}" }`).join(",")
    }],`
    : "";
  const base = `"format_version": 2,
    "header": {
      "uuid": "${opts.uuid}",
      "name": "${opts.name}",
      "description": "${opts.name} description",
      "version": [1, 0, 0],
    },
    "modules": [{ "type": "${opts.type}", "uuid": "00000000-0000-0000-0000-0000000000aa", "version": [1, 0, 0] }],
    ${deps}`;
  if (opts.jsonc) {
    return `// leading comment
{
  ${base}
  // trailing comment before close
}
`;
  }
  return `{${base}}`;
}
