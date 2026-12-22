import { BackupManager } from "./backups.js";
import { DockerManager } from "./docker.js";
import type { Logger } from "./log.js";
import type { PanelConnection } from "./panel.js";
import { advance, isDue, type Schedule } from "./schedules.js";
import type { Store } from "./store.js";

/**
 * Fires due schedules. Runs on a short tick and advances each schedule only
 * after it has run, so a panel restart does not replay a backlog of tasks.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  /** Ids currently running, so a slow task cannot overlap itself. */
  private readonly running = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly docker: DockerManager,
    private readonly backups: BackupManager,
    private readonly panel: PanelConnection,
    private readonly log: Logger,
    private readonly tickMs = 15_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Run every due schedule once. Exposed so tests can drive it directly. */
  async tick(now = Date.now()): Promise<string[]> {
    const fired: string[] = [];

    for (const schedule of this.store.listSchedules()) {
      if (!isDue(schedule, now)) continue;
      if (this.running.has(schedule.id)) continue;

      this.running.add(schedule.id);
      fired.push(schedule.id);

      try {
        await this.runOne(schedule, now);
      } catch (err) {
        this.log.error(
          { schedule: schedule.id, action: schedule.action, err },
          "scheduled task failed",
        );
      } finally {
        // Advance regardless of outcome so a failing task cannot spin forever.
        const current = this.store.getSchedule(schedule.id);
        if (current) await this.store.putSchedule(advance(current, now));
        this.running.delete(schedule.id);
      }
    }

    return fired;
  }

  private async runOne(schedule: Schedule, now: number): Promise<void> {
    const { serverId, action } = schedule;
    this.log.info({ server: serverId, action }, "running scheduled task");
    this.panel.send({
      type: "schedule",
      server: serverId,
      action,
      ranAt: new Date(now).toISOString(),
    } as never);

    if (action === "backup") {
      const status = await this.docker.status(serverId).catch(() => null);
      const running = status?.state === "running";
      const info = await this.backups.create(serverId, running);
      this.log.info({ server: serverId, backup: info.id }, "scheduled backup created");
      return;
    }

    if (action === "restart") {
      // Restarting a stopped container starts it, which is not what was asked.
      const status = await this.docker.status(serverId).catch(() => null);
      if (status?.state !== "running") {
        this.log.info({ server: serverId }, "skipping restart: server not running");
        return;
      }
      await this.docker.restart(serverId);
    }
  }
}
