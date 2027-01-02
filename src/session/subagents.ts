import type { Usage } from "@earendil-works/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema, Struct } from "effect";
import { Call } from "../protocol/desk.ts";
import { FILE, MAX_FILES } from "../files/media.ts";
import type { Row, SessionKind } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { Effort, effortFor, modelNamed, MODELS, unmatched } from "../providers/contract.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { PATCH_BYTES, READ_BYTES, sizeOf } from "./read.ts";
import { isWorking, Ui } from "./state.ts";
import { requirements } from "./handoff.ts";
import type { Requirements } from "./handoff.ts";
import { within } from "../core/within.ts";
import { SEND } from "./words.ts";
import { fail, say, toolParameters } from "./result.ts";

export type SubagentSummary = {
  readonly id: string;
  readonly title: string;
  readonly state: Ui["_tag"];
  readonly failure: Extract<Ui, { _tag: "error" }> | null;
  readonly model: ModelChoice;
  readonly backend: string;
  readonly excerpt: string;
  readonly evidence?: {
    readonly state: string;
    readonly revision: string | null;
    readonly operation: string;
    readonly call: string | null;
  };
};

export type SpawnKind = Exclude<SessionKind, "captain">;

export type Spawned = { readonly probe?: Usage | undefined } & (
  | {
      readonly ok: true;
      readonly id: string;
      readonly title: string;
      readonly accepted: boolean;
      readonly backend?: string;
      readonly model?: ModelChoice;
    }
  | { readonly ok: false; readonly title: string; readonly reason: string }
);

const FileStat = Schema.Struct({
  path: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
});

export const ChildDiff = Schema.TaggedUnion({
  clean: { base: Schema.String },
  changed: {
    base: Schema.String,
    rev: Schema.String,
    working: Schema.Boolean,
    files: Schema.Array(FileStat),
    patch: Schema.String,
    omitted: Schema.Array(Schema.String),
  },
  unreadable: { reason: Schema.Literals(["too_many_files", "not_ready", "failed"]) },
});

export type ChildDiff = typeof ChildDiff.Type;

export type ChildRead =
  | {
      readonly ok: true;
      readonly state: string;
      readonly failure: string | undefined;
      readonly text: string;
      readonly before: number | undefined;
    }
  | { readonly ok: false; readonly detail: string };

export type ReadAt = {
  readonly report?: number | undefined;
  readonly before?: number | undefined;
  readonly call?: string | undefined;
};

const Delivery = Schema.Literals(["steer", "queue"]);

export type Delivery = typeof Delivery.Type;

type Enclosed = Requirements & {
  readonly words: number;
  readonly files: ReadonlyArray<string>;
};

