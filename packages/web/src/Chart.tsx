import { useMemo } from "react";
import { EvilAreaChart } from "@/components/evilcharts/charts/recharts-area-chart";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";

export interface Series {
  name: string;
  color: string;
  values: Array<number | null>;
}

/** A small history chart. It wipes in when it first appears. */
export function Chart({
  label,
  times,
  series,
  format,
  max,
}: {
  label: string;
  times: number[];
  series: Series[];
  format: (value: number) => string;
  /** Fixed top of the scale; otherwise it follows the data. */
  max?: number;
}) {
  const peak = Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const top = max ?? (peak > 0 ? peak * 1.15 : 1);
  const drawable = series.some((s) => s.values.filter((v) => v !== null).length > 1);

  const data = useMemo(
    () =>
      times.map((at, index): Record<string, unknown> => ({
        at,
        ...Object.fromEntries(series.map((s, i) => [`s${i}`, s.values[index] ?? null])),
      })),
    [times, series],
  );
  // EvilCharts takes colours as a config, keyed by the row's field names.
  const config: ChartConfig = Object.fromEntries(
    series.map((s, i) => [`s${i}`, { label: s.name, colors: { light: [s.color] } }]),
  );

  const span = times.length > 1 ? times[times.length - 1]! - times[0]! : 0;
  const ago =
    span >= 90_000 ? `${Math.round(span / 60_000)} min ago` : `${Math.round(span / 1000)}s ago`;
  const many = series.length > 1;

  return (
    <div className="chart">
      <div className="chart-head">
        {many && (
          <ul className="legend">
            {series.map((s) => (
              <li key={s.name}>
                <span style={{ background: s.color }} />
                {s.name}
              </li>
            ))}
          </ul>
        )}
        {/* The value at the top edge: without it the line has no scale. */}
        <span className="chart-top">{peak > 0 || max ? format(top) : ""}</span>
      </div>
      {/* A group, not an image: the chart inside takes focus and arrow keys. */}
      <div className="plot" role="group" aria-label={`${label} history, peak ${format(peak)}`}>
        {drawable ? (
          <EvilAreaChart
            data={data}
            config={config}
            curveType="monotone"
            chartProps={{ margin: { top: 6, right: 4, bottom: 2, left: 4 } }}
          >
            <EvilAreaChart.Grid />
            <EvilAreaChart.YAxis hide domain={[0, top]} />
            <EvilAreaChart.Tooltip
              variant="frosted-glass"
              valueFormatter={format}
              rowLabel={(row) => new Date(row.at as number).toLocaleTimeString()}
            />
            {series.map((s, i) => (
              <EvilAreaChart.Area key={s.name} dataKey={`s${i}`} strokeVariant="solid" strokeWidth={1.5}>
                <EvilAreaChart.ActiveDot variant="colored-border" />
              </EvilAreaChart.Area>
            ))}
          </EvilAreaChart>
        ) : (
          <p className="plot-empty">No readings yet</p>
        )}
      </div>
      <div className="chart-axis" aria-hidden="true">
        <span>{ago}</span>
        <span>now</span>
      </div>
    </div>
  );
}
