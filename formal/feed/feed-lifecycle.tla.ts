type Kind = "watch" | "task" | "check" | "reminder";

type CardStatus = "open" | "stale" | "unknown" | "applied" | "done";

type RuleId = 1 | 2;

type Revision = 1 | 2;

type Fingerprint = 1 | 2;

type Version = 1 | 2;

type CardIndex = 1 | 2;

interface Card {
  rule: RuleId;
  kind: Kind;
  status: CardStatus;
  version: Version;
  revision: Revision;
  fingerprint: Fingerprint;
  blockCount: 0 | 1;
  wake: boolean;
  pinned: boolean;
  intent: boolean;
}

const STALE: CardStatus = "stale";
const OPEN: CardStatus = "open";
const DONE: CardStatus = "done";
const APPLIED: CardStatus = "applied";
const UNKNOWN: CardStatus = "unknown";

let feedCards: Array<Card> = [];
let activeRule1 = true;
let activeRule2 = true;
let inboxBriefs = 0;
let humanQuestions = 0;
let automationPosts = 0;

export const askHumanQuestion = (active: boolean) => {
  if (!active || inboxBriefs >= 2 || humanQuestions >= 2) {
    return;
  }

  inboxBriefs = inboxBriefs + 1;
  humanQuestions = humanQuestions + 1;
};

const ruleActive = (rule: RuleId) => (rule === 1 ? activeRule1 : activeRule2);

export const postAutomation = (rule: RuleId, kind: Kind) => {
  if (feedCards.length >= 2 || automationPosts >= 2 || !ruleActive(rule)) {
    return;
  }

  const pinned = kind === "watch";

  const prior = feedCards.map((card) =>
    card.rule === rule && card.status === "open"
      ? { ...card, status: STALE, wake: false, intent: false }
      : card,
  );

  feedCards = [
    ...prior,
    {
      rule,
      kind,
      status: OPEN,
      version: 1,
      revision: 1,
      fingerprint: 1,
      blockCount: 1,
      wake: false,
      pinned,
      intent: false,
    },
  ];
  automationPosts = automationPosts + 1;
};

export const editRule = (rule: RuleId) => {
  if (!ruleActive(rule)) {
    return;
  }

  feedCards = feedCards.map((card) =>
    card.rule === rule && card.status === "open"
      ? { ...card, status: STALE, wake: false, intent: false }
      : card,
  );
};

export const deleteRule = (rule: RuleId) => {
  if (!ruleActive(rule)) {
    return;
  }

  if (rule === 1) {
    activeRule1 = false;
  } else {
    activeRule2 = false;
  }

  feedCards = feedCards.map((card) =>
    card.rule === rule && card.status === "open"
      ? { ...card, status: STALE, wake: false, intent: false }
      : card,
  );
};

export const snoozeCard = (index: CardIndex) => {
  const card = feedCards[index - 1];

  if (!card || card.status !== "open") {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1 ? { ...entry, version: 2, wake: true } : entry,
  );
};

export const alarmCard = (index: CardIndex) => {
  const card = feedCards[index - 1];

  if (!card || card.status !== "open" || !card.wake) {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1 ? { ...entry, wake: false } : entry,
  );
};

export const markDone = (index: CardIndex) => {
  const card = feedCards[index - 1];

  if (!card || card.status !== "open") {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1
      ? {
          ...entry,
          status: DONE,
          version: 2,
          wake: false,
          intent: false,
        }
      : entry,
  );
};

export const restoreCard = (index: CardIndex) => {
  const card = feedCards[index - 1];

  if (!card || card.status !== "done" || !ruleActive(card.rule)) {
    return;
  }

  if (
    feedCards.some(
      (entry, position) =>
        position !== index - 1 && entry.rule === card.rule && entry.status === "open",
    )
  ) {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1
      ? {
          ...entry,
          status: OPEN,
          version: 2,
          wake: false,
          intent: false,
        }
      : entry,
  );
};