export type SubagentHost = {
  readonly isCaptain: () => boolean;
  readonly unruled: () => boolean;
  readonly subagentDefault: () => Promise<ModelChoice | undefined>;
  readonly own: () => ModelChoice;
  readonly spawn: (
    callId: string,
    tasks: ReadonlyArray<
      Enclosed & {
        readonly title: string;
        readonly prompt: string;
        readonly kind: SpawnKind;
        readonly model: ModelChoice;
        readonly sparse?: ReadonlyArray<string> | undefined;
        readonly base?: string | undefined;
      }
    >,
  ) => Promise<ReadonlyArray<Spawned>>;
  readonly crew: () => Promise<ReadonlyArray<Row>>;
  readonly inspect: (childId: string) => Promise<SubagentSummary | null>;
  readonly diff: (childId: string, path?: string) => Promise<ChildDiff | null>;
  readonly read: (childId: string, at: ReadAt) => Promise<ChildRead | null>;
  readonly send: (
    childId: string,
    message: Enclosed & { readonly message: string; readonly delivery: Delivery },
    key: string,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly review: (
    request: typeof Review.Type,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly cancel: (childId: string) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly settle: (
    targets: string | ReadonlyArray<string>,
    settled: boolean,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
};

const MAX_BATCH = 8;

const MAX_WORDS = 20;

const NOUN = {
  captain: "captain",
  session: "thread",
  subagent: "subagent",
} as const satisfies Record<SessionKind, string>;

export const kindOf = (kind: SessionKind | null, parent: string | null) =>
  kind ?? (parent === null ? "session" : "subagent");

export const nounOf = (row: Row) => NOUN[row.kind ?? "subagent"];

export const notInCrew = (id: string) => `No session with id ${id} is below yours.`;

const stateOf = (row: Row) =>
  Ui.match(row.ui, {
    new: () => "starting",
    cloning: () => "cloning",
    ready: ({ screening }) =>
      screening === undefined ? "idle" : `waiting for parent review of ${screening}`,
    running_turn: () => "working",
    running_command: ({ command }) => `running ${firstLine(command)}`,
    settled: () => "idle",
    waiting: ({ question }) => `waiting for the owner: ${firstLine(question)}`,
    shipping: () => "handing off to a machine",
    pr_open: ({ number, merged }) => `pull request #${number}${merged === true ? " merged" : ""}`,
    pulled: ({ machine }) => `pulled to ${machine}`,
    resuming: () => "resuming",
    error: ({ cause, detail }) => `failed (${cause}): ${firstLine(detail)}`,
    deleted: () => "deleted",
  });

export const unfinished = ({ ui }: Pick<Row, "ui">) => {
  if (Ui.guards.ready(ui) && ui.screening !== undefined) {
    return "is waiting for its parent to answer or escalate a question";
  }

  if (Ui.guards.waiting(ui)) {
    return "is waiting for the owner's answer";
  }

  return isWorking(ui)
    ? "is still working, so wait for its report or stop it with subagent_cancel"
    : undefined;
};

const formatRow = (row: Row, indent: string) =>
  `${indent}- ${row.id} · ${row.title ?? firstLine(row.prompt)} · ${nounOf(row)} · ${stateOf(row)}${row.settled === true ? " · settled" : ""}`;

const OPEN_FIRST = (a: Row, b: Row) => Number(a.settled === true) - Number(b.settled === true);

const treeOf = (rows: ReadonlyArray<Row>) => {
  const ids = new Set(rows.map((row) => row.id));

  const ordered = rows.toSorted(OPEN_FIRST);

  return ordered.flatMap((row) =>
    ids.has(row.parent ?? "")
      ? []
      : [
          formatRow(row, ""),
          ...ordered.flatMap((each) => (each.parent === row.id ? [formatRow(each, "  ")] : [])),
        ],
  );
};

const SpawnAs = Schema.Literals(["thread", "subagent"]);

const KIND = {
  thread: "session",
  subagent: "subagent",
} as const satisfies Record<typeof SpawnAs.Type, SpawnKind>;

const WORDS = { session: 1, subagent: 0 } as const satisfies Record<SpawnKind, number>;

const Words = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_WORDS })),
);

const Files = Schema.optionalKey(
  Schema.Array(Schema.String.check(Schema.isPattern(FILE))).check(Schema.isMaxLength(MAX_FILES)),
).annotate({ description: "Ids of files in this session to send along." });

const MAX_SPARSE = 32;

const SparsePath = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(256),
  Schema.isPattern(/^(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\r\n]+$/u),
);

const Sparse = Schema.optionalKey(Schema.Array(SparsePath).check(Schema.isMaxLength(MAX_SPARSE)));

const Base = Schema.optionalKey(
  Schema.String.check(
    Schema.isMaxLength(200),
    Schema.isPattern(/^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9_./-]*$/u),
  ),
);

const cleanSparse = (paths: ReadonlyArray<string> | undefined) => {
  if (paths === undefined || paths.length === 0) {
    return undefined;
  }

  const seen = new Set<string>();

  for (const raw of paths) {
    const trimmed = raw.trim().replace(PREFIX, "").replace(/^\/+/u, "").replace(/\/+$/u, "");

    if (trimmed !== "") {
      seen.add(trimmed);
    }
  }

  return seen.size === 0 ? undefined : [...seen];
};

const MODEL_NAMES = MODELS.map((each) => `${each.provider}/${each.model}`);

const childFields = {
  ...requirements,
  kind: Schema.optionalKey(SpawnAs),
  model: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(160)).annotate({
      identifier: "ChildModel",
      enum: MODEL_NAMES,
    }),
  ),
  effort: Schema.optionalKey(Effort),
  words: Words,
  files: Files,
  sparse: Sparse,
  base: Base,
};

const ChildTitle = Schema.String.check(Schema.isMaxLength(80));

