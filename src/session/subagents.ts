import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { FILE, MAX_FILES } from "../files/media.ts";
import type { Row, SessionKind } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { Effort, effortFor, modelNamed, MODELS, unmatched } from "../providers/contract.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { PATCH_BYTES, READ_BYTES, sizeOf } from "./read.ts";
import { Ui } from "./state.ts";
import { SEND } from "./words.ts";

export type SubagentSummary = {
  readonly id: string;
  readonly title: string;
  readonly state: Ui["_tag"];
  readonly failure: Extract<Ui, { _tag: "error" }> | null;
  readonly model: ModelChoice;
  readonly backend: string;
  readonly excerpt: string;
};

export type SpawnKind = Exclude<SessionKind, "captain">;

export type Spawned =
  | {
      readonly ok: true;
      readonly id: string;
      readonly title: string;
      readonly accepted: boolean;
    }
  | { readonly ok: false; readonly title: string; readonly reason: string };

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

export type ReadAt = { readonly before?: number | undefined; readonly call?: string | undefined };

const Delivery = Schema.Literals(["steer", "queue"]);

export type Delivery = typeof Delivery.Type;

type Enclosed = {
  readonly words: number;
  readonly files: ReadonlyArray<string>;
};

export type SubagentHost = {
  readonly isCaptain: () => boolean;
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
  readonly cancel: (childId: string) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly settle: (
    childId: string,
    settled: boolean,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
};

const MAX_BATCH = 8;

const MAX_WORDS = 20;

const text = (value: string) => ({
  output: [{ type: "text" as const, text: value }],
  isError: false,
});

const failed = (value: string) => ({
  output: [{ type: "text" as const, text: value }],
  isError: true,
});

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
    ready: () => "idle",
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

export const unfinished = ({ ui }: Row) => {
  if (Ui.guards.waiting(ui)) {
    return "is waiting for the owner's answer";
  }

  return Ui.isAnyOf(["new", "cloning", "running_turn", "running_command", "shipping", "resuming"])(
    ui,
  )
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

const ModelName = Schema.String.check(Schema.isMaxLength(160));

const WORDS = { session: 1, subagent: 0 } as const satisfies Record<SpawnKind, number>;

const Words = Schema.optional(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_WORDS })),
);

const Files = Schema.optional(
  Schema.Array(Schema.String.check(Schema.isPattern(FILE))).check(Schema.isMaxLength(MAX_FILES)),
);

const MAX_SPARSE = 32;

const SparsePath = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(256),
  Schema.isPattern(/^(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\r\n]+$/u),
);

const Sparse = Schema.optional(Schema.Array(SparsePath).check(Schema.isMaxLength(MAX_SPARSE)));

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

const SpawnTask = Schema.Struct({
  title: Schema.String.check(Schema.isMaxLength(80)),
  prompt: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
  kind: Schema.optional(SpawnAs),
  model: Schema.optional(ModelName),
  effort: Schema.optional(Effort),
  words: Words,
  files: Files,
  sparse: Sparse,
});

const SpawnArgs = Schema.Struct({
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  prompt: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
  kind: Schema.optional(SpawnAs),
  model: Schema.optional(ModelName),
  effort: Schema.optional(Effort),
  words: Words,
  files: Files,
  sparse: Sparse,
  tasks: Schema.optional(Schema.Array(SpawnTask).check(Schema.isMaxLength(MAX_BATCH))),
});

const StatusArgs = Schema.Struct({
  id: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});

const SendArgs = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  message: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
  delivery: Schema.optional(Delivery),
  words: Words,
  files: Files,
});

const ChildId = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64));

const DiffArgs = Schema.Struct({
  id: ChildId,
  path: Schema.optional(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1024))),
  list: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

const ReadArgs = Schema.Struct({
  id: ChildId,
  before: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  call: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
});

const CancelArgs = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
});

const SettleArgs = Schema.Struct({ id: ChildId, settled: Schema.optional(Schema.Boolean) });

const spawnOf = Schema.decodeUnknownOption(SpawnArgs);

const statusOf = Schema.decodeUnknownOption(StatusArgs);

const sendOf = Schema.decodeUnknownOption(SendArgs);

const diffOf = Schema.decodeUnknownOption(DiffArgs);

