import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";

const SERVER_ID = /^[a-z0-9][a-z0-9-]{1,30}$/;

/**
 * File operations scoped to one server's data directory.
 * Every path is resolved and checked against the root, so `..` cannot escape.
 */
export class FileStore {
  constructor(private readonly root: string) {}

  /**
   * Resolve a user-supplied relative path inside the server's directory.
   * Rejects absolute paths and any traversal above the root.
   */
  resolveSafe(serverId: string, userPath: string): string {
    if (!SERVER_ID.test(serverId)) throw new Error("invalid server id");
    const serverRoot = resolve(this.root, serverId);

    const cleaned = userPath.replace(/^[/\\]+/, "");
    if (cleaned.split(/[/\\]/).includes("..")) {
      throw new Error("path traversal rejected");
    }
    if (cleaned.includes("\0")) throw new Error("invalid path");

    const target = resolve(serverRoot, cleaned);

    // Belt and braces: the resolved path must sit under (or equal) the root.
    if (target !== serverRoot && !target.startsWith(serverRoot + sep)) {
      throw new Error("path escapes server directory");
    }
    return target;
  }

  /**
   * `resolveSafe`, plus a refusal to pass through symlinks. The server process
   * writes this folder, so a plugin could link to anywhere on the host.
   */
  private async open(serverId: string, userPath: string): Promise<string> {
    const target = this.resolveSafe(serverId, userPath);
    let current = resolve(this.root, serverId);
    for (const part of relative(current, target).split(sep).filter(Boolean)) {
      current = join(current, part);
      const info = await lstat(current).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
      if (!info) break;
      if (info.isSymbolicLink()) throw new Error("symlinks are not allowed");
    }
    return target;
  }

  async list(
    serverId: string,
    dirPath = "",
  ): Promise<Array<{ name: string; size: number; isDir: boolean; modified: string }>> {
    const dir = await this.open(serverId, dirPath);
    const entries = await readdir(dir, { withFileTypes: true });
    const out: Array<{ name: string; size: number; isDir: boolean; modified: string }> = [];
    for (const entry of entries) {
      const info = await lstat(join(dir, entry.name)).catch(() => null);
      out.push({
        name: entry.name,
        size: info?.size ?? 0,
        isDir: entry.isDirectory(),
        modified: info?.mtime.toISOString() ?? "",
      });
    }
    return out.sort(
      (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
    );
  }

  async read(serverId: string, filePath: string): Promise<string> {
    const file = await this.open(serverId, filePath);
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    // Refuse to load something absurd into the browser editor.
    if (info.size > 2 * 1024 * 1024) throw new Error("file too large to edit (>2MB)");
    return readFile(file, "utf8");
  }

  async write(serverId: string, filePath: string, content: string): Promise<void> {
    const file = await this.open(serverId, filePath);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, "utf8");
  }

  async mkdir(serverId: string, dirPath: string): Promise<void> {
    const dir = await this.open(serverId, dirPath);
    await mkdir(dir, { recursive: true });
  }

  async remove(serverId: string, filePath: string): Promise<void> {
    const target = await this.open(serverId, filePath);
    await rm(target, { recursive: true, force: true });
  }

  /** Stream a single file out, for browser download. */
  stream(serverId: string, filePath: string): NodeJS.ReadableStream {
    const file = this.resolveSafe(serverId, filePath);
    return createReadStream(file);
  }

  /** Write raw bytes to a file, used for downloads from remote APIs. */
  async writeBytes(serverId: string, filePath: string, data: Uint8Array): Promise<void> {
    const file = await this.open(serverId, filePath);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  /** Write an uploaded file to disk. */
  async receive(
    serverId: string,
    filePath: string,
    input: NodeJS.ReadableStream,
  ): Promise<void> {
    const file = await this.open(serverId, filePath);
    await mkdir(dirname(file), { recursive: true });
    await pipeline(input, createWriteStream(file));
  }
}
