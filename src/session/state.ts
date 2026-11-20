import { Schema } from "effect";

const Key = Schema.String;

export const Lock = Schema.TaggedUnion({
  free: {},
  exec: { exec: Schema.String },
  commit: { ship: Key },
});

export const ShipFailure = Schema.Literals([
  "refused",
  "rate_limited",
  "rejected",
  "interrupted",
  "error",
]);

export const Ship = Schema.TaggedUnion({
  idle: {},
  pushing: { ship: Key, head: Schema.String },
  failed: { ship: Key, reason: ShipFailure },
});

export const Pr = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  head: Schema.String,
});

const Bound = { repo: Schema.String, branch: Schema.String };

export const Phase = Schema.TaggedUnion({
  new: {},
  cloning: { ...Bound, attempt: Schema.Number },
  clone_failed: {
    ...Bound,
    attempt: Schema.Number,
    reason: Schema.String,
    retryable: Schema.Boolean,
  },
  ready: {
    ...Bound,
    head: Schema.String,
    lock: Lock,
    ship: Ship,
    pr: Schema.optional(Pr),
    recovering: Schema.Boolean,
  },
  pulled: { ...Bound, head: Schema.String, pr: Schema.optional(Pr), pull: Key },
});

export const State = Schema.Struct({
  keys: Schema.Array(Key),
  phase: Phase,
});

export type State = typeof State.Type;

export type Phase = typeof Phase.Type;

export const initial: State = { keys: [], phase: Phase.cases.new.make({}) };

export const ExecOutcome = Schema.Literals(["pulled", "lost"]);

export const Event = Schema.TaggedUnion({
  created: { ...Bound, key: Key },
  cloned: { head: Schema.String },
  clone_failed: { reason: Schema.String, retryable: Schema.Boolean },
  clone_retried: { key: Key },
  exec_started: { exec: Schema.String },
  exec_ended: { exec: Schema.String, outcome: ExecOutcome },
  ship_started: { key: Key },
  ship_committed: { key: Key, head: Schema.String },
  ship_opened: { key: Key, pr: Pr },
  ship_failed: { key: Key, reason: ShipFailure },
  pulled: { key: Key },
  reclaimed: { key: Key },
  pushed: { key: Key, pull: Key, head: Schema.String },
  woke: { busy: Schema.Boolean },
  recovered: {},
});

export type Event = typeof Event.Type;

export const Command = Schema.TaggedUnion({
  create: { ...Bound, key: Key },
  retry_clone: { key: Key },
  submit: { key: Key },
  write: {},
  exec: { exec: Schema.String },
  ship: { key: Key },
  pull: { key: Key },
  reclaim: { key: Key },
  push: { key: Key, pull: Key, head: Schema.String },
});

export type Command = typeof Command.Type;

export const Observed = Schema.Struct({
  busy: Schema.Boolean,
  answered: Schema.Boolean,
  dirty: Schema.Boolean,
  failure: Schema.optional(Schema.String),
});

export type Observed = typeof Observed.Type;

export const Refusal = Schema.Literals([
  "not_ready",
  "pulled",
  "busy",
  "locked",
  "conflict",
  "not_failed",
  "not_pulled",
  "already_pulled",
  "stale",
]);

export const Decision = Schema.TaggedUnion({
  go: {},
  append: { events: Schema.Array(Event) },
  duplicate: {},
  wait: {},
  refuse: { reason: Refusal },
});

export type Decision = typeof Decision.Type;

export const Ui = Schema.TaggedUnion({
  new: {},
  cloning: {},
  ready: {},
  running_turn: {},
  running_command: {},
  settled: {},
  shipping: {},
  pr_open: {},
  pulled: {},
  resuming: {},
  error: { cause: Schema.Literals(["clone", "run", "ship"]), detail: Schema.String },
});

export type Ui = typeof Ui.Type;