const ChildPrompt = Schema.String.check(Schema.isMaxLength(20_000));

const SpawnTask = Schema.Struct({
  title: ChildTitle,
  prompt: ChildPrompt.check(Schema.isNonEmpty()),
  ...childFields,
  words: Words.annotate({ description: "Overrides the call's words." }),
  sparse: Sparse.annotate({ description: "Overrides the call's sparse directories." }),
  base: Base.annotate({ description: "Overrides the call's base." }),
});

const SpawnArgs = Schema.Struct({
  title: Schema.optionalKey(ChildTitle),
  prompt: Schema.optionalKey(ChildPrompt),
  ...childFields,
  tasks: Schema.optionalKey(Schema.Array(SpawnTask).check(Schema.isMaxLength(MAX_BATCH))),
});

const StatusArgs = Schema.Struct({
  id: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});

const ChildId = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64));

const SendArgs = Schema.Struct({
  ...requirements,
  id: ChildId,
  message: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
  delivery: Schema.optionalKey(Delivery),
  words: Words,
  files: Files,
});

const Review = Schema.Union([
  Schema.Struct({
    id: ChildId,
    call: Call,
    action: Schema.Literal("escalate"),
    answer: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({
    id: ChildId,
    call: Call,
    action: Schema.Literal("answer"),
    answer: Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(20_000)),
  }),
]);

const reviewOf = Schema.decodeUnknownOption(Review);

const DiffArgs = Schema.Struct({
  id: ChildId,
  path: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1024))),
  list: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

const ReadArgs = Schema.Struct({
  report: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  id: ChildId,
  before: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  call: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
});

const CancelArgs = Schema.Struct({ id: ChildId });

const SettleId = ChildId.check(Schema.isPattern(/\S/u));

const SettleArgs = Schema.Struct({
  id: Schema.optionalKey(SettleId),
  ids: Schema.optionalKey(
    Schema.Array(SettleId).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_BATCH)),
  ),
  settled: Schema.optionalKey(Schema.Boolean),
});

const spawnOf = Schema.decodeUnknownOption(SpawnArgs);

const statusOf = Schema.decodeUnknownOption(StatusArgs);

const sendOf = Schema.decodeUnknownOption(SendArgs);

const diffOf = Schema.decodeUnknownOption(DiffArgs);

const readOf = Schema.decodeUnknownOption(ReadArgs);

const cancelOf = Schema.decodeUnknownOption(CancelArgs);

const settleOf = Schema.decodeUnknownOption(SettleArgs);

const modelOf = (own: ModelChoice, spec: string | undefined, effort: Effort | undefined) => {
  const found =
    spec === undefined || spec.trim() === ""
      ? ({ ok: true, choice: own } as const)
      : modelNamed(spec);

  if (!found.ok) {
    return {
      ok: false,
      reason: `${found.reason}. Pick one of: ${MODEL_NAMES.join(", ")}.`,
    } as const;
  }

  const { provider, model } = found.choice;

  const choice = {
    provider,
    model,
    effort: effort ?? effortFor(provider, model, own.effort),
  } satisfies ModelChoice;

  const reason = unmatched(choice);

  return reason === undefined ? ({ ok: true, choice } as const) : ({ ok: false, reason } as const);
};

const runsOn = ({ provider, model, effort }: ModelChoice) =>
  `${provider}/${model}${effort === undefined ? "" : `, effort ${effort}`}`;

const requested = ({ scope, success, check, inherit, memories }: Requirements) => ({
  ...(memories === undefined ? undefined : { memories }),
  ...(scope === undefined ? undefined : { scope }),
  ...(success === undefined ? undefined : { success }),
  ...(check === undefined ? undefined : { check }),
  ...(inherit === undefined ? undefined : { inherit }),
});

