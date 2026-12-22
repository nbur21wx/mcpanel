import { Socket } from "node:net";

/**
 * Minimal Minecraft RCON client (protocol 4). Enough to run `list` and `tps`
 * and read replies — no dependency on a third-party protocol package.
 */
export interface RconOptions {
  host: string;
  port: number;
  password: string;
  timeoutMs?: number;
}

class RconConnection {
  private socket: Socket;
  private requestId = 0;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, (value: string) => void>();
  closed = false;

  constructor(private readonly opts: RconOptions) {
    this.socket = new Socket();
    // A long-lived socket must always have an error listener: a server that
    // stops resets the connection, which would otherwise crash the agent.
    this.socket.on("error", () => this.close());
    this.socket.on("close", () => (this.closed = true));
  }

  private write(type: number, payload: string): number {
    const id = ++this.requestId;
    const body = Buffer.concat([
      int32le(id),
      int32le(type),
      Buffer.from(payload, "utf8"),
      Buffer.from([0, 0]),
    ]);
    const packet = Buffer.concat([int32le(body.length), body]);
    this.socket.write(packet);
    return id;
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const len = this.buffer.readInt32LE(0);
      if (this.buffer.length < 4 + len) return;
      const packet = this.buffer.subarray(4, 4 + len);
      this.buffer = this.buffer.subarray(4 + len);
      if (packet.length < 8) continue;
      const id = packet.readInt32LE(0);
      const payload = packet.subarray(8, packet.length - 2).toString("utf8");
      const resolve = this.pending.get(id);
      if (resolve) {
        this.pending.delete(id);
        resolve(payload);
      }
    }
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("rcon connect timeout")),
        this.opts.timeoutMs ?? 3000,
      );
      this.socket.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      this.socket.connect(this.opts.port, this.opts.host, () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.socket.on("data", (chunk: Buffer) => this.onData(chunk));

    const authId = this.write(3, this.opts.password);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("rcon auth timeout")),
        this.opts.timeoutMs ?? 3000,
      );
      this.pending.set(authId, () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async command(cmd: string): Promise<string> {
    const id = this.write(2, cmd);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("rcon command timeout")), this.opts.timeoutMs ?? 3000);
      this.pending.set(id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }

  close(): void {
    this.closed = true;
    this.socket.destroy();
  }
}

/**
 * A reusable connection. Minecraft logs every RCON connect and disconnect, so
 * polling over one socket keeps the server console readable.
 */
export class RconSession {
  private conn: RconConnection | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly opts: RconOptions) {}

  /** Run a command, one at a time, reconnecting if the last socket died. */
  command(cmd: string): Promise<string> {
    const run = async () => {
      try {
        if (!this.conn || this.conn.closed) {
          this.conn = new RconConnection(this.opts);
          await this.conn.connect();
        }
        return await this.conn.command(cmd);
      } catch (err) {
        this.close();
        throw err;
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  close(): void {
    this.conn?.close();
    this.conn = null;
  }
}

/** Run one RCON command against a server and return its text reply. */
export async function rconCommand(opts: RconOptions, command: string): Promise<string> {
  const conn = new RconConnection(opts);
  try {
    await conn.connect();
    return await conn.command(command);
  } finally {
    conn.close();
  }
}

/** Parse `There are 3 of a max of 20 players online: a, b` or the pre-1.13 `3/20`. */
export function parsePlayerList(reply: string): { online: number; max: number; players: string[] } {
  const match = /There are (\d+)(?: of a max(?: of)? |\/)(\d+) players online:?\s*(.*)/is.exec(
    stripCodes(reply),
  );
  // Releases before 1.3 list names only, with no maximum.
  const bare = match ? null : /Connected players:(.*)/is.exec(stripCodes(reply));
  if (!match) {
    const players = names(bare?.[1] ?? "");
    return { online: players.length, max: 0, players };
  }
  const online = Number(match[1] ?? 0);
  const max = Number(match[2] ?? 0);
  return { online, max, players: names(match[3] ?? "") };
}

function names(list: string): string[] {
  return list
    .split(",")
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
}

/** Parse Paper's `TPS from last 1m, 5m, 15m: 20.0, 19.8, 19.6`. `*` means no data. */
export function parseTps(reply: string): number[] {
  const match = /TPS from last[^:]*:\s*(.+)/i.exec(stripCodes(reply));
  if (!match) return [];
  const values: number[] = [];
  for (const raw of (match[1] ?? "").split(",")) {
    const token = raw.trim();
    // Paper prints `*` (or `*19.5` when only one window has data).
    if (token === "*" || token === "") continue;
    const cleaned = token.replace(/^\*+/, "");
    const value = Number(cleaned.replace(/[^\d.]/g, ""));
    if (Number.isFinite(value) && cleaned.length > 0) values.push(value);
  }
  return values;
}

/** Vanilla `tick query` (1.20.3+): average tick time and the target rate. */
export function parseTickQuery(reply: string): { mspt: number; tps: number } | null {
  const text = stripCodes(reply);
  const time = /Average time per tick:\s*([\d.]+)\s*ms/i.exec(text);
  if (!time) return null;
  const mspt = Number(time[1]);
  const target = Number(/Target tick rate:\s*([\d.]+)/i.exec(text)?.[1] ?? 20);
  const tps = mspt > 0 ? Math.min(target, 1000 / mspt) : target;
  return { mspt, tps: Math.round(tps * 10) / 10 };
}

/** Remove Minecraft's § formatting codes, some of which are digits. */
function stripCodes(text: string): string {
  return text.replace(/§./g, "");
}

function int32le(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeInt32LE(value, 0);
  return buf;
}
