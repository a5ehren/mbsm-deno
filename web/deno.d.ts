// Minimal Deno global stub for type-checking the backend types reachable from
// src/app.ts with plain tsc (web:check). Runtime types are not needed — the
// backend never runs under tsc — this only needs to satisfy the type positions
// and value usages that appear in the import graph.
declare namespace Deno {
  interface FileInfo {
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
    size: number;
    mtime: Date | null;
    atime: Date | null;
    birthtime: Date | null;
    mode: number | null;
  }

  interface DirEntry {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
  }

  enum SeekMode {
    Start = 0,
    Current = 1,
    End = 2,
  }

  interface FsFile {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    stat(): Promise<FileInfo>;
    seek(offset: number | bigint, whence: SeekMode): Promise<number>;
    read(p: Uint8Array): Promise<number | null>;
    write(p: Uint8Array): Promise<number>;
    close(): void;
  }

  interface OpenOptions {
    read?: boolean;
    write?: boolean;
    create?: boolean;
    truncate?: boolean;
    append?: boolean;
    createNew?: boolean;
  }

  interface MkdirOptions {
    recursive?: boolean;
    mode?: number;
  }

  interface RemoveOptions {
    recursive?: boolean;
  }

  namespace errors {
    class NotFound extends Error {}
  }

  namespace build {
    const os: string;
    const arch: string;
  }

  namespace env {
    function get(key: string): string | undefined;
    function set(key: string, value: string): void;
    function toObject(): Record<string, string>;
  }

  function stat(path: string): Promise<FileInfo>;
  function lstat(path: string): Promise<FileInfo>;
  function readDir(path: string): AsyncIterable<DirEntry>;
  function realPath(path: string): Promise<string>;
  function mkdir(path: string, options?: MkdirOptions): Promise<void>;
  function remove(path: string, options?: RemoveOptions): Promise<void>;
  function rename(oldpath: string, newpath: string): Promise<void>;
  function copyFile(fromPath: string, toPath: string): Promise<void>;
  function open(path: string, options?: OpenOptions): Promise<FsFile>;
  function readTextFile(path: string): Promise<string>;
  function writeTextFile(path: string, data: string): Promise<void>;
}