export const runSpawn = async (
  host: SubagentHost,
  args: Parameters<typeof spawnOf>[0],
  callId: string,
  projectFree = false,
) => {
  const decoded = spawnOf(args);

  if (Option.isNone(decoded)) {
    return fail("Invalid subagent_spawn arguments.");
  }

  const params = decoded.value;

  if (
    projectFree &&
    (params.sparse !== undefined || params.tasks?.some((task) => task.sparse !== undefined))
  ) {
    return fail("Sparse checkout requires a project.");
  }

  if (
    projectFree &&
    (params.base !== undefined || params.tasks?.some((task) => task.base !== undefined))
  ) {
    return fail("A base branch requires a project.");
  }

  if (
    projectFree &&
    (params.check !== undefined || params.tasks?.some((task) => task.check !== undefined))
  ) {
    return fail("Repository checks require a project.");
  }

  const list =
    params.tasks !== undefined && params.tasks.length > 0
      ? params.tasks
      : params.prompt !== undefined && params.prompt.trim() !== ""
        ? [
            {
              ...params,
              title: params.title?.trim() || firstLine(params.prompt).slice(0, 50),
              prompt: params.prompt,
              kind: params.kind,
              model: params.model,
              effort: params.effort,
              words: params.words,
              files: params.files,
              sparse: params.sparse,
              base: params.base,
            },
          ]
        : [];

  if (list.length === 0) {
    return fail("Provide either `prompt` or a non-empty `tasks` array.");
  }

  const own = host.own();

  const subagent = list.some((task) => (task.kind ?? params.kind) !== "thread")
    ? await host.subagentDefault()
    : undefined;

  const asked = list.map((task) => {
    const kind = KIND[task.kind ?? params.kind ?? "subagent"];

    return {
      ...requested(params),
      ...requested(task),
      title: task.title,
      prompt: task.prompt,
      kind,
      model: modelOf(
        kind === "subagent" ? (subagent ?? own) : own,
        task.model ?? params.model,
        task.effort ?? params.effort,
      ),
      words: task.words ?? params.words ?? WORDS[kind],
      files: task.files ?? params.files ?? [],
      sparse: cleanSparse(task.sparse ?? params.sparse),
      base: task.base ?? params.base,
    };
  });

  const misnamed = asked.flatMap(({ model }) => (model.ok ? [] : [model.reason]))[0];

  if (misnamed !== undefined) {
    return fail(misnamed);
  }

  const tasks = asked.flatMap((task) =>
    task.model.ok ? [{ ...task, model: task.model.choice }] : [],
  );

  if (!host.isCaptain() && tasks.some((task) => task.kind === "session")) {
    return fail("Only a Captain can spawn a Thread; use subagent instead.");
  }

  const outcomes = await host.spawn(callId, tasks);

  const probes = outcomes.flatMap((item) => (item.probe === undefined ? [] : [item.probe]));

  const usage = probes.reduce<Usage | undefined>(
    (sum, next) =>
      sum === undefined
        ? next
        : {
            input: sum.input + next.input,
            output: sum.output + next.output,
            cacheRead: sum.cacheRead + next.cacheRead,
            cacheWrite: sum.cacheWrite + next.cacheWrite,
            totalTokens: sum.totalTokens + next.totalTokens,
            cost: {
              input: sum.cost.input + next.cost.input,
              output: sum.cost.output + next.cost.output,
              cacheRead: sum.cost.cacheRead + next.cost.cacheRead,
              cacheWrite: sum.cost.cacheWrite + next.cost.cacheWrite,
              total: sum.cost.total + next.cost.total,
              totalFromProvider:
                sum.cost.totalFromProvider === true && next.cost.totalFromProvider === true,
            },
          },
    undefined,
  );

  const expense = usage === undefined ? {} : { usage };

  const spawned = outcomes.flatMap((each, index) => {
    const on = each.ok ? (each.model ?? tasks[index]?.model) : undefined;

    return each.ok ? [{ ...each, on: on === undefined ? "" : ` · ${runsOn(on)}` }] : [];
  });

  const refused = outcomes.flatMap((each) => (each.ok ? [] : [`- ${each.title}: ${each.reason}`]));

  const refusals = `${refused.length} not started:\n${refused.join("\n")}`;

  if (spawned.length === 0) {
    return { ...fail(refusals), ...expense };
  }

  const [first] = tasks;

  const noun =
    first !== undefined && tasks.every((task) => task.kind === first.kind)
      ? `${NOUN[first.kind]}${spawned.length === 1 ? "" : "s"}`
      : "children";

  const lines = spawned.map(
    (item) =>
      `- ${item.id} · ${item.title}${item.on} (${item.accepted ? "started" : "already started"})${item.backend === undefined ? "" : ` · ${item.backend}`}`,
  );

  const report = `Spawned ${spawned.length} ${noun}. Each will report back automatically when done:\n${lines.join("\n")}`;

  const unruled =
    host.isCaptain() && host.unruled()
      ? "\nNo standing rule is saved. If the owner set one for all of the work, save their exact words with standing_rule now so later briefs carry it."
      : "";

  return {
    ...say(`${report}${refused.length === 0 ? "" : `\n${refusals}`}${unruled}`),
    ...expense,
  };
};

