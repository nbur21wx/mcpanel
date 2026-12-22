import type { ServerState } from "./usePanel";

/** Colour per state, drawn from Minecraft's material palette. */
export const STATE_COLOR: Record<ServerState, string> = {
  running: "#79d488", // emerald
  starting: "#efc257", // gold
  stopping: "#efc257",
  created: "#8ba8f5", // lapis
  stopped: "#ff7d72", // redstone
  missing: "#8a9493", // stone
};

/** Lighten (positive) or darken (negative) a hex colour by a 0..1 amount. */
function shade(hex: string, amount: number): string {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
  const target = amount > 0 ? 255 : 0;
  const weight = Math.abs(amount);
  return `#${channels
    .map((c) => Math.round(c + (target - c) * weight).toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * Isometric block icon, tinted by server state.
 * Three faces with distinct shades read as a solid cube at any size.
 */
export function BlockIcon({
  state,
  size = 18,
}: {
  state: ServerState;
  size?: number;
}) {
  const base = STATE_COLOR[state] ?? STATE_COLOR.missing;
  return (
    <svg
      width={size}
      height={Math.round(size * 1.15)}
      viewBox="0 0 20 23"
      aria-hidden="true"
      style={{ display: "block" }}
    >
      {/* top face: lit */}
      <polygon points="10,1 19,6 10,11 1,6" fill={shade(base, 0.34)} />
      {/* left face: mid */}
      <polygon points="1,6 10,11 10,22 1,17" fill={base} />
      {/* right face: shadowed */}
      <polygon points="19,6 10,11 10,22 19,17" fill={shade(base, -0.3)} />
      {/* block edge */}
      <polygon
        points="10,1 19,6 10,11 1,6"
        fill="none"
        stroke="rgba(0,0,0,0.35)"
        strokeWidth="0.5"
      />
    </svg>
  );
}
