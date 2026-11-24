import { Icon } from "./icon.tsx";

const PORTRAITS = [
  "cyan",
  "amber",
  "emerald",
  "valkyrie",
  "blaze",
  "kitsune",
  "owl",
  "wolf",
  "panther",
  "ronin",
  "tiger",
  "falcon",
  "capy",
  "witch",
  "panda",
  "mecha",
] as const;

const hash = (text: string) => {
  let value = 2_166_136_261;

  for (const character of text) {
    value = Math.imul(value ^ (character.codePointAt(0) ?? 0), 16_777_619) >>> 0;
  }

  return value;
};

export const avatarOf = (id: string) => {
  const portrait = PORTRAITS[hash(id) % PORTRAITS.length] ?? PORTRAITS[0];

  return {
    portrait,
    src: `/avatars/captain-${portrait}.png`,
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
  const { portrait, src } = avatarOf(id);

  return (
    <img
      className="captain-avatar"
      data-portrait={portrait}
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      style={travels ? { viewTransitionName: `captain-${id}` } : undefined}
    />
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