export const runStatus = async (host: SubagentHost, args: Parameters<typeof statusOf>[0]) => {
  const decoded = statusOf(args);

  if (Option.isNone(decoded)) {
    return fail("Invalid subagent_status arguments.");
  }

  const id = decoded.value.id?.trim();

  if (id !== undefined && id !== "") {
    const info = await host.inspect(id);

    if (info === null) {
      return notYours(id);
    }

    const failure =
      info.failure !== null ? `\nFailure (${info.failure.cause}): ${info.failure.detail}` : "";

    return say(
      `${info.title} (${info.id})\nState: ${info.state}\nModel: ${runsOn(info.model)}\nCommand backend: ${info.backend}${failure}\n\n${info.excerpt || "No output yet."}`,
    );
  }

  const rows = await host.crew();

  if (rows.length === 0) {
    return say("No children spawned in this session yet.");
  }

  return say(treeOf(rows).join("\n"));
};

const notYours = (id: string) => fail(notInCrew(id));

const ROWS_BYTES = READ_BYTES - 1024;

const LIST_BYTES = ROWS_BYTES - PATCH_BYTES;

type Changed = Extract<ChildDiff, { readonly _tag: "changed" }>;

const counted = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

const listOf = (
  { files, omitted }: Changed,
  path: string | undefined,
  from: number,
  most: number,
) => {
  const hidden = new Set(omitted);

  const rows: Array<string> = [];

  let left = most;

  const ordered = [
    ...files.filter((file) => hidden.has(file.path)),
    ...files.filter((file) => !hidden.has(file.path)),
  ].slice(from);

  for (const file of ordered) {
    const row = `${file.path} +${file.additions} -${file.deletions}${hidden.has(file.path) && path === undefined ? " (not shown; give its path)" : ""}`;

    left -= sizeOf(row) + 1;

    if (left < 0) {
      break;
    }

    rows.push(row);
  }

  const more = ordered.length - rows.length;

  return [
    counted(files.length),
    ...rows,
    ...(more === 0
      ? []
      : [`… ${more} more file${more === 1 ? "" : "s"}: list ${from + rows.length}`]),
  ];
};

const changedText = (changed: Changed, path: string | undefined, list: number | undefined) => {
  const known = path === undefined || changed.files.some((file) => file.path === path);

  return [
    `rev ${changed.rev} against ${changed.base}.${changed.working ? " The child is still working; this can change." : ""}`,
    ...(known ? [] : [`${path} is not changed.`]),
    ...listOf(changed, path, list ?? 0, list === undefined ? LIST_BYTES : ROWS_BYTES),
    ...(changed.patch === "" || list !== undefined ? [] : ["", changed.patch]),
  ].join("\n");
};

const UNREADABLE = {
  too_many_files: "too many files changed",
  not_ready: "its repository is not ready",
  failed: "git could not compare its tree",
} as const;

const PREFIX = /^(?:\.\/|\/workspace\/)/u;

export const runDiff = async (host: SubagentHost, args: Parameters<typeof diffOf>[0]) => {
  const decoded = diffOf(args);

  if (Option.isNone(decoded)) {
    return fail("Provide `id`, and `path` for one file or `list` for more of the file list.");
  }

  const { list } = decoded.value;

  const id = decoded.value.id.trim();

  const path = decoded.value.path?.trim().replace(PREFIX, "");

  const found = await host.diff(id, path);

  if (found === null) {
    return notYours(id);
  }

  return ChildDiff.match(found, {
    clean: ({ base }) => say(`No changes against ${base}.`),
    changed: (changed) => say(changedText(changed, path, list)),
    unreadable: ({ reason }) =>
      fail(`The child's changes could not be read: ${UNREADABLE[reason]}.`),
  });
};

