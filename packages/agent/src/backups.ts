import { spawn } from "node:child_process";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "./log.js";
import { rconCommand, type RconOptions } from "./rcon.js";

export interface BackupInfo {
  /** Sortable timestamp id, e.g. 20261213-141522 */
  id: string;
  sizeBytes: number;
  createdAt: string;
}

/**
 * Creates and manages tar.gz backups of a server's data directory.
 * Archives live outside the data dir so they never get archived themselves.
 */
export class BackupManager {
  constructor(
    private readonly backupsRoot: string,
    private readonly dataRoot: string,
    private readonly log: Logger,
    private readonly rconFor: (serverId: string) => RconOptions | null = () => null,
  ) {}

  private dirFor(serverId: string): string {
    return join(this.backupsRoot, serverId);
  }

  async list(serverId: string): Promise<BackupInfo[]> {
    const dir = this.dirFor(serverId);
    const entries = await readdir(dir).catch(() => [] as string[]);
    const out: BackupInfo[] = [];
    for (const name of entries) {
      if (!name.endsWith(".tar.gz")) continue;
      const info = await stat(join(dir, name)).catch(() => null);
      if (!info) continue;
      out.push({
        id: name.replace(/\.tar\.gz$/, ""),
        sizeBytes: info.size,
        createdAt: info.mtime.toISOString(),
      });
    }
    return out.sort((a, b) => b.id.localeCompare(a.id));
  }

  /**
   * Archive a server directory. Flushes world saves via RCON first when the
   * server is running, so the backup is not a torn write.
   */
  async create(serverId: string, running: boolean): Promise<BackupInfo> {
    const id = timestampId();
    const dir = this.dirFor(serverId);
    await mkdir(dir, { recursive: true });
    const dest = join(dir, `${id}.tar.gz`);
    const source = join(this.dataRoot, serverId);

    const rcon = running ? this.rconFor(serverId) : null;
    if (rcon) {
      await rconCommand(rcon, "save-off").catch(() => undefined);
      await rconCommand(rcon, "save-all flush").catch(() => undefined);
      // Give the server a moment to finish writing to disk.
      await new Promise((r) => setTimeout(r, 2000));
    }

    try {
      // tar with gzip, excluding the live session lock files Minecraft keeps.
      // The panel's secret store holds argon2 hashes and per-server RCON
      // passwords; it normally lives outside the data root, but exclude it by
      // name too so a misconfigured state dir cannot leak it into an archive.
      await runTar([
        "-czf",
        dest,
        "-C",
        source,
        "--exclude=session.lock",
        "--exclude=logs/latest.log",
        "--exclude=mcpanel.json",
        "--exclude=mcpanel.json.tmp",
        "--exclude=users.json",
        "--exclude=users.json.tmp",
        "--exclude=mcpanel-state",
        ".",
      ]);
    } finally {
      if (rcon) {
        await rconCommand(rcon, "save-on").catch(() => undefined);
      }
    }

    const info = await stat(dest);
    this.log.info({ server: serverId, id, size: info.size }, "backup created");
    return { id, sizeBytes: info.size, createdAt: info.mtime.toISOString() };
  }

  /** Restore an archive into the server's data directory (destructive). */
  async restore(serverId: string, backupId: string): Promise<void> {
    const archive = join(this.dirFor(serverId), `${backupId}.tar.gz`);
    await stat(archive).catch(() => {
      throw new Error(`backup not found: ${backupId}`);
    });
    const dest = join(this.dataRoot, serverId);
    await mkdir(dest, { recursive: true });
    await runTar(["-xzf", archive, "-C", dest]);
    this.log.info({ server: serverId, backupId }, "backup restored");
  }

  async remove(serverId: string, backupId: string): Promise<void> {
    await rm(join(this.dirFor(serverId), `${backupId}.tar.gz`), { force: true });
  }

  /** Delete oldest backups beyond the retention count. */
  async prune(serverId: string, keep: number): Promise<number> {
    const all = await this.list(serverId);
    const doomed = all.slice(keep);
    for (const backup of doomed) {
      await this.remove(serverId, backup.id);
    }
    return doomed.length;
  }
}

/** Sortable, collision-free backup id: timestamp plus a short random suffix. */
function timestampId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "-",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join("");
  // Two backups in the same second must not overwrite each other.
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${stamp}-${suffix}`;
}

function runTar(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tar failed (${code}): ${stderr.trim()}`));
    });
  });
}
