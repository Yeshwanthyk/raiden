import { Schema } from "effect";
import { FILE, MAX_FILES } from "../files/media.ts";
import { VisualRev } from "../protocol/visual.ts";

const Key = Schema.String;

export const Words = Schema.Struct({ title: Schema.String, body: Schema.String });

export const Lock = Schema.TaggedUnion({
  free: {},
  exec: {
    exec: Schema.String,
    command: Schema.String,
    settles: Schema.optionalKey(Schema.Number),
  },
  commit: { ship: Key, machine: Schema.String },
  fork: { fork: Schema.String },
});

export const ShipFailure = Schema.Literals([
  "refused",
  "rate_limited",
  "rejected",
  "interrupted",
  "too_many_files",
  "error",
]);

export const Ship = Schema.TaggedUnion({
  idle: {},
  pushing: { ship: Key, head: Schema.String, machine: Schema.String },
  failed: { ship: Key, reason: ShipFailure },
});

export const Pr = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  head: Schema.String,
  merged: Schema.optionalKey(Schema.Boolean),
});

export const Prompt = Schema.Struct({
  text: Schema.String,
  operationId: Key,
  files: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isPattern(FILE))).check(Schema.isMaxLength(MAX_FILES)),
  ),
});

export const Import = Schema.Struct({ key: Key, hash: Schema.String });

const Bound = { repo: Schema.String, branch: Schema.String };

const Target = { repo: Schema.NullOr(Schema.String), branch: Schema.NullOr(Schema.String) };

const Origin = {
  ...Target,
  defaultBranch: Schema.NullOr(Schema.String),
  base: Schema.NullOr(Schema.String),
};

const Waiting = { prompt: Schema.optional(Prompt) };

export const Phase = Schema.TaggedUnion({
  new: {},
  cloning: { ...Bound, ...Waiting, attempt: Schema.Number },
  clone_failed: {
    ...Bound,
    ...Waiting,
    attempt: Schema.Number,
    reason: Schema.String,
    retryable: Schema.Boolean,
  },
  ready: {
    ...Origin,
    ...Waiting,
    turns: Schema.Array(Key),
    lock: Lock,
    ship: Ship,
    prs: Schema.Array(Pr),
    recovering: Schema.Boolean,
  },
  pulled: {
    ...Bound,
    defaultBranch: Schema.String,
    base: Schema.String,
    prs: Schema.Array(Pr),
    pull: Key,
    machine: Schema.String,
    importing: Schema.optional(Import),
  },
  deleted: { purged: Schema.Boolean },
});

const said = (chars: number) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(chars));

export const QUESTION_CHARS = 2000;

export const LABEL_CHARS = 80;

export const MOST_OPTIONS = 4;

const Option = Schema.Struct({
  label: said(LABEL_CHARS).annotate({
    description: "The answer the owner sends by choosing it.",
  }),
  detail: Schema.optionalKey(said(LABEL_CHARS)),
});

export const Asked = Schema.Struct({
  question: said(QUESTION_CHARS),
  why: Schema.optionalKey(said(QUESTION_CHARS)),
  options: Schema.optionalKey(
    Schema.Array(Option).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(MOST_OPTIONS),
      Schema.makeFilter(
        (options: ReadonlyArray<typeof Option.Type>) =>
          new Set(options.map(({ label }) => label.trim())).size === options.length ||
          "Two options have the same label.",
      ),
    ),
  ),
  browser: Schema.optionalKey(Schema.Literal(true)),
});

export const Question = Schema.Struct({
  ...Asked.fields,
  visual: Schema.optionalKey(VisualRev),
  html: Schema.optionalKey(VisualRev),
});

export type Question = typeof Question.Type;

const Asking = { call: Key, asked: Question, screening: Schema.optionalKey(Schema.Literal(true)) };

export const State = Schema.Struct({
  keys: Schema.Array(Key),
  phase: Phase,
  asking: Schema.optionalKey(Schema.Struct(Asking)),
});

export type State = typeof State.Type;

export type Phase = typeof Phase.Type;

export const initial: State = { keys: [], phase: Phase.cases.new.make({}) };

export const ExecOutcome = Schema.Literals(["pulled", "lost"]);