const readOf = Schema.decodeUnknownOption(ReadArgs);

const cancelOf = Schema.decodeUnknownOption(CancelArgs);

const settleOf = Schema.decodeUnknownOption(SettleArgs);

const MODEL_NAMES = MODELS.map((each) => `${each.provider}/${each.model}`);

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

export const runSpawn = async (
  host: SubagentHost,
  args: Parameters<typeof spawnOf>[0],
  callId: string,
) => {
  const decoded = spawnOf(args);

  if (Option.isNone(decoded)) {
    return failed("Invalid subagent_spawn arguments.");
  }

  const params = decoded.value;

  const list =
    params.tasks !== undefined && params.tasks.length > 0
      ? params.tasks.slice(0, MAX_BATCH)
      : params.prompt !== undefined && params.prompt.trim() !== ""
        ? [
            {
              title: params.title?.trim() || firstLine(params.prompt).slice(0, 50),
              prompt: params.prompt,
              kind: params.kind,
              model: params.model,
              effort: params.effort,
              words: params.words,
              files: params.files,
              sparse: params.sparse,
            },
          ]
        : [];

  if (list.length === 0) {
    return failed("Provide either `prompt` or a non-empty `tasks` array.");
  }

  const own = host.own();

  const subagent = list.some((task) => (task.kind ?? params.kind) !== "thread")
    ? await host.subagentDefault()
    : undefined;

  const asked = list.map((task) => {
    const kind = KIND[task.kind ?? params.kind ?? "subagent"];

    return {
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
    };
  });

  const misnamed = asked.flatMap(({ model }) => (model.ok ? [] : [model.reason]))[0];

  if (misnamed !== undefined) {
    return failed(misnamed);
  }

  const tasks = asked.flatMap((task) =>
    task.model.ok ? [{ ...task, model: task.model.choice }] : [],
  );

  if (!host.isCaptain() && tasks.some((task) => task.kind === "session")) {
    return failed("Only a Captain can spawn a Thread; use subagent instead.");
  }

  const outcomes = await host.spawn(callId, tasks);

  const spawned = outcomes.flatMap((each, index) => {
    const on = tasks[index]?.model;

    return each.ok ? [{ ...each, on: on === undefined ? "" : ` · ${runsOn(on)}` }] : [];
  });

  const refused = outcomes.flatMap((each) => (each.ok ? [] : [`- ${each.title}: ${each.reason}`]));

  const refusals = `${refused.length} not started:\n${refused.join("\n")}`;

  if (spawned.length === 0) {
    return failed(refusals);
  }

  const [first] = tasks;

  const noun =
    first !== undefined && tasks.every((task) => task.kind === first.kind)
      ? `${NOUN[first.kind]}${spawned.length === 1 ? "" : "s"}`
      : "children";

  const lines = spawned.map(
    (item) =>
      `- ${item.id} · ${item.title}${item.on} (${item.accepted ? "started" : "already started"})`,
  );

  const report = `Spawned ${spawned.length} ${noun}. Each will report back automatically when done:\n${lines.join("\n")}`;

  return text(refused.length === 0 ? report : `${report}\n${refusals}`);
};

export const runStatus = async (host: SubagentHost, args: Parameters<typeof statusOf>[0]) => {
  const decoded = statusOf(args);

  if (Option.isNone(decoded)) {
    return failed("Invalid subagent_status arguments.");
  }

  const id = decoded.value.id?.trim();

  if (id !== undefined && id !== "") {
    const info = await host.inspect(id);

    if (info === null) {
      return notYours(id);
    }

    const failure =
      info.failure !== null ? `\nFailure (${info.failure.cause}): ${info.failure.detail}` : "";

    return text(
      `${info.title} (${info.id})\nState: ${info.state}\nModel: ${runsOn(info.model)}\nCommand backend: ${info.backend}${failure}\n\n${info.excerpt || "No output yet."}`,
    );
  }

  const rows = await host.crew();

  if (rows.length === 0) {
    return text("No children spawned in this session yet.");
  }

  return text(treeOf(rows).join("\n"));
};

