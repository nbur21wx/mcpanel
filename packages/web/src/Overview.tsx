import type { ServerMetrics } from "../../agent/src/protocol";
import type { ServerRecord } from "./api";
import { BlockIcon } from "./BlockIcon";
import { Chart } from "./Chart";
import { Card, fullness, SERIES, Strip } from "./dash";
import { formatBytes, TYPE_NAMES } from "./format";
import {
  IconCpu,
  IconDisk,
  IconFolder,
  IconMemory,
  IconPlay,
  IconServer,
  IconUsers,
  IconDashboard,
} from "./Icons";
import type { AgentInfo } from "./useAgents";
import type { ServerState } from "./usePanel";

const STEP = 5000;
const SLOTS = 60;

interface Totals {
  at: number;
  /** Percentages of what is allotted (CPU, memory) or of the disk itself. */
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  running: number;
  cores: number;
  memoryUsed: number;
  memoryLimit: number;
  diskUsed: number;
  diskTotal: number;
}

/** Line every server's samples up on one five-second grid and add them. */
function combine(
  metrics: Record<string, ServerMetrics[]>,
  agentOf: (server: string) => string,
): Totals[] {
  const histories = Object.entries(metrics).filter(([, h]) => h.length > 0);
  if (histories.length === 0) return [];
  const newest = Math.max(...histories.map(([, h]) => h[h.length - 1]!.at));
  const oldest = Math.min(...histories.map(([, h]) => h[0]!.at));
  const count = Math.min(SLOTS, Math.floor((newest - oldest) / STEP) + 1);

  return Array.from({ length: count }, (_, slot) => {
    const at = newest - (count - 1 - slot) * STEP;
    let cpu = 0;
    let cores = 0;
    let running = 0;
    let memoryUsed = 0;
    let memoryLimit = 0;
    // One host filesystem per machine, however many servers sit on it.
    const disks = new Map<string, { used: number; total: number }>();

    for (const [server, history] of histories) {
      let sample: ServerMetrics | undefined;
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i]!.at <= at + STEP / 2) {
          sample = history[i];
          break;
        }
      }
      if (!sample || sample.at < at - 2 * STEP) continue;
      if (sample.cpuPercent !== null) {
        running += 1;
        cpu += sample.cpuPercent;
        cores += sample.cpuLimit ?? 1;
        memoryUsed += sample.memoryBytes ?? 0;
        memoryLimit += sample.memoryLimitBytes ?? 0;
      }
      if (sample.diskTotalBytes !== null && sample.diskFreeBytes !== null) {
        disks.set(agentOf(server), {
          used: sample.diskTotalBytes - sample.diskFreeBytes,
          total: sample.diskTotalBytes,
        });
      }
    }

    const diskUsed = [...disks.values()].reduce((sum, d) => sum + d.used, 0);
    const diskTotal = [...disks.values()].reduce((sum, d) => sum + d.total, 0);
    return {
      at,
      running,
      cores,
      memoryUsed,
      memoryLimit,
      diskUsed,
      diskTotal,
      cpu: cores ? cpu / cores : 0,
      memory: memoryLimit ? (memoryUsed / memoryLimit) * 100 : 0,
      disk: diskTotal ? (diskUsed / diskTotal) * 100 : null,
    };
  });
}

const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : `${value.toFixed(1)}%`;

