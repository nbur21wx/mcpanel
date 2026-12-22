import type { Duplex } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { DockerManager, isNotFound, type ContainerStatus } from "./docker.js";
import type { Logger } from "./log.js";
import { PanelConnection, type CommandMessage } from "./panel.js";
import type { BackupManager } from "./backups.js";
import type { FileStore } from "./files.js";
import type { Store } from "./store.js";
import type { AgentRequest } from "./protocol.js";
import { makeSchedule } from "./schedules.js";
import { RingBuffer } from "./ring.js";

interface ServerSession {
  ring: RingBuffer;
  stream: Duplex | null;
  status: ContainerStatus;
}

export class Agent {
  private readonly sessions = new Map<string, ServerSession>();
  private readonly docker: DockerManager;
  private readonly panel: PanelConnection;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly log: Logger,
    docker: DockerManager,
    panel: PanelConnection,
    private readonly files: FileStore,
    private readonly backups: BackupManager,
    private readonly store: Store,
    private readonly agentId: string,
  ) {
    this.docker = docker;
    this.panel = panel;
  }

  async start(): Promise<void> {
    this.panel.connect();
    this.pollTimer = setInterval(() => {
      void this.pollStatuses();
    }, 10_000);
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const session of this.sessions.values()) {
      session.stream?.destroy();
    }
    this.panel.close();
  }

  /** Called once the panel socket opens: resync known servers. */
  async sync(): Promise<void> {
    const ids = await this.docker.listManaged();
    // Hello goes first: the panel drops anything from an agent it has not met.
    this.panel.send({
      type: "hello",
      agentId: this.agentId,
      servers: ids,
      records: this.store.list(),
    });
    // A restarted panel knows nothing, so send every status, changed or not.
    for (const id of ids) {
      await this.refreshStatus(id, true);
    }
  }

  /** Expose a server's recent console output to a newly attached viewer. */
  consoleHistory(id: string): string[] {
    return this.sessions.get(id)?.ring.snapshot() ?? [];
  }

  async handleCommand(msg: CommandMessage): Promise<void> {
    const session = this.sessions.get(msg.server);
    if (!session?.stream) {
      this.panel.send({
        type: "error",
        server: msg.server,
        message: "server is not running",
      });
      return;
    }
    const command = msg.command.trim();
    if (!command || command.length > 500) return;
    session.stream.write(`${command}\n`);
    this.log.info({ server: msg.server, command }, "command sent");
  }

  /** Open an attach stream and start relaying output. */
  async openConsole(id: string): Promise<void> {
    const session = this.session(id);
    if (session.stream) return;

    const stream = await this.docker.attach(id);
    session.stream = stream;

    // A chunk can end mid-line, so hold the tail until its newline arrives.
    const decoder = new StringDecoder("utf8");
    let partial = "";

    stream.on("data", (chunk: Buffer) => {
      const parts = (partial + decoder.write(chunk)).split(/\r?\n/);
      partial = parts.pop() ?? "";
      const lines = parts.filter((l) => l.length > 0);
      for (const line of lines) session.ring.push(line);
      if (lines.length > 0) {
        this.panel.send({ type: "console", server: id, lines });
      }
    });

    stream.on("close", () => {
      session.stream = null;
      this.log.info({ server: id }, "console stream closed");
    });

    stream.on("error", (err: Error) => {
      session.stream = null;
      this.log.warn({ server: id, err: err.message }, "console stream error");
    });
  }

  /** Execute a request from the panel and reply with the outcome. */
  async handleRequest(req: AgentRequest): Promise<void> {
    const reply = (ok: boolean, error?: string, data?: unknown) => {
      this.panel.send({ type: "reply", id: req.id, ok, error, data });
    };

    try {
      switch (req.action) {
        case "create": {
          if (!("spec" in req) || !req.spec) throw new Error("create requires a spec");
          await this.docker.create({ id: req.server, ...req.spec });
          await this.store.put({
            id: req.server,
            ...req.spec,
            createdAt: new Date().toISOString(),
          });
          // Tell the panel about the new record before it asks for it.
          await this.sync();
          reply(true);
          return;
        }
        case "start":
          await this.docker.start(req.server);
          break;
        case "stop":
          await this.docker.stop(req.server);
          break;
        case "restart":
          await this.docker.restart(req.server);
          break;
        case "delete":
          this.sessions.get(req.server)?.stream?.destroy();
          this.sessions.delete(req.server);
          await this.docker.remove(req.server);
          await this.store.remove(req.server);
          // A deleted server must not leave schedules firing at nothing.
          await this.store.removeSchedulesFor(req.server);
          await this.sync();
          break;

        case "files.list": {
          const data = await this.files.list(req.server, req.path ?? "");
          reply(true, undefined, data);
          return;
        }
        case "files.read": {
          const data = await this.files.read(req.server, req.path);
          reply(true, undefined, data);
          return;
        }
        case "files.write":
          await this.files.write(req.server, req.path, req.content);
          reply(true);
          return;
        case "files.delete":
          await this.files.remove(req.server, req.path);
          reply(true);
          return;
        case "files.install": {
          // The agent downloads, so a large jar never passes through the panel.
          const res = await fetch(req.url, {
            headers: { "user-agent": "mcpanel/0.1 (self-hosted minecraft panel)" },
          });
          if (!res.ok) throw new Error(`download failed: ${res.status}`);
          const maxBytes = 100 * 1024 * 1024;
          const length = Number(res.headers.get("content-length") ?? 0);
          if (length > maxBytes) throw new Error(`file too large: ${length} bytes`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength > maxBytes) throw new Error("file too large");
          await this.files.writeBytes(req.server, req.path, bytes);
          reply(true, undefined, { bytes: bytes.byteLength });
          return;
        }

        case "backups.list": {
          const data = await this.backups.list(req.server);
          reply(true, undefined, data);
          return;
        }
        case "backups.create": {
          const state = await this.docker.status(req.server).catch(() => null);
          const data = await this.backups.create(req.server, state?.state === "running");
          reply(true, undefined, data);
          return;
        }
        case "backups.restore":
          if ((await this.docker.status(req.server)).state === "running") {
            throw new Error("stop the server before restoring a backup");
          }
          await this.backups.restore(req.server, req.backupId);
          reply(true);
          return;
        case "backups.delete":
          await this.backups.remove(req.server, req.backupId);
          reply(true);
          return;

        case "schedules.list": {
          const schedules = this.store.listSchedules(req.server).map((sc) => ({
            ...sc,
            task: sc.action,
          }));
          reply(true, undefined, schedules);
          return;
        }
        case "schedules.create": {
          const schedule = makeSchedule({
            serverId: req.server,
            action: req.task,
            everyMinutes: req.everyMinutes,
          });
          await this.store.putSchedule(schedule);
          // Report `task` to match the request shape, not the internal `action`.
          reply(true, undefined, { ...schedule, task: schedule.action });
          return;
        }
        case "schedules.delete": {
          const removed = await this.store.removeSchedule(req.scheduleId);
          if (!removed) throw new Error("no such schedule");
          reply(true);
          return;
        }

        default: {
          const unreachable: never = req;
          throw new Error(`unknown action: ${JSON.stringify(unreachable)}`);
        }
      }
      reply(true);
      await this.refreshStatus(req.server);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn({ server: req.server, action: req.action, err: message }, "request failed");
      reply(false, message);
    }
  }

  private session(id: string): ServerSession {
    let existing = this.sessions.get(id);
    if (!existing) {
      existing = {
        ring: new RingBuffer(),
        stream: null,
        status: { state: "missing", startedAt: null, exitCode: null },
      };
      this.sessions.set(id, existing);
    }
    return existing;
  }

  private async refreshStatus(id: string, resend = false): Promise<void> {
    const session = this.session(id);
    let next: ContainerStatus;
    try {
      next = await this.docker.status(id);
    } catch (err) {
      if (isNotFound(err)) {
        next = { state: "missing", startedAt: null, exitCode: null };
      } else {
        this.log.warn({ server: id, err }, "status check failed");
        return;
      }
    }

    const changed = next.state !== session.status.state;
    session.status = next;

    if (changed || resend) {
      this.panel.send({ type: "status", server: id, state: next.state });
    }

    if (next.state === "running" && !session.stream) {
      await this.openConsole(id).catch((err: unknown) => {
        this.log.warn({ server: id, err }, "failed to attach console");
      });
    }
  }

  private async pollStatuses(): Promise<void> {
    const ids = await this.docker.listManaged().catch(() => [] as string[]);
    await Promise.all(ids.map((id) => this.refreshStatus(id)));
  }
}
