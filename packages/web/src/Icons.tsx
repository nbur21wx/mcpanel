/** Inline stroke icons; no icon dependency. */

export interface IconProps {
  size?: number;
  className?: string;
}

function svg(path: React.ReactNode, { size = 15, className }: IconProps = {}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {path}
    </svg>
  );
}

export const IconPlay = (p: IconProps) => svg(<polygon points="6 3 20 12 6 21 6 3" />, p);
export const IconStop = (p: IconProps) => svg(<rect x="5" y="5" width="14" height="14" rx="2" />, p);
export const IconRestart = (p: IconProps) =>
  svg(
    <>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <polyline points="21 3 21 9 15 9" />
    </>,
    p,
  );
export const IconTrash = (p: IconProps) =>
  svg(
    <>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </>,
    p,
  );
export const IconPlus = (p: IconProps) => svg(<path d="M12 5v14M5 12h14" />, p);
export const IconTerminal = (p: IconProps) =>
  svg(
    <>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </>,
    p,
  );
export const IconFolder = (p: IconProps) =>
  svg(<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />, p);
export const IconArchive = (p: IconProps) =>
  svg(
    <>
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </>,
    p,
  );
export const IconPuzzle = (p: IconProps) =>
  svg(
    <path d="M19.4 14.5a2 2 0 0 1 2.6 2.6 2 2 0 0 1-2.6 2.6 2 2 0 0 0-2.6 2.6H6a2 2 0 0 1-2-2v-3.4a2 2 0 0 1-2-2 2 2 0 0 1 2-2V6a2 2 0 0 1 2-2h3.4a2 2 0 0 1 2 2 2 2 0 0 0 2 2 2 2 0 0 0 2-2V4h3.4a2 2 0 0 1 2 2v8.5z" />,
    p,
  );
export const IconClock = (p: IconProps) =>
  svg(
    <>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </>,
    p,
  );
export const IconUsers = (p: IconProps) =>
  svg(
    <>
      <path d="M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9.5" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>,
    p,
  );
export const IconKey = (p: IconProps) =>
  svg(
    <>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M10.7 12.3 21 2M17 6l3 3M14 9l3 3" />
    </>,
    p,
  );
export const IconLogout = (p: IconProps) =>
  svg(
    <>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </>,
    p,
  );
export const IconSearch = (p: IconProps) =>
  svg(
    <>
      <circle cx="11" cy="11" r="7" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" />
    </>,
    p,
  );
export const IconFile = (p: IconProps) =>
  svg(
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </>,
    p,
  );
export const IconX = (p: IconProps) => svg(<path d="M18 6 6 18M6 6l12 12" />, p);
export const IconSave = (p: IconProps) =>
  svg(
    <>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </>,
    p,
  );
export const IconWifi = (p: IconProps) =>
  svg(
    <>
      <path d="M5 12.5a10 10 0 0 1 14 0" />
      <path d="M8.5 16a5 5 0 0 1 7 0" />
      <line x1="12" y1="19.5" x2="12" y2="19.5" />
      <path d="M2 9a15 15 0 0 1 20 0" />
    </>,
    p,
  );
export const IconServer = (p: IconProps) =>
  svg(
    <>
      <rect x="3" y="3" width="18" height="7" rx="1.5" />
      <rect x="3" y="14" width="18" height="7" rx="1.5" />
      <line x1="7" y1="6.5" x2="7" y2="6.5" />
      <line x1="7" y1="17.5" x2="7" y2="17.5" />
    </>,
    p,
  );
export const IconAlert = (p: IconProps) =>
  svg(
    <>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </>,
    p,
  );
export const IconCheck = (p: IconProps) => svg(<polyline points="20 6 9 17 4 12" />, p);
export const IconChart = (p: IconProps) =>
  svg(<path d="M3 3v18h18M7 14l4-4 3 3 5-6" />, p);
export const IconDashboard = (p: IconProps) =>
  svg(
    <>
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
    </>,
    p,
  );
export const IconCpu = (p: IconProps) =>
  svg(
    <>
      <rect x="6" y="6" width="12" height="12" />
      <rect x="10" y="10" width="4" height="4" />
      <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
    </>,
    p,
  );
export const IconMemory = (p: IconProps) =>
  svg(
    <>
      <path d="M3 7h18v9H3z" />
      <path d="M7 16v3M12 16v3M17 16v3M7 10v3M12 10v3M17 10v3" />
    </>,
    p,
  );
export const IconDisk = (p: IconProps) =>
  svg(
    <>
      <path d="M3 5h18v14H3z" />
      <path d="M3 14h18M16 17h2" />
    </>,
    p,
  );
export const IconNetwork = (p: IconProps) =>
  svg(
    <>
      <path d="M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6z" />
      <path d="M12 8v4M6 16v-4h12v4" />
    </>,
    p,
  );
export const IconGauge = (p: IconProps) =>
  svg(
    <>
      <path d="M4 18a9 9 0 1 1 16 0" />
      <path d="M12 14l4-4" />
    </>,
    p,
  );
export const IconPlug = (p: IconProps) =>
  svg(
    <>
      <path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0z" />
      <path d="M12 17v5" />
    </>,
    p,
  );
