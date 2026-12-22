import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "./log.js";
import { enforceSecretMode, writeSecretFile } from "./secret-file.js";
import { parseSchedule, type Schedule } from "./schedules.js";

export interface ServerRecord {
  id: string;
  type: string;
  version: string;
  memoryMb: number;
  cpus: number;
  port: number;
  rconPort: number;
  /** Per-server RCON password, generated at create time. */
  rconPassword: string;
  /** ISO timestamp of when it was created. */
  createdAt: string;
}

interface StoreShape {
  version: 1;
  servers: Record<string, ServerRecord>;
  schedules: Record<string, Schedule>;
}

/**
 * Small JSON-backed store. Writes are atomic (temp file + rename) so a crash
 * mid-write cannot leave a truncated file.
 */
export class Store {
  private readonly path: string;
  private data: StoreShape = { version: 1, servers: {}, schedules: {} };
  private loaded = false;

  constructor(
    path: string,
    private readonly log: Logger,
  ) {
    this.path = path;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await readFile(this.path, "utf8");
      const parsed = JSON.parse(raw) as StoreShape;
      if (parsed.version !== 1 || typeof parsed.servers !== "object") {
        throw new Error("unrecognised store format");
      }
      // Older stores predate scheduling; default the field.
      this.data = { ...parsed, schedules: parsed.schedules ?? {} };
      // Tighten a file written before secret-file handling existed.
      await enforceSecretMode(this.path).catch(() => undefined);
    } catch (err) {
      // Missing file is normal on first run; corrupt file is not.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        this.log.warn({ err }, "store unreadable; starting empty");
      }
      this.data = { version: 1, servers: {}, schedules: {} };
    }
    this.loaded = true;
  }

  list(): ServerRecord[] {
    return Object.values(this.data.servers).sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): ServerRecord | null {
    return this.data.servers[id] ?? null;
  }

  async put(record: ServerRecord): Promise<void> {
    this.data.servers[record.id] = record;
    await this.flush();
  }

  async remove(id: string): Promise<void> {
    delete this.data.servers[id];
    await this.flush();
  }

  /** Schedules for one server, or all when no id is given. */
  listSchedules(serverId?: string): Schedule[] {
    const all = Object.values(this.data.schedules ?? {}).map(parseSchedule);
    return all
      .filter((s): s is Schedule => s !== null)
      .filter((s) => (serverId ? s.serverId === serverId : true))
      .sort((a, b) => a.nextRun - b.nextRun);
  }

  getSchedule(id: string): Schedule | null {
    return parseSchedule(this.data.schedules?.[id]);
  }

  async putSchedule(schedule: Schedule): Promise<void> {
    this.data.schedules ??= {};
    this.data.schedules[schedule.id] = schedule;
    await this.flush();
  }

  async removeSchedule(id: string): Promise<boolean> {
    if (!this.data.schedules?.[id]) return false;
    delete this.data.schedules[id];
    await this.flush();
    return true;
  }

  async removeSchedulesFor(serverId: string): Promise<void> {
    if (!this.data.schedules) return;
    let changed = false;
    for (const [id, schedule] of Object.entries(this.data.schedules)) {
      if (schedule.serverId === serverId) {
        delete this.data.schedules[id];
        changed = true;
      }
    }
    if (changed) await this.flush();
  }

  private async flush(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    // Holds RCON passwords, so it must never be group/world readable.
    await writeSecretFile(this.path, JSON.stringify(this.data, null, 2));
  }
}
