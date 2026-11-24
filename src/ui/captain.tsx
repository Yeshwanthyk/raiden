import { Icon } from "./icon.tsx";

const PALETTES = ["coral", "tide", "kelp", "amber", "plum", "slate", "rose", "lagoon"] as const;

const MOTIFS = [
  <g key="helm">
    <circle cx="20" cy="20" r="7.5" />
    <circle cx="20" cy="20" r="2.25" className="avatar-fill" />
    <path d="M20 9.5v8M20 22.5v8M9.5 20h8M22.5 20h8M12.6 12.6l3.2 3.2M24.2 24.2l3.2 3.2M27.4 12.6l-3.2 3.2M15.8 24.2l-3.2 3.2" />
  </g>,
  <g key="compass">
    <circle cx="20" cy="20" r="9.5" />
    <path className="avatar-fill" d="m24.8 15.2-2.9 6.7-6.7 2.9 2.9-6.7Z" />
  </g>,
  <g key="spark">
    <path
      className="avatar-fill"
      d="M20 9.5c1 6 3.5 8.6 10.5 10.5C23.5 21.9 21 24.5 20 30.5 19 24.5 16.5 21.9 9.5 20 16.5 18.1 19 15.5 20 9.5Z"
    />
  </g>,
  <g key="shield">
    <path d="M20 9.75 28.25 12.75v6.5c0 5.25-3.25 9-8.25 11-5-2-8.25-5.75-8.25-11v-6.5Z" />
    <path
      className="avatar-fill"
      d="m20 15 1.5 3.1 3.4.5-2.45 2.35.6 3.35L20 22.7l-3.05 1.6.6-3.35-2.45-2.35 3.4-.5Z"
    />
  </g>,
  <g key="anchor">
    <circle cx="20" cy="12.25" r="2.5" />
    <path d="M20 14.75V30M15.25 18.5h9.5M10.75 22.5c.5 4.5 4 7.5 9.25 7.5s8.75-3 9.25-7.5" />
  </g>,
  <g key="sail">
    <path className="avatar-fill" d="M19 9.5v14.75H10.5Z" />
    <path d="M22 13.5v10.75h7.25ZM9.5 27.75c2 2 4 2 5.25 0 1.5 2 4 2 5.25 0 1.5 2 4 2 5.25 0 1.25 2 3.25 2 5.25 0" />
  </g>,
  <g key="beacon">
    <path d="M16.75 30.25 18 17h4l1.25 13.25ZM17.25 17v-3.5L20 10.75l2.75 2.75V17M14.25 30.25h11.5" />
    <path d="m12.75 13-3-1.25M12.5 16.25l-3 1M27.25 13l3-1.25M27.5 16.25l3 1" />
  </g>,
  <g key="wave">
    <path d="M9.5 16c2.6-3.25 5-3.25 7 0s4.4 3.25 7 0 5-3.25 7 0M9.5 22c2.6-3.25 5-3.25 7 0s4.4 3.25 7 0 5-3.25 7 0M9.5 28c2.6-3.25 5-3.25 7 0s4.4 3.25 7 0 5-3.25 7 0" />
  </g>,
] as const;

const hash = (text: string) => {
  let value = 2_166_136_261;

  for (const character of text) {
    value = Math.imul(value ^ (character.codePointAt(0) ?? 0), 16_777_619) >>> 0;
  }

  return value;
};

export const avatarOf = (id: string) => {
  const value = hash(id);

  return {
    palette: PALETTES[value % PALETTES.length],
    motif: Math.floor(value / PALETTES.length) % MOTIFS.length,
  };
};

export const CaptainAvatar = ({
  id,
  size = 38,
  travels = false,
}: {
  id: string;
  size?: number;
  travels?: boolean;
}) => {
  const { palette, motif } = avatarOf(id);

  return (
    <svg
      className="captain-avatar"
      data-palette={palette}
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={travels ? { viewTransitionName: `captain-${id}` } : undefined}
    >
      <rect className="avatar-tile" width="40" height="40" rx="11.5" stroke="none" />
      {MOTIFS[motif]}
    </svg>
  );
};

const TIERS = {
  captain: { tier: "captain", icon: "helm", label: "Captain" },
  session: { tier: "thread", icon: "thread", label: "Thread" },
  subagent: { tier: "subagent", icon: "scout", label: "Subagent" },
} as const;

export const TierBadge = ({ kind = "session" }: { kind?: keyof typeof TIERS | undefined }) => {
  const { tier, icon, label } = TIERS[kind];

  return (
    <span className="tier-badge" data-tier={tier}>
      <Icon name={icon} size={11} />
      <span>{label}</span>
    </span>
  );
};