const notYours = (id: string) => failed(notInCrew(id));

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
    return failed("Provide `id`, and `path` for one file or `list` for more of the file list.");
  }

  const { list } = decoded.value;

  const id = decoded.value.id.trim();

  const path = decoded.value.path?.trim().replace(PREFIX, "");

  const found = await host.diff(id, path);

  if (found === null) {
    return notYours(id);
  }

  return ChildDiff.match(found, {
    clean: ({ base }) => text(`No changes against ${base}.`),
    changed: (changed) => text(changedText(changed, path, list)),
    unreadable: ({ reason }) =>
      failed(`The child's changes could not be read: ${UNREADABLE[reason]}.`),
  });
};

export const runRead = async (host: SubagentHost, args: Parameters<typeof readOf>[0]) => {
  const decoded = readOf(args);

  if (Option.isNone(decoded)) {
    return failed("Provide `id`, and `before` or `call`.");
  }

  const { before, call } = decoded.value;

  const id = decoded.value.id.trim();

  const read = await host.read(id, { before, call });

  if (read === null) {
    return notYours(id);
  }

  if (!read.ok) {
    return failed(read.detail);
  }

  return text(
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
) => {
  const decoded = sendOf(args);

  if (Option.isNone(decoded)) {
    return failed("Provide `id` and `message`.");
  }

  const { id, message, delivery = "steer", words = 0, files = [] } = decoded.value;

  const result = await host.send(
    id.trim(),
    { message, delivery, words, files },
    `${SEND}${callId}`,
  );

  return result.ok ? text(result.detail) : failed(result.detail);
};

export const runCancel = async (host: SubagentHost, args: Parameters<typeof cancelOf>[0]) => {
  const decoded = cancelOf(args);

  if (Option.isNone(decoded)) {
    return failed("Provide `id`.");
  }

  const result = await host.cancel(decoded.value.id.trim());

  return result.ok ? text(result.detail) : failed(result.detail);
};

export const runSettle = async (host: SubagentHost, args: Parameters<typeof settleOf>[0]) => {
  const decoded = settleOf(args);

  if (Option.isNone(decoded)) {
    return failed("Provide `id`, and `settled` false to unsettle.");
  }

  const { id, settled = true } = decoded.value;

  const result = await host.settle(id.trim(), settled);

  return result.ok ? text(result.detail) : failed(result.detail);
};

const WORDS_PROPERTY = { type: "integer", minimum: 0, maximum: MAX_WORDS } as const;

const WORDS_SPAWN =
  "How many of the owner's latest messages to attach word for word, with their files; also the default for tasks that set none. By default 1 for a thread, 0 for a subagent.";

const FILES_PROPERTY = {
  type: "array",
  items: { type: "string" },
  maxItems: MAX_FILES,
  description: "Ids of files in this session to send along.",
} as const;

const SPARSE_PROPERTY = {
  type: "array",
  items: { type: "string" },
  maxItems: MAX_SPARSE,
  description:
    "Directories to check out sparsely (cone mode; root files are always included). Pass ['.'] for root files only, or e.g. ['src/session', 'docs'] for a scoped scout/worker. Omit for a full checkout.",
} as const;

const CREW_ID = {
  type: "string",
  description: "Id of a Thread or Subagent below you, as subagent_status lists it.",
} as const;

export const createSubagentTools = (host: SubagentHost) => {
  const spawnTool: ToolRegistration = {
    name: "subagent_spawn",
    description:
      "Spawn one or more child sessions on isolated branches of this repository: kind subagent (default) for a focused scout or worker task, or kind thread, which only a Captain can spawn, for a workstream that can spawn its own subagents. A child knows only its prompt and the owner's messages you attach with words. They run asynchronously and automatically wake you with their report when they finish — do not poll in a loop.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short 2-6 word label for a single child." },
        prompt: {
          type: "string",
          description: "Self-contained instructions for a single child.",
        },
        words: { ...WORDS_PROPERTY, description: WORDS_SPAWN },
        files: FILES_PROPERTY,
        sparse: SPARSE_PROPERTY,
        kind: {
          type: "string",
          enum: SpawnAs.literals,
          description: "What to spawn; also the default for tasks that set none.",
        },
        model: {
          type: "string",
          enum: MODEL_NAMES,
          description:
            "Model for the children; also the default for tasks that set none. Without an override, Subagents use their saved default if signed in, otherwise your model. Threads inherit your model. The models section of your instructions says which ones are signed in.",
        },
        effort: {
          type: "string",
          enum: Effort.literals,
          description:
            "How hard the children think; also the default for tasks that set none. Without an override, use the applicable default’s effort or the nearest the selected model takes.",
        },
        tasks: {
          type: "array",
          description: "Up to 8 independent tasks to spawn in parallel on isolated branches.",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              prompt: { type: "string" },
              kind: { type: "string", enum: SpawnAs.literals },
              model: { type: "string", enum: MODEL_NAMES },
              effort: { type: "string", enum: Effort.literals },
              words: { ...WORDS_PROPERTY, description: "Overrides the call's words." },
              files: FILES_PROPERTY,
              sparse: {
                ...SPARSE_PROPERTY,
                description: "Overrides the call's sparse directories.",
              },
            },
            required: ["title", "prompt"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runSpawn(host, args, api.callId),
  };

  const statusTool: ToolRegistration = {
    name: "subagent_status",
    description:
      "Your whole crew as a tree: every Thread and Subagent below you, what each is doing and which are settled. With id, its model, effort, command backend, failure details and latest output. For details use subagent_diff or subagent_read.",
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Optional child id for a detailed excerpt; omit to list all.",
        },
      },
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runStatus(host, args),
  };

  const diffTool: ToolRegistration = {
    name: "subagent_diff",
    description:
      "Read the changes of a Thread or Subagent below you: the file list with counts, then patches until the output fills. Files without a patch come first. Give path for one file, or list for more of the file list alone. Returns a rev that names this exact diff.",
    parameters: {
      type: "object",
      properties: {
        id: CREW_ID,
        path: { type: "string", description: "One changed file, as the list names it." },
        list: {
          type: "integer",
          minimum: 0,
          description: "Position in the file list to go on from.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runDiff(host, args),
  };

  const readTool: ToolRegistration = {
    name: "subagent_read",
    description:
      "Read the transcript of a Thread or Subagent below you, newest first. before continues from an earlier page. call returns one tool call's output, up to its last 50 KiB.",
    parameters: {
      type: "object",
      properties: {
        id: CREW_ID,
        before: { type: "integer", minimum: 0, description: "Entry to read older than." },
        call: { type: "string", description: "One tool call's id." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runRead(host, args),
  };

  const sendTool: ToolRegistration = {
    name: "subagent_send",
    description:
      "Message a Thread or Subagent below you. It joins its running turn at the next step, or starts one. queue waits for the turn to end. Also restarts a finished one and unsettles a settled one. Its report goes to the session that started it.",
    parameters: {
      type: "object",
      properties: {
        id: CREW_ID,
        message: { type: "string", description: "Follow-up or steering instruction." },
        delivery: {
          type: "string",
          enum: Delivery.literals,
          description: "steer (default) joins the running turn; queue waits for it to end.",
        },
        words: {
          ...WORDS_PROPERTY,
          description:
            "How many of the owner's latest messages to attach word for word; 0 by default.",
        },
        files: FILES_PROPERTY,
      },
      required: ["id", "message"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runSend(host, args, api.callId),
  };

  const cancelTool: ToolRegistration = {
    name: "subagent_cancel",
    description:
      "Stop the running turn and sandbox of a Thread or Subagent below you. One you started sends you no report of it; one a Thread started tells that Thread it was stopped.",
    parameters: {
      type: "object",
      properties: {
        id: CREW_ID,
      },
      required: ["id"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runCancel(host, args),
  };

  const settleTool: ToolRegistration = {
    name: "subagent_settle",
    description:
      "Settle a finished Thread or Subagent below you: it leaves the owner's active list and its sandbox sleeps, with everything below it. Its chat, branch and changes are kept. Refused while it or anything below it is working or waiting for the owner. settled false brings it back; so does a message.",
    parameters: {
      type: "object",
      properties: {
        id: CREW_ID,
        settled: {
          type: "boolean",
          description: "true (default) settles; false unsettles it and everything above it.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runSettle(host, args),
  };

  return [
    spawnTool,
    statusTool,
    diffTool,
    readTool,
    sendTool,
    cancelTool,
    settleTool,
  ] satisfies ReadonlyArray<ToolRegistration>;
};
