import { useCallback, useEffect, useState } from "react";
import { IconArchive, IconClock, IconPlus, IconRestart, IconTrash } from "./Icons";
import { Alert, Empty, useConfirm, ViewHeader } from "./ui";

export interface Schedule {
  id: string;
  serverId: string;
  task: "backup" | "restart";
  everyMinutes: number;
  nextRun: number;
  lastRun: number;
  enabled: boolean;
}

const PRESETS = [
  { label: "Every 30 min", minutes: 30 },
  { label: "Every hour", minutes: 60 },
  { label: "Every 6 hours", minutes: 360 },
  { label: "Every day", minutes: 1440 },
];

export function Schedules({ serverId }: { serverId: string }) {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [task, setTask] = useState<"backup" | "restart">("backup");
  const [minutes, setMinutes] = useState(60);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const confirm = useConfirm();

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/servers/${serverId}/schedules`);
      if (!res.ok) throw new Error(`${res.status}`);
      setSchedules((await res.json()) as Schedule[]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (fn: () => Promise<Response>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `${res.status}`);
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="view schedules">
      <ViewHeader title="Schedules" description="Recurring backups and restarts" />

      <form
        className="toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void act(() =>
            fetch(`/api/servers/${serverId}/schedules`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ task, everyMinutes: minutes }),
            }),
          );
        }}
      >
        <label className="field">
          <span>Task</span>
          <select
            className="select"
            value={task}
            onChange={(e) => setTask(e.target.value as "backup" | "restart")}
          >
            <option value="backup">Backup</option>
            <option value="restart">Restart</option>
          </select>
        </label>
        <label className="field">
          <span>Repeat</span>
          <select
            className="select"
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {PRESETS.map((p) => (
              <option key={p.minutes} value={p.minutes}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          <IconPlus size={14} /> Add schedule
        </button>
      </form>

      {error && <Alert>{error}</Alert>}

      {loading ? (
        <Empty title="Loading…" />
      ) : schedules.length === 0 ? (
        <Empty icon={<IconClock size={20} />} title="No schedules yet" />
      ) : (
        <ul className="list filelist">
          {schedules.map((schedule) => (
            <li key={schedule.id}>
              {schedule.task === "backup" ? <IconArchive /> : <IconRestart />}
              <span className="item-main">
                <span className="item-title capitalize">{schedule.task}</span>
                <span className="item-sub">
                  {PRESETS.find((p) => p.minutes === schedule.everyMinutes)?.label ??
                    `Every ${formatInterval(schedule.everyMinutes)}`}
                </span>
              </span>
              <span className="item-meta">Next {formatWhen(schedule.nextRun)}</span>
              <button
                className="btn btn-ghost btn-ghost-danger btn-icon"
                title="delete schedule"
                aria-label={`delete ${schedule.task} schedule`}
                disabled={busy}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Delete schedule",
                    message: `Delete this ${schedule.task} schedule?`,
                    action: "Delete",
                  });
                  if (!ok) return;
                  void act(() =>
                    fetch(`/api/servers/${serverId}/schedules/${schedule.id}`, {
                      method: "DELETE",
                    }),
                  );
                }}
              >
                <IconTrash size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatInterval(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

function formatWhen(epochMs: number): string {
  if (!epochMs) return "—";
  const diff = epochMs - Date.now();
  if (diff <= 0) return "due";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `in ${minutes}m`;
  if (minutes < 1440) return `in ${Math.round(minutes / 60)}h`;
  return `in ${Math.round(minutes / 1440)}d`;
}
