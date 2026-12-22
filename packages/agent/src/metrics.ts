import { lstat, readdir, statfs } from "node:fs/promises";
import { join } from "node:path";
import type { DockerManager } from "./docker.js";
import type { Logger } from "./log.js";
import type { PanelConnection } from "./panel.js";
import type { ServerMetrics } from "./protocol.js";
import type { Store } from "./store.js";
import { parsePlayerList, parseTickQuery, parseTps, RconSession } from "./rcon.js";

/** Walking a world folder is not free, so sizes are refreshed this often. */
const DISK_REFRESH_MS = 60_000;

interface Counters {
  at: number;
  netRx: number;
  netTx: number;
  diskRead: number;
  diskWrite: number;
}

/** Polls each server for players, tick rate, container and disk usage. */
export class MetricsPoller {
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private readonly rconHost = "127.0.0.1";
  private readonly sessions = new Map<string, RconSession>();
  /** `server:command` pairs this server software has been seen not to have. */
  private readonly unsupported = new Set<string>();
  private readonly counters = new Map<string, Counters>();
  private readonly sizes = new Map<string, { at: number; bytes: Promise<number | null> }>();

  constructor(
    private readonly docker: DockerManager,
    private readonly panel: PanelConnection,
    private readonly log: Logger,
    private readonly store: Store,
    private readonly intervalMs = 5_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollAll();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const id of [...this.sessions.keys()]) this.disconnect(id);
  }

  /** Collect metrics for one server; null if it is not running. */
  async collect(id: string): Promise<ServerMetrics | null> {
    const status = await this.docker.status(id).catch(() => null);
    if (!status || status.state !== "running") return null;

    const metrics = await this.idle(id);
    metrics.startedAt = status.startedAt;
    await Promise.all([this.readGame(id, metrics), this.readContainer(id, metrics)]);
    return metrics;
  }

  /** What can be known about a server that is not running: its disk use. */
  private async idle(id: string): Promise<ServerMetrics> {
    const dir = this.docker.dataDir(id);
    const fs = await statfs(dir).catch(() => null);
    return {
      at: Date.now(),
      rcon: false,
      online: 0,
      max: 0,
      players: [],
      tps: [],
      mspt: null,
      cpuPercent: null,
      cpuLimit: this.store.get(id)?.cpus ?? null,
      memoryBytes: null,
      memoryLimitBytes: null,
      netRxBytes: null,
      netTxBytes: null,
      netRxRate: null,
      netTxRate: null,
      diskReadRate: null,
      diskWriteRate: null,
      diskBytes: await this.folderSize(id, dir),
      diskFreeBytes: fs ? fs.bavail * fs.bsize : null,
      diskTotalBytes: fs ? fs.blocks * fs.bsize : null,
      startedAt: null,
    };
  }

  private async readGame(id: string, metrics: ServerMetrics): Promise<void> {
    const record = this.store.get(id);
    // Without a recorded port and password there is nothing to authenticate to.
    if (!record?.rconPort || !record.rconPassword) return;

    let session = this.sessions.get(id);
    if (session?.opts.port !== record.rconPort || session.opts.password !== record.rconPassword) {
      this.disconnect(id);
      session = new RconSession({
        host: this.rconHost,
        port: record.rconPort,
        password: record.rconPassword,
        timeoutMs: 2500,
      });
      this.sessions.set(id, session);
    }

    try {
      Object.assign(metrics, parsePlayerList(await session.command("list")));
      metrics.rcon = true;
    } catch {
      return; // RCON is not ready while the server boots.
    }

    // Paper has `tps`; everything from 1.20.3 has `tick query`, which also
    // gives the time each tick takes.
    const ask = async <T>(command: string, parse: (reply: string) => T | null) => {
      const key = `${id}:${command}`;
      if (this.unsupported.has(key)) return null;
      try {
        const reply = await session.command(command);
        const value = parse(reply);
        if (value === null) this.unsupported.add(key);
        return value;
      } catch {
        return null;
      }
    };
    const paper = await ask("tps", (reply) => {
      const values = parseTps(reply);
      return values.length > 0 ? values : null;
    });
    const tick = await ask("tick query", parseTickQuery);
    metrics.tps = paper ?? (tick ? [tick.tps] : []);
    metrics.mspt = tick?.mspt ?? null;
  }

  private async readContainer(id: string, metrics: ServerMetrics): Promise<void> {
    try {
      const stats = await this.docker.stats(id);
      const now: Counters = {
        at: Date.now(),
        netRx: stats.netRxBytes,
        netTx: stats.netTxBytes,
        diskRead: stats.diskReadBytes,
        diskWrite: stats.diskWriteBytes,
      };
      metrics.cpuPercent = stats.cpuPercent;
      metrics.memoryBytes = stats.memoryBytes;
      metrics.memoryLimitBytes = stats.memoryLimitBytes;
      metrics.netRxBytes = now.netRx;
      metrics.netTxBytes = now.netTx;

      const last = this.counters.get(id);
      this.counters.set(id, now);
      if (!last || now.at <= last.at) return;
      const seconds = (now.at - last.at) / 1000;
      // Counters restart at zero with the container.
      const rate = (current: number, previous: number) =>
        Math.max(0, Math.round((current - previous) / seconds));
      metrics.netRxRate = rate(now.netRx, last.netRx);
      metrics.netTxRate = rate(now.netTx, last.netTx);
      metrics.diskReadRate = rate(now.diskRead, last.diskRead);
      metrics.diskWriteRate = rate(now.diskWrite, last.diskWrite);
    } catch (err) {
      this.log.debug({ server: id, err }, "stats unavailable");
    }
  }

  private folderSize(id: string, dir: string): Promise<number | null> {
    const cached = this.sizes.get(id);
    if (cached && Date.now() - cached.at < DISK_REFRESH_MS) return cached.bytes;
    const bytes = sizeOf(dir).catch(() => null);
    this.sizes.set(id, { at: Date.now(), bytes });
    return bytes;
  }

  private disconnect(id: string): void {
    this.sessions.get(id)?.close();
    this.sessions.delete(id);
  }

  private async pollAll(): Promise<void> {
    // A slow round must not stack up behind itself.
    if (this.polling) return;
    this.polling = true;
    try {
      const ids = await this.docker.listManaged().catch(() => [] as string[]);
      await Promise.all(
        ids.map(async (id) => {
          let metrics = await this.collect(id);
          if (!metrics) {
            this.disconnect(id);
            this.counters.delete(id);
            metrics = await this.idle(id);
          }
          this.panel.send({ type: "metrics", server: id, metrics });
        }),
      );
    } catch (err) {
      this.log.warn({ err }, "metrics poll failed");
    } finally {
      this.polling = false;
    }
  }
}

/** Space used on disk. Links are counted, never followed. */
async function sizeOf(path: string): Promise<number> {
  const info = await lstat(path);
  let total = info.blocks * 512;
  if (!info.isDirectory()) return total;
  for (const name of await readdir(path)) {
    // Files come and go while a server runs.
    total += await sizeOf(join(path, name)).catch(() => 0);
  }
  return total;
}
