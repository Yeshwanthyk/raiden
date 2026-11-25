import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import type { PrStatus } from "../protocol/session.ts";
import { Lock, Phase, Ship } from "./state.ts";
import type { Pr, Refusal, ShipFailure, State, Words } from "./state.ts";
import { ownersOwn } from "./words.ts";

export const MAX_PR_TITLE = 200;

export const MAX_PR_BODY = 20_000;

const JUST_PUSHED_MS = 20_000;

export const wordsOf = Schema.decodeUnknownOption(
  Schema.Struct({
    title: Schema.String.check(
      Schema.isTrimmed(),
      Schema.isNonEmpty(),
      Schema.isMaxLength(MAX_PR_TITLE),
      Schema.isPattern(/^[^\r\n]+$/u),
    ),
    body: Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(MAX_PR_BODY)),
  }),
);

export const WORDS = {
  type: "object",
  properties: {
    title: { type: "string", minLength: 1, maxLength: MAX_PR_TITLE },
    body: { type: "string", minLength: 1, maxLength: MAX_PR_BODY },
  },
  required: ["title", "body"],
  additionalProperties: false,
} as const;

export const WORDS_RULE = `title must be one line of 1 to ${MAX_PR_TITLE} characters and body 1 to ${MAX_PR_BODY}.`;

export type Words = typeof Words.Type;

type Submitted = { readonly type: string; readonly requestId?: string | undefined };

type Queued = { readonly mode: string; readonly requestId?: string | undefined };

export type Turn = {
  readonly placed: ReadonlyArray<Submitted | undefined>;
  readonly queued: ReadonlyArray<Queued>;
  readonly unsent: boolean;
};

const saidByOwner = (key: string | undefined) => key !== undefined && ownersOwn(key);

export const gateOf = ({ placed, queued, unsent }: Turn) => {
  if (
    placed.length === 0 ||
    placed.some((each) => each?.type !== "input" || !saidByOwner(each.requestId))
  ) {
    return "not_owner" as const;
  }

  return unsent || queued.some((each) => each.mode === "steer" || saidByOwner(each.requestId))
    ? ("overtaken" as const)
    : ("owner" as const);
};

export type Gate = ReturnType<typeof gateOf>;

export type Act = "ship" | "merge";

const UNDONE = {
  ship: "you did not ship",
  merge: "you did not merge",
} as const satisfies Record<Act, string>;

const WHY = {
  not_owner:
    "raiden does this only in a turn that holds the owner's own messages and nothing else; this one holds a message from a Thread, a Captain, another tool or raiden, or was resumed with no new message",
  overtaken: "another message arrived before it could be done",
} as const satisfies Record<Exclude<Gate, "owner">, string>;

export const refusalOf = (gate: Exclude<Gate, "owner">, act: Act) =>
  `Refused: ${WHY[gate]}. Tell the owner plainly that ${UNDONE[act]} and why. They can do it from the pull request panel, or type it here themselves. Do not try another way.`;

const REASONS = {
  not_ready: "the repository is not ready",
  pulled: "this session is pulled to a machine",
  busy: "the session is busy",
  locked: "a ship, a command or a fork is running; try again when it ends",
  no_changes: "there is nothing new to ship",
  conflict: "the key is taken",
  not_failed: "nothing failed",
  not_pulled: "the session is not pulled",
  already_pulled: "the session is already pulled",
  stale: "this session moved on",
  deleted: "this session is deleted",
  no_pr: "this session has no pull request; a Thread's pull request is merged from that Thread",
} as const satisfies Record<typeof Refusal.Type, string>;

export const reasonOf = (reason: typeof Refusal.Type) => REASONS[reason];

const FAILED = {
  refused: "GitHub refused it; the owner can check the token in Settings",
  rate_limited: "GitHub's rate limit is reached",
  rejected: "GitHub rejected it",
  interrupted: "raiden restarted while it ran",
  too_many_files: "there are too many changed files",
  error: "it failed",
} as const satisfies Record<typeof ShipFailure.Type, string>;

export const failureOf = (reason: typeof ShipFailure.Type) => FAILED[reason];

export const outcomeOf = ({ phase }: State, key: string) => {
  if (!Phase.guards.ready(phase)) {
    return { ok: false, text: "the session is closed" } as const;
  }

  const { lock, ship } = phase;

  if (
    (Lock.guards.commit(lock) && lock.ship === key) ||
    ((Ship.guards.writing(ship) || Ship.guards.pushing(ship)) && ship.ship === key)
  ) {
    return undefined;
  }

  return Ship.guards.failed(ship) && ship.ship === key
    ? ({ ok: false, text: failureOf(ship.reason) } as const)
    : ({ ok: true, pr: phase.pr } as const);
};

