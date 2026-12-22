import type { ServerMetrics } from "../../agent/src/protocol";
import { Chart } from "./Chart";
import { Card, fullness, SERIES, Strip } from "./dash";
import { formatBytes, formatDuration } from "./format";
import {
  IconChart,
  IconClock,
  IconCpu,
  IconDisk,
  IconFolder,
  IconGauge,
  IconMemory,
  IconNetwork,
  IconPlug,
  IconUsers,
} from "./Icons";
import { Empty } from "./ui";

const rate = (value: number) => `${formatBytes(value)}/s`;
const orDash = <T,>(value: T | null | undefined, format: (v: T) => string) =>
  value === null || value === undefined ? "—" : format(value);

/** One server's dashboard. */
export function Stats({
  history,
  running,
  port,
}: {
  history: ServerMetrics[];
  running: boolean;
  port: number | undefined;
}) {
  const now = history[history.length - 1];
  if (!now) {
    return (
      <div className="view stats">
        <Empty icon={<IconChart size={20} />} title="Waiting for the first reading…" />
      </div>
    );
  }

  const times = history.map((m) => m.at);
  const pick = (get: (m: ServerMetrics) => number | null) => history.map(get);
  const cpu = (m: ServerMetrics) =>
    m.cpuPercent === null ? null : m.cpuPercent / (m.cpuLimit ?? 1);
  const live = running && now.cpuPercent !== null;
  const game = running && now.rcon;
  const waiting = running ? "waiting for RCON" : "server is stopped";
  const tps = game ? now.tps[0] : undefined;
  const memory =
    live && now.memoryLimitBytes ? (now.memoryBytes ?? 0) / now.memoryLimitBytes : 0;
  const diskUsed =
    now.diskTotalBytes !== null && now.diskFreeBytes !== null
      ? now.diskTotalBytes - now.diskFreeBytes
      : null;
  const disk = diskUsed !== null && now.diskTotalBytes ? diskUsed / now.diskTotalBytes : 0;
  const both = (a: number | null, b: number | null) =>
    a === null && b === null ? null : (a ?? 0) + (b ?? 0);

  return (
    <div className="view stats">
      <Strip
        items={[
          {
            icon: IconUsers,
            label: "Players",
            value: game ? (now.max ? `${now.online}/${now.max}` : now.online) : "—",
          },
          {
            icon: IconClock,
            label: "Uptime",
            value:
              running && now.startedAt
                ? formatDuration(now.at - new Date(now.startedAt).getTime())
                : "—",
          },
          { icon: IconFolder, label: "Server files", value: orDash(now.diskBytes, formatBytes) },
          { icon: IconPlug, label: "Port", value: port ?? "—" },
        ]}
      />

      <div className="cards">
        <Card
          icon={IconCpu}
          title="CPU"
          value={live ? `${cpu(now)!.toFixed(1)}%` : "—"}
          meter={live ? cpu(now)! / 100 : 0}
          level={live ? fullness(cpu(now)! / 100) : null}
          footer={[now.cpuLimit ? `of ${now.cpuLimit} allotted cores` : "of one core"]}
        >
          <Chart
            label="CPU"
            times={times}
            max={100}
            format={(v) => `${v.toFixed(0)}%`}
            series={[{ name: "CPU", color: SERIES.one, values: pick(cpu) }]}
          />
        </Card>

        <Card
          icon={IconMemory}
          title="Memory"
          value={live ? `${(memory * 100).toFixed(1)}%` : "—"}
          meter={memory}
          level={fullness(memory)}
          footer={[
            live ? `${orDash(now.memoryBytes, formatBytes)} used` : "not in use",
            live ? `${orDash(now.memoryLimitBytes, formatBytes)} limit` : "",
          ]}
        >
          <Chart
            label="Memory"
            times={times}
            max={now.memoryLimitBytes ?? undefined}
            format={formatBytes}
            series={[{ name: "Memory", color: SERIES.one, values: pick((m) => m.memoryBytes) }]}
          />
        </Card>

        {/* Twenty ticks a second is full speed. */}
        <Card
          icon={IconGauge}
          title="TPS"
          value={tps === undefined ? "—" : tps.toFixed(1)}
          meter={tps === undefined ? 0 : tps / 20}
          footer={[
            tps === undefined
              ? waiting
              : now.mspt === null
                ? "20 is full speed"
                : `${now.mspt.toFixed(1)} ms per tick`,
            tps === undefined ? "" : tps < 15 ? "lagging badly" : tps < 18 ? "lagging" : "full speed",
          ]}
        >
          <Chart
            label="TPS"
            times={times}
            max={20}
            format={(v) => `${v.toFixed(1)} TPS`}
            series={[{ name: "TPS", color: SERIES.one, values: pick((m) => m.tps[0] ?? null) }]}
          />
        </Card>

        <Card
          icon={IconNetwork}
          title="Network"
          value={live ? orDash(both(now.netRxRate, now.netTxRate), rate) : "—"}
          footer={
            live
              ? [`↓ ${orDash(now.netRxRate, rate)} in`, `↑ ${orDash(now.netTxRate, rate)} out`]
              : ["no traffic"]
          }
        >
          {live && (
            <p className="hint">
              Since start: {orDash(now.netRxBytes, formatBytes)} in,{" "}
              {orDash(now.netTxBytes, formatBytes)} out
            </p>
          )}
          <Chart
            label="Network traffic"
            times={times}
            format={rate}
            series={[
              { name: "Received", color: SERIES.a, values: pick((m) => m.netRxRate) },
              { name: "Sent", color: SERIES.b, values: pick((m) => m.netTxRate) },
            ]}
          />
        </Card>

        <Card
          icon={IconDisk}
          title="Disk activity"
          value={live ? orDash(both(now.diskReadRate, now.diskWriteRate), rate) : "—"}
          footer={
            live
              ? [
                  `${orDash(now.diskReadRate, rate)} read`,
                  `${orDash(now.diskWriteRate, rate)} write`,
                ]
              : ["idle"]
          }
        >
          <Chart
            label="Disk activity"
            times={times}
            format={rate}
            series={[
              { name: "Read", color: SERIES.a, values: pick((m) => m.diskReadRate) },
              { name: "Write", color: SERIES.b, values: pick((m) => m.diskWriteRate) },
            ]}
          />
        </Card>

        <Card
          icon={IconDisk}
          title="Host disk"
          value={diskUsed === null ? "—" : `${(disk * 100).toFixed(1)}%`}
          meter={disk}
          level={fullness(disk)}
          footer={[
            `${orDash(now.diskFreeBytes, formatBytes)} free`,
            `${orDash(now.diskTotalBytes, formatBytes)} total`,
          ]}
        >
          <Chart
            label="Host disk"
            times={times}
            max={100}
            format={(v) => `${v.toFixed(0)}%`}
            series={[
              {
                name: "Disk",
                color: SERIES.one,
                values: pick((m) =>
                  m.diskTotalBytes && m.diskFreeBytes !== null
                    ? (1 - m.diskFreeBytes / m.diskTotalBytes) * 100
                    : null,
                ),
              },
            ]}
          />
        </Card>
      </div>

      {game && (
        <section className="block">
          <h3>Online now</h3>
          {now.players.length === 0 ? (
            <p className="muted">Nobody online</p>
          ) : (
            <ul className="chips">
              {now.players.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <details className="history">
        <summary>History table</summary>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {["Time", "TPS", "CPU", "Memory", "Received", "Sent", "Read", "Write"].map(
                  (heading) => (
                    <th key={heading}>{heading}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {[...history].reverse().map((m) => (
                <tr key={m.at}>
                  <td>{new Date(m.at).toLocaleTimeString()}</td>
                  <td>{orDash(m.tps[0] ?? null, (v) => v.toFixed(1))}</td>
                  <td>{orDash(cpu(m), (v) => `${v.toFixed(0)}%`)}</td>
                  <td>{orDash(m.memoryBytes, formatBytes)}</td>
                  <td>{orDash(m.netRxRate, rate)}</td>
                  <td>{orDash(m.netTxRate, rate)}</td>
                  <td>{orDash(m.diskReadRate, rate)}</td>
                  <td>{orDash(m.diskWriteRate, rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