export const retireCard = (index: CardIndex) => {
  const card = feedCards[index - 1];

  if (!card || card.status !== "open") {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1 ? { ...entry, status: STALE, wake: false, intent: false } : entry,
  );
};

export const reserveIntent = (
  index: CardIndex,
  version: Version,
  revision: Revision,
  fingerprint: Fingerprint,
) => {
  const card = feedCards[index - 1];

  if (
    !card ||
    card.status !== "open" ||
    card.kind !== "watch" ||
    !card.pinned ||
    card.version !== version ||
    card.revision !== revision ||
    card.fingerprint !== fingerprint ||
    card.intent
  ) {
    return;
  }

  if (
    feedCards.some(
      (entry, position) =>
        position !== index - 1 &&
        entry.rule === card.rule &&
        (entry.intent || entry.status === "unknown"),
    )
  ) {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1 ? { ...entry, intent: true } : entry,
  );
};

export const applyCard = (
  index: CardIndex,
  version: Version,
  revision: Revision,
  fingerprint: Fingerprint,
) => {
  const card = feedCards[index - 1];

  if (
    !card ||
    card.status !== "open" ||
    card.kind !== "watch" ||
    !card.pinned ||
    card.version !== version ||
    card.revision !== revision ||
    card.fingerprint !== fingerprint ||
    !card.intent
  ) {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1 ? { ...entry, status: APPLIED, wake: false, intent: false } : entry,
  );
};

export const markUnknown = (
  index: CardIndex,
  version: Version,
  revision: Revision,
  fingerprint: Fingerprint,
) => {
  const card = feedCards[index - 1];

  if (
    !card ||
    card.status !== "open" ||
    card.kind !== "watch" ||
    !card.pinned ||
    card.version !== version ||
    card.revision !== revision ||
    card.fingerprint !== fingerprint
  ) {
    return;
  }

  if (
    feedCards.some(
      (entry, position) =>
        position !== index - 1 &&
        entry.rule === card.rule &&
        (entry.intent || entry.status === "unknown"),
    )
  ) {
    return;
  }

  feedCards = feedCards.map((entry, position) =>
    position === index - 1 ? { ...entry, status: UNKNOWN, wake: false, intent: false } : entry,
  );
};

export const SingleSurfaceRouting = () =>
  automationPosts === feedCards.length &&
  inboxBriefs === humanQuestions &&
  inboxBriefs >= 0 &&
  feedCards.every(
    (card) =>
      card.kind === "watch" ||
      card.kind === "task" ||
      card.kind === "check" ||
      card.kind === "reminder",
  );

export const WatchOnlyActionAuthority = () =>
  feedCards.every((card) =>
    card.status === "unknown" || card.status === "applied" || card.intent
      ? card.kind === "watch" && card.pinned
      : true,
  );

export const ApprovalFenceAndOnceDelivery = () => {
  const unresolvedRule1 = feedCards.filter(
    (card) => card.rule === 1 && (card.intent || card.status === "unknown"),
  ).length;

  const unresolvedRule2 = feedCards.filter(
    (card) => card.rule === 2 && (card.intent || card.status === "unknown"),
  ).length;

  return (
    unresolvedRule1 <= 1 &&
    unresolvedRule2 <= 1 &&
    feedCards.every((card) => !card.intent || card.status === "open")
  );
};

export const TypedBlockIntegrity = () => feedCards.every((card) => card.blockCount >= 1);

export const SupersedeAndRetire = () => {
  const openRule1 = feedCards.filter((card) => card.rule === 1 && card.status === "open").length;
  const openRule2 = feedCards.filter((card) => card.rule === 2 && card.status === "open").length;

  return (
    openRule1 <= 1 &&
    openRule2 <= 1 &&
    feedCards.every((card) => {
      const active = card.rule === 1 ? activeRule1 : activeRule2;
      const currentRule = card.status !== "open" || active;
      const staleWake = card.status !== "stale" || !card.wake;
      const wakeOnlyOpen = !card.wake || card.status === "open";

      return currentRule && staleWake && wakeOnlyOpen;
    })
  );
};