const FAILING = new Set([
  "failure",
  "error",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
  "stale",
]);

const named = (checks: PrStatus["checks"]) =>
  checks.length === 0 ? "" : `: ${checks.map(({ name }) => name).join(", ")}`;

const checksBlock = ({ checks, checksRollup }: PrStatus) => {
  const failing = checks.filter(({ conclusion }) => FAILING.has(conclusion ?? ""));

  if (failing.length > 0 || checksRollup === "failure") {
    return `checks are failing${named(failing)}`;
  }

  const running = checks.filter(({ status }) => status !== "completed");

  return running.length > 0 || checksRollup === "pending"
    ? `checks are still running${named(running)}`
    : undefined;
};

const STANDING: ReadonlyMap<string, string> = new Map([
  ["blocked", "GitHub's branch protection blocks it (a required review or check is missing)"],
  ["behind", "the branch is behind its base and the repository wants it up to date"],
  ["dirty", "it has conflicts with the base branch"],
]);

export type Here = {
  readonly pr: typeof Pr.Type;
  readonly base: string;
  readonly unshipped: "clean" | "changed" | "unreadable";
};

const UNSHIPPED = {
  changed: "this session has changes that are not in it; ship them first",
  unreadable: "raiden could not read the session's files to see whether everything is shipped",
} as const;

export const mergeBlock = (status: PrStatus, { pr, base, unshipped }: Here) => {
  if (status.state === "closed") {
    return "it is closed";
  }

  if (status.state === "draft") {
    return "it is a draft; the owner marks it ready first";
  }

  if (status.headSha !== pr.head || pr.head !== base) {
    return "its head is not what this session last pushed";
  }

  if (unshipped !== "clean") {
    return UNSHIPPED[unshipped];
  }

  if (status.mergeable === "conflicting") {
    return STANDING.get("dirty");
  }

  if (status.reviewDecision === "changes_requested") {
    return "a reviewer requested changes";
  }

  return checksBlock(status) ?? STANDING.get(status.mergeStateStatus);
};

export const unsettled = (status: PrStatus, now: number) =>
  status.mergeable === "unknown" ||
  status.mergeStateStatus === "unknown" ||
  (status.checksRollup === "none" &&
    now - Date.parse(status.commits.at(-1)?.at ?? "1970-01-01") < JUST_PUSHED_MS);

export type Told = { readonly text: string; readonly isError?: boolean };

export type ShipHost = {
  readonly read: () => Promise<Told>;
  readonly ship: (call: string, words: Words, signal: AbortSignal | undefined) => Promise<Told>;
  readonly merge: (call: string, signal: AbortSignal | undefined) => Promise<Told>;
};

const shown = ({ text, isError = false }: Told) => ({
  output: [{ type: "text", text } as const],
  isError,
});

const NONE = { type: "object", properties: {}, additionalProperties: false } as const;

export const createReadPrTool = (host: ShipHost) => {
  const registration: ToolRegistration = {
    name: "read_pr",
    description:
      "Read this session's pull request: its state, checks, title and description. Safe at any time.",
    parameters: NONE,
    replay: "safe",
    execute: async () => shown(await host.read()),
  };

  return registration;
};

export const createShipTools = (host: ShipHost) =>
  [
    {
      name: "ship_pr",
      description:
        "Commit and push this session's changes and open its pull request with this title and Markdown description, or update the one that is open. Use it when the owner asks in chat to ship, open or update the pull request; raiden allows it only in a turn the owner's own message started. With no new changes it only rewrites the title and description of the open pull request. When one is already open, call read_pr first and keep the owner's edits.",
      parameters: WORDS,
      replay: "unsafe",
      executionMode: "sequential",
      execute: async (args, api, context) =>
        shown(
          await Option.match(wordsOf(args), {
            onNone: async () => ({ text: WORDS_RULE, isError: true }),
            onSome: async (words) => host.ship(api.callId, words, context.abortSignal),
          }),
        ),
    },
    {
      name: "merge_pr",
      description:
        "Merge this session's own pull request. Use it when the owner asks in chat to merge; raiden allows it only in a turn the owner's own message started, and refuses while there are unshipped changes, a moved head, conflicts, or running or failing checks.",
      parameters: NONE,
      replay: "unsafe",
      executionMode: "sequential",
      execute: async (_, api, context) => shown(await host.merge(api.callId, context.abortSignal)),
    },
  ] satisfies ReadonlyArray<ToolRegistration>;