export function Overview({
  servers,
  statuses,
  metrics,
  records,
  agents,
  canCreate,
  onCreate,
  onSelect,
}: {
  servers: string[];
  statuses: Record<string, ServerState>;
  metrics: Record<string, ServerMetrics[]>;
  records: ServerRecord[];
  agents: AgentInfo;
  canCreate: boolean;
  onCreate: () => void;
  onSelect: (server: string) => void;
}) {
  const agentOf = (server: string) => agents.locations[server]?.agentId ?? "";
  const totals = combine(metrics, agentOf);
  const now = totals[totals.length - 1];
  const times = totals.map((t) => t.at);

  const latest = (server: string) => {
    const history = metrics[server];
    return history?.[history.length - 1];
  };
  const isRunning = (server: string) => statuses[server] === "running";
  const playersOn = (server: string) => {
    const m = latest(server);
    return isRunning(server) && m?.rcon ? m.online : 0;
  };
  const sum = (list: string[], get: (server: string) => number) =>
    list.reduce((total, server) => total + get(server), 0);
  const filesBytes = sum(servers, (s) => latest(s)?.diskBytes ?? 0);

  return (
    <div className="view overview">
      <Strip
        items={[
          { icon: IconServer, label: "Servers", value: servers.length },
          { icon: IconPlay, label: "Running", value: servers.filter(isRunning).length },
          { icon: IconUsers, label: "Players online", value: sum(servers, playersOn) },
          { icon: IconDashboard, label: "Machines", value: agents.agentIds.length },
          { icon: IconFolder, label: "Server files", value: formatBytes(filesBytes) },
        ]}
      />

      <div className="cards">
        <Card
          icon={IconCpu}
          title="CPU in use"
          value={percent(now?.cpu)}
          meter={(now?.cpu ?? 0) / 100}
          level={fullness((now?.cpu ?? 0) / 100)}
          footer={[
            `of ${now?.cores ?? 0} allotted cores`,
            `${now?.running ?? 0} running`,
          ]}
        >
          <Chart
            label="CPU"
            times={times}
            max={100}
            format={(v) => `${v.toFixed(0)}%`}
            series={[{ name: "CPU", color: SERIES.one, values: totals.map((t) => t.cpu) }]}
          />
        </Card>
        <Card
          icon={IconMemory}
          title="Memory in use"
          value={percent(now?.memory)}
          meter={(now?.memory ?? 0) / 100}
          level={fullness((now?.memory ?? 0) / 100)}
          footer={[
            `${formatBytes(now?.memoryUsed ?? 0)} used`,
            `${formatBytes(now?.memoryLimit ?? 0)} allotted`,
          ]}
        >
          <Chart
            label="Memory"
            times={times}
            max={100}
            format={(v) => `${v.toFixed(0)}%`}
            series={[{ name: "Memory", color: SERIES.one, values: totals.map((t) => t.memory) }]}
          />
        </Card>
        <Card
          icon={IconDisk}
          title="Host disk"
          value={percent(now?.disk)}
          meter={(now?.disk ?? 0) / 100}
          level={fullness((now?.disk ?? 0) / 100)}
          footer={[
            `${formatBytes(now?.diskUsed ?? 0)} used`,
            `${formatBytes(now?.diskTotal ?? 0)} total`,
          ]}
        >
          <Chart
            label="Host disk"
            times={times}
            max={100}
            format={(v) => `${v.toFixed(0)}%`}
            series={[{ name: "Disk", color: SERIES.one, values: totals.map((t) => t.disk) }]}
          />
        </Card>
      </div>

      <section className="block">
        <h3>Servers</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Server</th>
                <th>Status</th>
                <th>Players</th>
                <th>TPS</th>
                <th>CPU</th>
                <th>Memory</th>
                <th className="wide">Version</th>
                <th className="wide">Port</th>
              </tr>
            </thead>
            <tbody>
              {servers.length === 0 && (
                <tr>
                  <td colSpan={8} className="table-empty">
                    No servers yet.
                    {canCreate && (
                      <button className="btn btn-sm" onClick={onCreate}>
                        Create a server
                      </button>
                    )}
                  </td>
                </tr>
              )}
              {servers.map((server) => {
                const state = statuses[server] ?? "missing";
                const m = latest(server);
                const up = isRunning(server) ? m : undefined;
                const record = records.find((r) => r.id === server);
                return (
                  <tr key={server}>
                    <td>
                      <button className="row-link" onClick={() => onSelect(server)}>
                        <BlockIcon state={state} size={14} />
                        {server}
                      </button>
                    </td>
                    <td className={`state-text ${state}`}>{state}</td>
                    <td>{up?.rcon ? (up.max ? `${up.online}/${up.max}` : up.online) : "—"}</td>
                    <td>{up?.tps[0]?.toFixed(1) ?? "—"}</td>
                    <td>
                      {up?.cpuPercent == null
                        ? "—"
                        : `${(up.cpuPercent / (up.cpuLimit ?? 1)).toFixed(0)}%`}
                    </td>
                    <td>{up?.memoryBytes == null ? "—" : formatBytes(up.memoryBytes)}</td>
                    <td className="wide">
                      {record ? `${TYPE_NAMES[record.type] ?? record.type} ${record.version}` : "—"}
                    </td>
                    <td className="wide">{record?.port ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="block">
        <h3>Machines</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Machine</th>
                <th>Servers</th>
                <th>Running</th>
                <th>Players</th>
                <th>Disk free</th>
              </tr>
            </thead>
            <tbody>
              {agents.agentIds.length === 0 && (
                <tr>
                  <td colSpan={5} className="table-empty">
                    No machine is connected. Start the agent on the machine that runs your servers.
                  </td>
                </tr>
              )}
              {agents.agentIds.map((id) => {
                const mine = servers.filter((s) => agentOf(s) === id);
                const free = mine.map((s) => latest(s)?.diskFreeBytes).find((v) => v != null);
                return (
                  <tr key={id}>
                    <td>{id}</td>
                    <td>{mine.length}</td>
                    <td>{mine.filter(isRunning).length}</td>
                    <td>{sum(mine, playersOn)}</td>
                    <td>{free == null ? "—" : formatBytes(free)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
