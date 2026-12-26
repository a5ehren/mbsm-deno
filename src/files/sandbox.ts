import path from "node:path";
import { AppError } from "../errors.ts";

export function assertSafeName(name: string): string {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw new AppError(400, `Invalid name: ${name}`, "INVALID_NAME");
  }
  return name;
}

function escapeError(): AppError {
  return new AppError(400, "Path escapes root directory", "PATH_ESCAPE");
}

function isContained(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

export async function resolveSafePath(
  rootDir: string,
  userRelPath?: string,
): Promise<string> {
  const rel = userRelPath ?? "";
  if (rel.includes("\0")) throw escapeError();
  if (/^[A-Za-z]:/.test(rel)) throw escapeError();
  if (/^\\\\/.test(rel)) throw escapeError();

  const canonicalRoot = await Deno.realPath(rootDir);

  if (!rel || rel === "/" || rel === ".") return canonicalRoot;

  if (path.isAbsolute(rel) || rel.startsWith("/") || rel.startsWith("\\")) {
    throw escapeError();
  }

  const target = path.resolve(canonicalRoot, rel);
  if (!isContained(canonicalRoot, target)) throw escapeError();

  // walk up to nearest existing ancestor
  let ancestor = target;
  for (;;) {
    try {
      await Deno.lstat(ancestor);
      break;
    } catch (err) {
      if (!(err instanceof Deno.errors.NotFound)) throw err;
      const parent = path.dirname(ancestor);
      if (parent === ancestor || !isContained(canonicalRoot, ancestor)) {
        throw escapeError();
      }
      ancestor = parent;
    }
  }

  let realAncestor: string;
  try {
    realAncestor = await Deno.realPath(ancestor);
  } catch {
    // dangling symlink or unreadable ancestor
    throw escapeError();
  }
  if (!isContained(canonicalRoot, realAncestor)) throw escapeError();

  // check symlinked components between ancestor and target
  const trailing = path.relative(ancestor, target);
  if (trailing) {
    let current = ancestor;
    for (const part of trailing.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try {
        const st = await Deno.lstat(current);
        if (st.isSymlink) {
          let real: string;
          try {
            real = await Deno.realPath(current);
          } catch {
            throw escapeError();
          }
          if (!isContained(canonicalRoot, real)) throw escapeError();
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err instanceof Deno.errors.NotFound) break;
        throw err;
      }
    }
  }

  const finalPath = trailing ? path.join(realAncestor, trailing) : realAncestor;
  if (!isContained(canonicalRoot, finalPath)) throw escapeError();
  return finalPath;
}