export const Event = Schema.TaggedUnion({
  created: { ...Target, ...Waiting, key: Key },
  supervising: {},
  cloned: { head: Schema.String, defaultBranch: Schema.String },
  clone_failed: { reason: Schema.String, retryable: Schema.Boolean },
  clone_retried: { key: Key },
  drained: { operationId: Key },
  submitted: { operationId: Key },
  turn_ended: { operationId: Key },
  asked: Asking,
  answered: { call: Key },
  exec_started: { exec: Schema.String, command: Schema.String },
  exec_settling: { exec: Schema.String },
  exec_ended: { exec: Schema.String, outcome: ExecOutcome },
  ship_started: {
    key: Key,
    machine: Schema.optional(Schema.String),
    describe: Schema.optionalKey(Schema.Boolean),
  },
  ship_asked: { key: Key, was: Schema.String },
  ship_worded: { key: Key, ...Words.fields },
  ship_described: { key: Key },
  ship_committed: { key: Key, head: Schema.String },
  ship_opened: { key: Key, pr: Pr },
  ship_failed: { key: Key, reason: ShipFailure },
  pr_linked: { key: Key, pr: Pr },
  pr_unlinked: { key: Key, number: Schema.Number },
  pulled: { key: Key, head: Schema.String },
  reclaimed: { key: Key },
  push_started: { key: Key, pull: Key, hash: Schema.String },
  pushed: { key: Key, head: Schema.String },
  fork_started: { fork: Schema.String },
  fork_ended: { fork: Schema.String },
  forked: {
    ...Origin,
    key: Key,
    forkedFrom: Schema.String,
  },
  woke: { busy: Schema.Boolean },
  recovered: {},
  deleted: { key: Key },
  purged: {},
});

export type Event = typeof Event.Type;

export const SandboxAction = Schema.Literals(["stop", "restart"]);

export const Command = Schema.TaggedUnion({
  create: { ...Target, ...Waiting, key: Key },
  retry_clone: { key: Key },
  submit: { key: Key },
  rerun: { key: Key },
  ask: Asking,
  stop: {},
  set_model: { model: Schema.String },
  write: {},
  exec: { exec: Schema.String, command: Schema.String },
  serve: { command: Schema.String },
  preview: {},
  sandbox: { action: SandboxAction },
  link_pr: { key: Key, pr: Pr },
  unlink_pr: { key: Key, number: Schema.Number },
  pr: {},
  pull: { key: Key, machine: Schema.String },
  reclaim: { key: Key },
  push: { key: Key, pull: Key, hash: Schema.String },
  delete: { key: Key },
  fork: { fork: Schema.String },
});

export type Command = typeof Command.Type;

export const Observed = Schema.Struct({
  busy: Schema.Boolean,
  answered: Schema.Boolean,
  changes: Schema.Boolean,
  ahead: Schema.Boolean,
  failure: Schema.optional(Schema.String),
});

export type Observed = typeof Observed.Type;

export const Refusal = Schema.Literals([
  "no_project",
  "not_ready",
  "pulled",
  "busy",
  "locked",
  "no_changes",
  "conflict",
  "not_failed",
  "not_pulled",
  "already_pulled",
  "stale",
  "deleted",
  "no_pr",
]);

export const Decision = Schema.TaggedUnion({
  go: {},
  append: { events: Schema.Array(Event) },
  duplicate: {},
  wait: {},
  refuse: { reason: Refusal },
});

export type Decision = typeof Decision.Type;

export const Job = Schema.Literals([
  "clone",
  "drain",
  "exec_deadline",
  "commit",
  "push",
  "reconcile",
  "import",
  "purge",
]);

export const Ui = Schema.TaggedUnion({
  new: {},
  cloning: {},
  ready: { screening: Schema.optionalKey(Key) },
  running_turn: {},
  running_command: { command: Schema.String },
  settled: {},
  waiting: {
    question: Question.fields.question,
    why: Question.fields.why,
    options: Question.fields.options,
    visual: Question.fields.visual,
    html: Question.fields.html,
    browser: Question.fields.browser,
    call: Schema.optionalKey(Key),
  },
  shipping: {},
  pr_open: { number: Schema.Number, merged: Schema.optionalKey(Schema.Boolean) },
  pulled: { machine: Schema.String },
  resuming: {},
  error: {
    cause: Schema.Literals(["clone", "sign_in", "blocked", "run", "ship"]),
    detail: Schema.String,
  },
  deleted: {},
});

export type Ui = typeof Ui.Type;

export const isWorking = (ui: Ui) =>
  Ui.match(ui, {
    new: () => true,
    cloning: () => true,
    ready: () => false,
    running_turn: () => true,
    running_command: () => true,
    settled: () => false,
    waiting: () => false,
    shipping: () => true,
    pr_open: () => false,
    pulled: () => false,
    resuming: () => true,
    error: () => false,
    deleted: () => false,
  });

export const Published = Schema.Struct({ rev: Schema.Number, ui: Ui });

export type Published = typeof Published.Type;