export const runRead = async (host: SubagentHost, args: Parameters<typeof readOf>[0]) => {
  const decoded = readOf(args);

  if (Option.isNone(decoded)) {
    return fail("Provide `id`, and `before` or `call`.");
  }

  const { before, call, report } = decoded.value;

  if (report !== undefined && (before !== undefined || call !== undefined)) {
    return fail("Read a report separately from transcript pages and tool calls.");
  }

  const id = decoded.value.id.trim();

  const read = await host.read(id, {
    before,
    call,
    ...(report === undefined ? undefined : { report }),
  });

  if (read === null) {
    return notYours(id);
  }

  if (!read.ok) {
    return fail(read.detail);
  }

  return say(
    [
      `State: ${read.state}.${read.failure === undefined ? "" : ` ${read.failure}`}`,
      read.text === "" ? "No entries." : read.text,
      ...(read.before === undefined ? [] : [`Older entries: before ${read.before}.`]),
    ].join("\n\n"),
  );
};

export const runSend = async (
  host: SubagentHost,
  args: Parameters<typeof sendOf>[0],
  callId: string,
  projectFree = false,
) => {
  const decoded = sendOf(args);

  if (Option.isNone(decoded)) {
    return fail("Provide `id` and `message`.");
  }

  if (projectFree && decoded.value.check !== undefined) {
    return fail("Repository checks require a project.");
  }

  const { id, message, delivery = "steer", words = 0, files = [] } = decoded.value;

  const result = await host.send(
    id.trim(),
    { message, delivery, words, files, ...requested(decoded.value) },
    `${SEND}${callId}`,
  );

  return say(result.detail, !result.ok);
};

export const runCancel = async (host: SubagentHost, args: Parameters<typeof cancelOf>[0]) => {
  const decoded = cancelOf(args);

  if (Option.isNone(decoded)) {
    return fail("Provide `id`.");
  }

  const result = await host.cancel(decoded.value.id.trim());

  return say(result.detail, !result.ok);
};

export const runSettle = async (host: SubagentHost, args: Parameters<typeof settleOf>[0]) => {
  const decoded = settleOf(args);

  if (
    Option.isNone(decoded) ||
    (decoded.value.id === undefined) === (decoded.value.ids === undefined)
  ) {
    return fail(`Provide one id or 1–${MAX_BATCH} ids. Set settled to false to reopen.`);
  }

  const { id, ids, settled = true } = decoded.value;

  const result = await host.settle(
    id === undefined ? (ids ?? []).map((target) => target.trim()) : id.trim(),
    settled,
  );

  return say(result.detail, !result.ok);
};

const WORDS_SPAWN =
  "How many of the owner's latest messages to attach word for word, with their files; also the default for tasks that set none. By default 1 for a thread, 0 for a subagent.";

const SPARSE_PROPERTY =
  "Directories to check out sparsely (cone mode; root files are always included). Pass ['.'] for root files only, or e.g. ['src/session', 'docs'] for a scoped scout/worker. Omit for a full checkout.";

const BASE_PROPERTY =
  "Pushed branch or full commit the child's branch starts from, for work stacked on another child's. Omit to start from the default branch.";

const CREW_ID = "Id of a Thread or Subagent below you, as subagent_status lists it.";

const Conditions = {
  memories:
    "Captain only: up to four OptMem source IDs to share as data. No other shared memory is inherited.",
  scope: "Work and files this child owns. Guidance only.",
  success: "Observable criteria for accepting the result.",
  check: "Exact command to run alone at the repo root. The host records the checked revision.",
  inherit:
    "Forward up to this many of the latest original owner messages granted in your active assignment. Default zero.",
};

const SpawnLabels = {
  ...Conditions,
  title: "Short 2-6 word label for a single child.",
  prompt: "Self-contained instructions for a single child.",
  words: WORDS_SPAWN,
  sparse: SPARSE_PROPERTY,
  base: BASE_PROPERTY,
  kind: "What to spawn; also the default for tasks that set none.",
  model:
    "Model for the children; also the default for tasks that set none. Without an override, Subagents use their saved default if signed in, otherwise your model. Threads inherit your model. The models section of your instructions says which ones are signed in.",
  effort:
    "How hard the children think; also the default for tasks that set none. Without an override, use the applicable default’s effort or the nearest the selected model takes.",
  tasks: `Up to ${MAX_BATCH} independent tasks to spawn in parallel in separate workspaces.`,
};

