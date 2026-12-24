const PATHS = {
  home: "M1.5 7.2 7.25 2a1.1 1.1 0 0 1 1.5 0l5.75 5.2M3 6v7a1 1 0 0 0 1 1h2.5V9.5h3V14H12a1 1 0 0 0 1-1V6",
  inbox:
    "M1.5 9 4 3.5a1 1 0 0 1 .9-.6h6.2a1 1 0 0 1 .9.6L14.5 9v3.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1ZM1.5 9H5l1.25 2h3.5L11 9h3.5",
  plus: "M8 3.25v9.5M3.25 8h9.5",
  paperclip:
    "M12.75 7.25 8.1 11.9a3 3 0 0 1-4.24-4.24l4.95-4.95a2 2 0 0 1 2.83 2.83L6.9 10.28a1 1 0 0 1-1.41-1.41l4.24-4.25",
  search: "M7 11.75a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5ZM10.5 10.5l3.25 3.25",
  sidebar: "M2.75 3.25h10.5v9.5H2.75zM6.25 3.25v9.5",
  panel: "M2.75 3.25h10.5v9.5H2.75zM9.75 3.25v9.5",
  settings: "M2.75 4.75h6.5M11.75 4.75h1.5M2.75 11.25h1.5M6.75 11.25h6.5M10.5 3.25v3M5.5 9.75v3",
  branch:
    "M4.75 2.75v10.5M11.25 6.25a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11.25 6.25c0 3-6.5 2.5-6.5 5.5",
  repo: "M3.75 12.25V3.75c0-.55.45-1 1-1h7.5v8.5h-7.5a1 1 0 0 0-1 1Zm0 0c0 .55.45 1 1 1h7.5",
  chevronRight: "M6.5 4.25 10.25 8 6.5 11.75",
  chevronLeft: "M9.5 4.25 5.75 8l3.75 3.75",
  chevronDown: "M4.25 6.5 8 10.25l3.75-3.75",
  arrowUp: "M8 12.75V3.5M4 7.25 8 3.25l4 4",
  arrowDown: "M8 3.25v9.25M4 8.75l4 4 4-4",
  arrowRight: "M3.25 8h9.25M8.75 4l4 4-4 4",
  check: "m3.5 8.25 2.75 2.75 6.25-6.5",
  grip: "M6 4.25h.01M10 4.25h.01M6 8h.01M10 8h.01M6 11.75h.01M10 11.75h.01",
  x: "M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5",
  alert: "M8 13.75a5.75 5.75 0 1 0 0-11.5 5.75 5.75 0 0 0 0 11.5ZM8 5v3.5M8 10.75v.25",
  terminal: "M2.75 3.25h10.5v9.5H2.75zM5 6.25 7 8l-2 1.75M8.5 10h2.5",
  globe:
    "M8 13.75a5.75 5.75 0 1 0 0-11.5 5.75 5.75 0 0 0 0 11.5ZM2.5 8h11M8 2.25c1.5 1.6 2.25 3.5 2.25 5.75S9.5 12.15 8 13.75C6.5 12.15 5.75 10.25 5.75 8S6.5 3.85 8 2.25Z",
  copy: "M5.75 5.75h7v7h-7zM3.25 10.25v-7h7",
  stop: "M4.5 4.5h7v7h-7z",
  image:
    "M2.75 3.25h10.5v9.5H2.75zM2.75 10.5l3-3 3.5 3.5M9.25 9.5l1.25-1.25 2.75 2.75M10.25 6a.25.25 0 1 0 0-.5.25.25 0 0 0 0 .5Z",
  video: "M2.25 4.25h8v7.5h-8zM10.25 6.75l3.5-2v6.5l-3.5-2",
  external: "M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.25 9.25v4h-8.5v-8.5h4",
  refresh: "M13.25 8a5.25 5.25 0 1 1-1.54-3.71M13.25 2.75v2.5h-2.5",
  diff: "M8 2.5v6.5M4.75 5.75h6.5M4.75 12.75h6.5",
  moon: "M13.25 9.6A5.5 5.5 0 1 1 6.4 2.75a4.5 4.5 0 0 0 6.85 6.85Z",
  sun: "M8 10.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06",
  sparkles: "M8 2.25 9.25 6.75 13.75 8 9.25 9.25 8 13.75 6.75 9.25 2.25 8 6.75 6.75Z",
  bolt: "M8.85 2.25 3.75 9h4.25l-.85 4.75L12.25 7H8Z",
  list: "M5.75 4.25h7.5M5.75 8h7.5M5.75 11.75h7.5M2.75 4.25h.01M2.75 8h.01M2.75 11.75h.01",
  columns: "M2.75 3.25h10.5v9.5H2.75zM8 3.25v9.5",
  chart: "M2.75 2.75v10.5h10.5M5.25 10.25l2.5-3 2 1.75 3-4",
  box: "M8 1.75l5.5 3.15v6.2L8 14.25 2.5 11.1V4.9ZM2.5 4.9 8 8.05l5.5-3.15M8 8.05v6.2",
  pencil: "M2.75 13.25l.75-3 7.5-7.5a1.6 1.6 0 0 1 2.25 2.25l-7.5 7.5ZM9.5 4.25l2.25 2.25",
  expand: "M2.75 5.25v-2.5h2.5M13.25 5.25v-2.5h-2.5M2.75 10.75v2.5h2.5M13.25 10.75v2.5h-2.5",
  compress: "M5.25 2.75v2.5h-2.5M10.75 2.75v2.5h2.5M5.25 13.25v-2.5h-2.5M10.75 13.25v-2.5h2.5",
  file: "M4.25 2.75h4.5l3 3v7.5h-7.5zM8.75 2.75v3h3",
  defer: "M3 3.5h6M3 7h4M3 10.5h3M11.5 6v7m-2.75-2.75L11.5 13l2.75-2.75",
  chat: "M3.25 7.5a4.75 4 0 1 1 2.5 3.5l-2.5 1.25.75-2.25A3.9 3.9 0 0 1 3.25 7.5Z",
  play: "M5 3.5v9l7-4.5z",
  monitor: "M2.25 3.25h11.5v7.5H2.25zM5.5 13.25h5M8 10.75v2.5",
  phone: "M4.75 2.25h6.5v11.5h-6.5zM7.25 11.5h1.5",
  more: "M3.25 8.35a.35.35 0 1 0 0-.7.35.35 0 0 0 0 .7ZM8 8.35a.35.35 0 1 0 0-.7.35.35 0 0 0 0 .7ZM12.75 8.35a.35.35 0 1 0 0-.7.35.35 0 0 0 0 .7Z",
  chevronUp: "M4.25 9.75 8 6l3.75 3.75",
  people:
    "M6 8a2.4 2.4 0 1 0 0-4.8A2.4 2.4 0 0 0 6 8Zm-4 5v-1a4 4 0 0 1 8 0v1M10.8 3.5a2.2 2.2 0 0 1 0 4.3M11.7 9.2a3.5 3.5 0 0 1 2.5 3.4",
  helm: "M8 9.4a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8ZM8 12.1a4.1 4.1 0 1 0 0-8.2 4.1 4.1 0 0 0 0 8.2ZM8 1.4v5.2M8 9.4v5.2M9.21 7.3l4.51-2.6M6.79 8.7l-4.51 2.6M9.21 8.7l4.51 2.6M6.79 7.3 2.28 4.7",
  thread: "M3.25 4.25h9.5M3.25 8h9.5M3.25 11.75h5.5",
  scout: "M3.75 2.75v4.5a3 3 0 0 0 3 3h5.5M9.5 7.25l3 3-3 3",
  fork: "M5 2.75v10.5M11 2.75v2a3 3 0 0 1-3 3H5",
  pin: "M8 13.75s4.25-4.1 4.25-7.1a4.25 4.25 0 1 0-8.5 0c0 3 4.25 7.1 4.25 7.1ZM8 8.5a1.85 1.85 0 1 0 0-3.7 1.85 1.85 0 0 0 0 3.7Z",
  trash: "M3 4.25h10M6.25 4.25v-1.5h3.5v1.5M4.5 4.25l.5 9h6l.5-9M6.75 6.75v4M9.25 6.75v4",
} as const;

