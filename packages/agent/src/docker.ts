import { mkdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import { Duplex, Writable } from "node:stream";
import Dockerode from "dockerode";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";

export type ServerState = "created" | "starting" | "running" | "stopping" | "stopped" | "missing";

export interface ServerSpec {
  /** Short id, also the container name suffix. */
  id: string;
  /** itzg/minecraft-server server type, e.g. PAPER, FABRIC, VANILLA */
  type: string;
  /** MC version, e.g. 1.21.4 */
  version: string;
  /** Memory in MB. */
  memoryMb: number;
  /** CPU limit in cores. */
  cpus: number;
  /** Host port mapped to 25565. */
  port: number;
  /** Loopback port mapped to RCON's 25575, used for metrics. */
  rconPort: number;
  /** Per-server RCON password; never a shared constant. */
  rconPassword: string;
  /** Java release the image should carry; old and new games differ. */
  java?: number;
  /** Ask for a Forge or NeoForge build other than the image's default. */
  loaderBuild?: "latest" | "beta";
  quiltLoader?: string;
}

export interface ContainerStatus {
  state: ServerState;
  startedAt: string | null;
  exitCode: number | null;
}

const MC_PORT = 25565;

export class DockerManager {
  private readonly docker: Dockerode;

  constructor(
    private readonly config: Config,
    private readonly log: Logger,
  ) {
    this.docker = new Dockerode({ socketPath: config.dockerSocket });
  }

  private name(id: string): string {
    return `${this.config.containerPrefix}${id}`;
  }

  /** The server's files, as this process sees them. */
  dataDir(id: string): string {
    this.assertId(id);
    return resolve(this.config.dataRoot, id);
  }

  /** Reject ids that could escape the prefix or inject into docker args. */
  private assertId(id: string): void {
    if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(id)) {
      throw new Error(`Invalid server id: ${id}`);
    }
  }

  private async container(id: string): Promise<Dockerode.Container> {
    this.assertId(id);
    return this.docker.getContainer(this.name(id));
  }

  async ensureNetwork(): Promise<void> {
    const networks = await this.docker.listNetworks({
      filters: { name: [this.config.network] },
    });
    if (networks.length > 0) return;
    this.log.info({ network: this.config.network }, "creating docker network");
    await this.docker.createNetwork({ Name: this.config.network, Driver: "bridge" });
  }

  /** Pull an image if it isn't already present. */
  async ensureImage(image: string): Promise<void> {
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch {
      // not present, pull below
    }
    this.log.info({ image }, "pulling image");
    const stream = await this.docker.pull(image);
    await new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(stream, (err: Error | null) =>
        err ? reject(err) : resolve(),
      );
    });
    await this.docker.getImage(image).inspect();
  }

  async create(spec: ServerSpec): Promise<void> {
    this.assertId(spec.id);
    await this.ensureNetwork();

    // Create the folder ourselves, or Docker creates it owned by root.
    await mkdir(this.dataDir(spec.id), { recursive: true });
    const hostDir = resolve(this.config.hostDataRoot ?? this.config.dataRoot, spec.id);
    // Run Minecraft as this user so the panel can edit what it writes.
    const { uid, gid } = userInfo();
    const owner = uid > 0 ? [`UID=${uid}`, `GID=${gid}`] : [];
    const name = this.name(spec.id);

    this.log.info({ server: spec.id, name }, "creating container");
    const image = `itzg/minecraft-server:java${spec.java ?? 21}`;
    await this.ensureImage(image);
    await this.docker.createContainer({
      name,
      Image: image,
      // Without an open stdin, console commands are silently discarded.
      OpenStdin: true,
      Env: [
        "EULA=TRUE",
        `TYPE=${spec.type}`,
        `VERSION=${spec.version}`,
        `MEMORY=${spec.memoryMb}M`,
        "ENABLE_RCON=true",
        `RCON_PASSWORD=${spec.rconPassword}`,
        "BROADCAST_RCON_TO_OPS=false",
        "ONLINE_MODE=TRUE",
        ...owner,
        ...(spec.loaderBuild && (spec.type === "FORGE" || spec.type === "NEOFORGE")
          ? [`${spec.type}_VERSION=${spec.loaderBuild}`]
          : []),
        ...(spec.quiltLoader ? [`QUILT_LOADER_VERSION=${spec.quiltLoader}`] : []),
      ],
      Labels: { "mcpanel.server": spec.id, "mcpanel.managed": "true" },
      ExposedPorts: { [`${MC_PORT}/tcp`]: {}, "25575/tcp": {} },
      HostConfig: {
        Binds: [`${hostDir}:/data`],
        PortBindings: {
          [`${MC_PORT}/tcp`]: [{ HostPort: String(spec.port) }],
          // RCON is unencrypted, so only this host may reach it.
          "25575/tcp": [{ HostIp: "127.0.0.1", HostPort: String(spec.rconPort) }],
        },
        NetworkMode: this.config.network,
        // `memoryMb` is the Java heap. Java needs more than its heap (modded
        // servers several hundred MB more), and hitting the limit kills it.
        Memory: (spec.memoryMb + Math.max(1024, spec.memoryMb / 4)) * 1024 * 1024,
        NanoCpus: Math.round(spec.cpus * 1e9),
        PidsLimit: 512,
        Privileged: false,
        RestartPolicy: { Name: "unless-stopped" },
      },
    });
  }

  async start(id: string): Promise<void> {
    const c = await this.container(id);
    await c.start();
  }

  async stop(id: string, timeoutSec = 30): Promise<void> {
    const c = await this.container(id);
    await c.stop({ t: timeoutSec });
  }

  async restart(id: string): Promise<void> {
    const c = await this.container(id);
    await c.restart({ t: 30 });
  }

  async remove(id: string): Promise<void> {
    const c = await this.container(id);
    await c.remove({ force: true });
    this.log.info({ server: id }, "container removed");
  }

  /** Attach a raw duplex stream for console I/O. */
  async attach(id: string): Promise<Duplex> {
    const c = await this.container(id);
    const { Config: containerConfig } = await c.inspect();
    const raw = (await c.attach({
      stream: true,
      stdin: true,
      stdout: true,
      stderr: true,
      hijack: true,
    })) as Duplex;
    // A TTY stream is plain bytes. Without one, Docker prefixes every chunk
    // with an 8-byte stdout/stderr header that has to be stripped.
    if (containerConfig.Tty) return raw;

    const stream = new Duplex({
      read() {},
      write: (chunk, _encoding, done) => {
        raw.write(chunk, done);
      },
      destroy: (err, done) => {
        raw.destroy();
        done(err);
      },
    });
    const output = new Writable({
      write(chunk, _encoding, done) {
        stream.push(chunk);
        done();
      },
    });
    this.docker.modem.demuxStream(raw, output, output);
    raw.on("error", (err) => stream.destroy(err));
    raw.on("end", () => stream.destroy());
    raw.on("close", () => stream.destroy());
    return stream;
  }

  async status(id: string): Promise<ContainerStatus> {
    const c = await this.container(id);
    try {
      const info = await c.inspect();
      const running = info.State.Running;
      const restarting = info.State.Restarting;
      const state: ServerState = running
        ? "running"
        : restarting
          ? "starting"
          : "stopped";
      return {
        state,
        startedAt: info.State.StartedAt ?? null,
        exitCode: info.State.ExitCode ?? null,
      };
    } catch (err) {
      if (isNotFound(err)) {
        return { state: "missing", startedAt: null, exitCode: null };
      }
      throw err;
    }
  }

  /** One-shot container resource usage. Byte counts are totals since start. */
  async stats(id: string): Promise<{
    cpuPercent: number;
    memoryBytes: number;
    memoryLimitBytes: number;
    netRxBytes: number;
    netTxBytes: number;
    diskReadBytes: number;
    diskWriteBytes: number;
  }> {
    const c = await this.container(id);
    const raw = (await c.stats({ stream: false })) as unknown as {
      cpu_stats?: {
        cpu_usage?: { total_usage?: number };
        system_cpu_usage?: number;
        online_cpus?: number;
      };
      precpu_stats?: {
        cpu_usage?: { total_usage?: number };
        system_cpu_usage?: number;
      };
      memory_stats?: {
        usage?: number;
        limit?: number;
        stats?: { inactive_file?: number; total_inactive_file?: number };
      };
      networks?: Record<string, { rx_bytes?: number; tx_bytes?: number }>;
      blkio_stats?: { io_service_bytes_recursive?: Array<{ op: string; value: number }> | null };
    };

    const cpuDelta =
      (raw.cpu_stats?.cpu_usage?.total_usage ?? 0) -
      (raw.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const systemDelta =
      (raw.cpu_stats?.system_cpu_usage ?? 0) - (raw.precpu_stats?.system_cpu_usage ?? 0);
    const cores = raw.cpu_stats?.online_cpus ?? 1;

    const cpuPercent =
      systemDelta > 0 && cpuDelta > 0 ? (cpuDelta / systemDelta) * cores * 100 : 0;

    const memory = raw.memory_stats;
    // Reclaimable file cache is not memory in use; `docker stats` omits it too.
    const cache = memory?.stats?.inactive_file ?? memory?.stats?.total_inactive_file ?? 0;
    const interfaces = Object.values(raw.networks ?? {});
    const io = raw.blkio_stats?.io_service_bytes_recursive ?? [];
    const ioTotal = (op: string) =>
      io.filter((e) => e.op.toLowerCase() === op).reduce((sum, e) => sum + e.value, 0);

    return {
      cpuPercent: Math.round(cpuPercent * 10) / 10,
      memoryBytes: Math.max(0, (memory?.usage ?? 0) - cache),
      memoryLimitBytes: memory?.limit ?? 0,
      netRxBytes: interfaces.reduce((sum, n) => sum + (n.rx_bytes ?? 0), 0),
      netTxBytes: interfaces.reduce((sum, n) => sum + (n.tx_bytes ?? 0), 0),
      diskReadBytes: ioTotal("read"),
      diskWriteBytes: ioTotal("write"),
    };
  }

  /** List every container this agent owns. */
  async listManaged(): Promise<string[]> {
    const found = await this.docker.listContainers({
      all: true,
      filters: { label: ["mcpanel.managed=true"] },
    });
    return found
      .map((c) => c.Labels?.["mcpanel.server"])
      .filter((v): v is string => typeof v === "string");
  }
}

export function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "statusCode" in err &&
    (err as { statusCode?: number }).statusCode === 404
  );
}