const SpawnParameters = toolParameters(SpawnArgs, SpawnLabels);

const WorkspaceSpawnParameters = toolParameters(
  Schema.Struct({
    ...SpawnArgs.mapFields(Struct.omit(["sparse", "check", "base"])).fields,
    tasks: Schema.optionalKey(
      Schema.Array(SpawnTask.mapFields(Struct.omit(["sparse", "check", "base"]))).check(
        Schema.isMaxLength(MAX_BATCH),
      ),
    ),
  }),
  Struct.omit(SpawnLabels, ["sparse", "check", "base"]),
);

const StatusParameters = toolParameters(StatusArgs, {
  id: "Optional child id for a detailed excerpt; omit to list all.",
});

const DiffParameters = toolParameters(DiffArgs, {
  id: CREW_ID,
  path: "One changed file, as the list names it.",
  list: "Position in the file list to go on from.",
});

const ReadParameters = toolParameters(ReadArgs, {
  id: CREW_ID,
  report: "Full report number from an abridged handoff.",
  before: "Entry to read older than.",
  call: "One tool call's id.",
});

const SendLabels = {
  ...Conditions,
  id: CREW_ID,
  message: "Follow-up or steering instruction.",
  delivery: "steer (default) joins the running turn; queue waits for it to end.",
  words: "How many of the owner's latest messages to attach word for word; 0 by default.",
};

const SendParameters = toolParameters(SendArgs, SendLabels);

const WorkspaceSendParameters = toolParameters(
  SendArgs.mapFields(Struct.omit(["check"])),
  Struct.omit(SendLabels, ["check"]),
);

const CancelParameters = toolParameters(CancelArgs, {
  id: CREW_ID,
});

const SettleParameters = toolParameters(SettleArgs, {
  id: CREW_ID,
  ids: "Use instead of id for several finished sessions. Each result names its target.",
  settled: "true (default) settles; false unsettles it and everything above it.",
});

const Query = Schema.Struct({
  ids: Schema.Array(ChildId).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_BATCH)),
  evidence: Schema.optionalKey(Schema.Boolean),
});

const queryOf = Schema.decodeUnknownOption(Query);

const Snapshot = Schema.Struct({
  version: Schema.Literal(1),
  rows: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.String,
      updated: Schema.NullOr(Schema.Number),
      settled: Schema.Boolean,
      revision: Schema.NullOr(Schema.String),
      operation: Schema.NullOr(Schema.String),
      check: Schema.NullOr(Schema.String),
      call: Schema.NullOr(Schema.String),
    }),
  ),
});

export const snapshotOf = async (host: SubagentHost, query: typeof Query.Type) => {
  const crew = new Map((await host.crew()).map((row) => [row.id, row]));

  const rows = await Promise.all(
    [...new Set(query.ids)].map(async (id) => {
      const row = crew.get(id);

      const inspect = row !== undefined && query.evidence === true;
      const summary = inspect ? await within(host.inspect(id), 1500).catch(() => null) : null;
      const evidence = summary?.evidence;

      return {
        id,
        status: row === undefined ? "unavailable" : stateOf(row).slice(0, 300),
        updated: row?.updated ?? null,
        settled: row?.settled === true,
        revision: evidence?.revision ?? null,
        operation: evidence?.operation ?? null,
        check: inspect ? (evidence?.state ?? "unverified") : null,

        call: evidence?.call ?? null,
      };
    }),
  );

  return { version: 1, rows } satisfies typeof Snapshot.Type;
};

const snapshotTool: (host: SubagentHost) => ToolRegistration = (host) => ({
  name: "subagent_snapshot",
  description:
    "One published crew snapshot for 1 to 8 descendant ids. Set evidence to include bounded saved-check observations. Missing or busy children cannot confirm a pass.",
  callers: ["tools"],

  parameters: toolParameters(Query, {}),
  structuredOutputSchema: Schema.toJsonSchemaDocument(Snapshot).schema,

  replay: "safe",
  execute: async (args) => {
    const query = queryOf(args);

    if (Option.isNone(query)) {
      return fail("Choose one to eight children.");
    }

    const structuredOutput = await within(snapshotOf(host, query.value), 2500);

    return { structuredOutput, output: [] };
  },
});

