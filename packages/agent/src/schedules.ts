/**
 * Recurring per-server tasks.
 *
 * Deliberately simple: a fixed interval in minutes, optionally constrained to a
 * daily window, rather than a full cron parser. That covers "back up every 6h"
 * and "restart at 04:00" without inventing a syntax nobody asked for.
 */
import { randomUUID } from "node:crypto";

export type ScheduleAction = "backup" | "restart";

export interface Schedule {
  id: string;
  serverId: string;
  action: ScheduleAction;
  /** How often the task runs, in minutes. */
  everyMinutes: number;
  /** When it last fired, epoch ms. 0 means "never run yet". */
  lastRun: number;
  /** Next due time, epoch ms. */
  nextRun: number;
  enabled: boolean;
  createdAt: string;
}

export interface NewSchedule {
  serverId: string;
  action: ScheduleAction;
  everyMinutes: number;
  /** Start time; defaults to now. */
  startAt?: number;
}

const MIN_INTERVAL = 5;
const MAX_INTERVAL = 7 * 24 * 60;

/** Validate and build a schedule. Throws with a useful message when invalid. */
export function makeSchedule(input: NewSchedule, now = Date.now()): Schedule {
  if (!["backup", "restart"].includes(input.action)) {
    throw new Error(`unknown action: ${String(input.action)}`);
  }
  if (!Number.isFinite(input.everyMinutes)) {
    throw new Error("everyMinutes must be a number");
  }
  if (input.everyMinutes < MIN_INTERVAL || input.everyMinutes > MAX_INTERVAL) {
    throw new Error(
      `everyMinutes must be between ${MIN_INTERVAL} and ${MAX_INTERVAL}`,
    );
  }

  return {
    id: randomUUID(),
    serverId: input.serverId,
    action: input.action,
    everyMinutes: Math.round(input.everyMinutes),
    lastRun: 0,
    nextRun: input.startAt ?? now + Math.round(input.everyMinutes) * 60_000,
    enabled: true,
    createdAt: new Date(now).toISOString(),
  };
}

/** Is this schedule due at `now`? */
export function isDue(schedule: Schedule, now = Date.now()): boolean {
  return schedule.enabled && schedule.nextRun > 0 && schedule.nextRun <= now;
}

/**
 * Advance a schedule after it fired. Adds whole intervals until `nextRun` is in
 * the future, so a panel that was down for a day does not fire a backlog.
 */
export function advance(schedule: Schedule, now = Date.now()): Schedule {
  const everyMs = schedule.everyMinutes * 60_000;
  let next = schedule.nextRun;
  do {
    next += everyMs;
  } while (next <= now);

  return { ...schedule, lastRun: now, nextRun: next };
}

/** Parse a stored schedule, returning null when it is not well formed. */
export function parseSchedule(raw: unknown): Schedule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Record<string, unknown>;

  const id = typeof s.id === "string" ? s.id : "";
  const serverId = typeof s.serverId === "string" ? s.serverId : "";
  const action = s.action;
  if (!id || !serverId) return null;
  if (action !== "backup" && action !== "restart") return null;
  if (typeof s.everyMinutes !== "number" || s.everyMinutes < MIN_INTERVAL) return null;

  return {
    id,
    serverId,
    action,
    everyMinutes: s.everyMinutes,
    lastRun: typeof s.lastRun === "number" ? s.lastRun : 0,
    nextRun: typeof s.nextRun === "number" ? s.nextRun : 0,
    enabled: s.enabled !== false,
    createdAt: typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
  };
}