export type IconName = keyof typeof PATHS;

const WEIGHT = new Map<IconName, number>([["helm", 1.2]]);

const FILLED = new Set<IconName>(["stop", "play"]);

export const Icon = ({
  name,
  size = 16,
  label,
  className,
}: {
  name: IconName;
  size?: number;
  label?: string;
  className?: string;
}) => {
  const fill = FILLED.has(name);

  return (
    <svg
      className={className === undefined ? "icon" : `icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill={fill ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={fill ? 1 : (WEIGHT.get(name) ?? 1.5)}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label === undefined ? undefined : "img"}
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
    >
      <path d={PATHS[name]} />
    </svg>
  );
};

const AMBER_CYCLES = {
  idle: 2200,
  working: 780,
  done: 1050,
  celebrate: 820,
  sleeping: 2800,
} as const;

export const Amber = ({ pose }: { pose: keyof typeof AMBER_CYCLES }) => (
  <span className="amber" data-pose={pose} aria-hidden="true">
    <img
      key={pose}
      src={`/sprites/${pose}.webp`}
      width={384}
      height={64}
      alt=""
      style={{ animationDuration: `${AMBER_CYCLES[pose]}ms` }}
    />
  </span>
);

const DOTS = [2, 6, 10] as const;

export const DotGrid = ({
  size = 12,
  tone,
}: {
  size?: number;
  tone?: "signal" | "working" | undefined;
}) => (
  <svg
    className="dot-grid"
    data-tone={tone}
    width={size}
    height={size}
    viewBox="0 0 12 12"
    fill="currentColor"
    aria-hidden="true"
  >
    {DOTS.flatMap((y) => DOTS.map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.15" />))}
  </svg>
);

export const Spinner = ({ size = 13 }: { size?: number }) => (
  <svg
    className="spinner"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.75" />
    <path
      d="M8 2.25A5.75 5.75 0 0 1 13.75 8"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
    />
  </svg>
);