export const createSubagentTools = (host: SubagentHost, projectFree = false) => {
  const spawnTool: ToolRegistration = {
    name: "subagent_spawn",
    description:
      "Spawn one or more child sessions in separate workspaces: kind subagent (default) for a question or focused task, or kind thread, which only a Captain can spawn, for work with its own branch, PR or long wait; a thread can spawn its own subagents. A child knows only its prompt and the owner's messages you attach with words. They run asynchronously and automatically wake you with their report when they finish — do not poll in a loop.",
    parameters: projectFree ? WorkspaceSpawnParameters : SpawnParameters,
    replay: "safe",
    execute: async (args, api) => runSpawn(host, args, api.callId, projectFree),
  };

  const statusTool: ToolRegistration = {
    name: "subagent_status",
    description: projectFree
      ? "List your crew and its progress. With id, read a child’s model, effort and latest output. Use subagent_read for details."
      : "Your whole crew as a tree: every Thread and Subagent below you, what each is doing and which are settled. With id, its model, effort, command backend, failure details and latest output. For details use subagent_diff or subagent_read.",
    parameters: StatusParameters,
    replay: "safe",
    execute: async (args) => runStatus(host, args),
  };

  const diffTool: ToolRegistration = {
    name: "subagent_diff",
    description:
      "Read the changes of a Thread or Subagent below you: the file list with counts, then patches until the output fills. Files without a patch come first. Give path for one file, or list for more of the file list alone. Returns a rev that names this exact diff.",
    parameters: DiffParameters,
    replay: "safe",
    execute: async (args) => runDiff(host, args),
  };

  const readTool: ToolRegistration = {
    name: "subagent_read",
    description:
      "Read the transcript of a Thread or Subagent below you, newest first. before continues from an earlier page. call returns one tool call's output, up to its last 50 KiB.",
    parameters: ReadParameters,
    replay: "safe",
    execute: async (args) => runRead(host, args),
  };

  const sendTool: ToolRegistration = {
    name: "subagent_send",
    description:
      "Message a Thread or Subagent below you. It joins its running turn at the next step, or starts one. queue waits for the turn to end. Also restarts a finished one and unsettles a settled one. Its report goes to the session that started it.",
    parameters: projectFree ? WorkspaceSendParameters : SendParameters,
    replay: "safe",
    execute: async (args, api) => runSend(host, args, api.callId, projectFree),
  };

  const reviewTool: ToolRegistration = {
    name: "subagent_decide",
    description:
      "Review a direct child's request for the owner. Answer from the owner's instructions or repository when possible. Otherwise escalate the original question to Desk. Only the owner can answer after escalation. A normal message never closes it.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: CREW_ID },
        call: { type: "string", description: "Review call from the blocked report." },
        action: { type: "string", enum: ["answer", "escalate"] },
        answer: { type: "string", description: "Required for answer. Omit for escalate." },
      },
      required: ["id", "call", "action"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => {
      const request = reviewOf(args);

      if (Option.isNone(request)) {
        return fail(
          "Give the child's id, call and action. Include an answer only for action answer.",
        );
      }

      const result = await host.review(request.value);

      return say(result.detail, !result.ok);
    },
  };

  const cancelTool: ToolRegistration = {
    name: "subagent_cancel",
    description:
      "Stop the running turn and sandbox of a Thread or Subagent below you. One you started sends you no report of it; one a Thread started tells that Thread it was stopped.",
    parameters: CancelParameters,
    replay: "safe",
    execute: async (args) => runCancel(host, args),
  };

  const settleTool: ToolRegistration = {
    name: "subagent_settle",
    description:
      "Settle finished Threads or Subagents below you once shipped or their answers are used. Send id or batch ids in one call. Each tree is checked independently. Work or pending questions block that tree only. Settling hides the tree and sleeps its sandboxes, keeping chats, branches and changes. Set settled false to reopen.",
    parameters: SettleParameters,
    replay: "safe",
    execute: async (args) => runSettle(host, args),
  };

  return [
    spawnTool,
    statusTool,
    snapshotTool(host),
    ...(projectFree ? [] : [diffTool]),
    readTool,
    sendTool,
    reviewTool,
    cancelTool,
    settleTool,
  ] satisfies ReadonlyArray<ToolRegistration>;
};
