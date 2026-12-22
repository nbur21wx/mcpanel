/** The pieces the overview and each server's dashboard are built from. */
import type { ReactNode } from "react";
import type { IconProps } from "./Icons";

export type Icon = (props: IconProps) => React.JSX.Element;

/** Single-series charts use the accent; pairs use colour-blind-safe blue and orange. */
export const SERIES = { one: "#52d3c6", a: "#3987e5", b: "#d95926" };

/** A row of headline counts, joined into one bar. */
export function Strip({
  items,
}: {
  items: Array<{ icon: Icon; label: string; value: ReactNode }>;
}) {
  return (
    <dl className="strip">
      {items.map(({ icon: Glyph, label, value }) => (
        <div key={label}>
          <Glyph size={22} />
          <span>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </span>
        </div>
      ))}
    </dl>
  );
}

export function Meter({
  label,
  fraction,
  level,
}: {
  label: string;
  fraction: number;
  level?: "warn" | "danger" | null;
}) {
  const percent = Math.min(1, Math.max(0, fraction)) * 100;
  return (
    <div
      className={`meter${level ? ` ${level}` : ""}`}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <span style={{ width: `${percent}%` }} />
    </div>
  );
}

/** How worried to be about a resource that is bad when full. */
export function fullness(fraction: number): "warn" | "danger" | null {
  return fraction >= 0.9 ? "danger" : fraction >= 0.75 ? "warn" : null;
}

export function Card({
  icon: Glyph,
  title,
  value,
  meter,
  level,
  footer,
  children,
}: {
  icon: Icon;
  title: string;
  value: ReactNode;
  /** 0 to 1; omitted for readings with no natural maximum. */
  meter?: number;
  level?: "warn" | "danger" | null;
  footer: [ReactNode, ReactNode?];
  children?: ReactNode;
}) {
  return (
    <section className="card" aria-label={title}>
      <header>
        <Glyph size={18} />
        <h4>{title}</h4>
        {/* Said in words too, so colour is not the only warning. */}
        {level && <span className={`flag ${level}`}>{level === "danger" ? "very high" : "high"}</span>}
        <p className="card-value">{value}</p>
      </header>
      {meter !== undefined && <Meter label={title} fraction={meter} level={level} />}
      {children}
      <footer>
        <span>{footer[0]}</span>
        <span>{footer[1]}</span>
      </footer>
    </section>
  );
}
