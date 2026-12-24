import { Option, Predicate, Schema } from "effect";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type {
  ConversationView,
  EntryId,
  EntryRecord,
  InboxItem,
  JsonObject,
  TranscriptView,
} from "@earendil-works/pi-durable";
import { readFiles } from "../files/media.ts";
import type { Tile } from "../files/media.ts";
import { HtmlRenderArgs } from "./html.ts";
import type { View } from "./session.ts";

const Part = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const Content = Schema.Union([Schema.String, Schema.Array(Part)]);

const Message = Schema.Struct({
  role: Schema.String,
  content: Content,
  timestamp: Schema.optional(Schema.Number),
  toolCallId: Schema.optional(Schema.String),
  isError: Schema.optional(Schema.Boolean),
  details: Schema.optional(
    Schema.Struct({
      exit: Schema.optional(Schema.Number),
      backend: Schema.optional(Schema.String),
      patch: Schema.optional(Schema.String),
    }),
  ),
});

const Slot = Schema.Struct({
  callId: Schema.String,
  status: Schema.String,
  output: Schema.optional(Schema.String),
});

const Entry = Schema.Struct({
  id: Schema.Number,
  kind: Schema.String,
  model: Schema.optional(Schema.Array(Message)),
});

const EntryNumber = Schema.declare(
  (value: unknown): value is EntryId =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0,
);

const HistoryEntry = Schema.Struct({
  id: EntryNumber,
  kind: Schema.String,
  model: Schema.optional(Schema.MutableJson),
});

const HistoryOrder = Schema.Literals(["ascending", "descending"]);

const EntryParameter = Schema.NumberFromString.pipe(Schema.decodeTo(EntryNumber));

export const HistoryQuery = Schema.Struct({
  minEntryId: Schema.optionalKey(EntryParameter),
  maxEntryId: Schema.optionalKey(EntryParameter),
  order: HistoryOrder,
  limit: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 50 }),
  ),
});

export const HistoryPage = Schema.Struct({
  items: Schema.Array(HistoryEntry),
  next: Schema.optionalKey(Schema.Record(Schema.String, Schema.MutableJson)),
});

const Window = Schema.Struct({
  entries: Schema.Array(HistoryEntry),
  before: Schema.optionalKey(EntryNumber),
  docs: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.MutableJson)),
});

const windowOf = Schema.decodeUnknownOption(Window);

export const historyEntryOf = ({ id, kind, model }: typeof HistoryEntry.Type) =>
  ({ id, kind, conversationId: ROOT_CONVERSATION_ID, data: model ?? null }) satisfies EntryRecord;

export const historyWindow = (view: View) =>
  Option.map(windowOf(view), ({ entries, before, docs }) => {
    const window = {
      conversation: { id: ROOT_CONVERSATION_ID },
      entries: entries.map(historyEntryOf),
      docs,
    } satisfies ConversationView;

    return before === undefined ? window : { ...window, before };
  });

export const historyTranscript = ({ items, docs }: TranscriptView) =>
  transcript({
    docs,
    entries: items.flatMap((item) =>
      item.kind === "entry"
        ? [{ id: item.entry.id, kind: item.entry.kind, model: item.entry.data ?? [] }]
        : [],
    ),
  });

const Live = Schema.Struct({
  run: Schema.optional(Schema.MutableJson),
  generation: Schema.optional(
    Schema.Struct({ message: Schema.optional(Schema.Struct({ content: Schema.Array(Part) })) }),
  ),
  tools: Schema.optional(Schema.Array(Slot)),
  runFailure: Schema.optional(
    Schema.Struct({ reason: Schema.String, detail: Schema.optional(Schema.String) }),
  ),
});

const Waiting = Schema.Struct({
  id: Schema.Number,
  mode: Schema.Literals(["steer", "followUp"]),
  content: Content,
  entry: Schema.optional(Schema.Struct({ kind: Schema.String })),
});

const Inbox = Schema.Struct({
  items: Schema.Array(Schema.Union([Waiting, Schema.Struct({ mode: Schema.Literal("write") })])),
});

const inboxOf = Schema.decodeUnknownOption(Inbox);

const Conversation = Schema.Struct({
  entries: Schema.Array(Entry),
  docs: Schema.Struct({
    "pi.live": Schema.optional(Live),
    "pi.inbox": Schema.optional(Inbox),
  }),
});

const entryOf = Schema.decodeUnknownOption(Entry);

const conversationOf = Schema.decodeUnknownOption(Conversation);

export const PARENT_TAG = "<raiden-parent/>\n";

export const OWNER_TAG = "<raiden-owner/>\n";

export const REPORT_RETRY =
  PARENT_TAG +
  "File your previous answer now using only report. Include actual proof or mark checks not_run. Do no further work.";

const PARENT = /^<raiden-parent\/>\n?/u;

export const SHIP_TAG = "<raiden-ship/>\n";

const SHIP_LINE = "Write the pull request";

const SHIP = /^<raiden-ship\/>\n?/u;

const readUser = (raw: string) => {
  const { tiles, text } = readFiles(raw.trim());

  if (PARENT.test(text)) {
    return {
      tiles,
      origin: "parent",
      text: text.replace(PARENT, "").replace(OWNER_TAG, ""),
    } as const;
  }

  if (SHIP.test(text)) {
    return { tiles, origin: "ship", text: SHIP_LINE } as const;
  }

  return { tiles, origin: "user", text } as const;
};

export const fromOwner = (text: string) =>
  readUser(text).origin === "user" ? text : `\u200B${text}`;

export const CHILD_REPORT = "raiden.report";

export const BOX_EVENTS = "raiden.box-events";

const ROLES = {
  [CHILD_REPORT]: "user",
  [BOX_EVENTS]: "user",
  "pi.user": "user",
  "pi.assistant": "assistant",
  "pi.tool-result": "assistant",
} as const;

const ORIGINS = new Map<string, Line["origin"]>([
  [CHILD_REPORT, "child"],
  [BOX_EVENTS, "box"],
]);

export type Tool = {
  readonly call: string;
  readonly name: string;
  readonly output: string;
  readonly running: boolean;
  readonly failed: boolean;
  readonly exit: number | undefined;
  readonly backend: string | undefined;
  readonly patch?: string | undefined;
  readonly html?: HtmlRenderArgs | undefined;
};

export const TENSES = new Map<string, readonly [string, string]>([
  ["read", ["Reading", "Read"]],
  ["write", ["Writing", "Wrote"]],
  ["edit", ["Editing", "Edited"]],
  ["delete", ["Deleting", "Deleted"]],
  ["ask_owner", ["Asking", "Asked"]],
  ["post_brief", ["Posting brief", "Posted brief"]],
  ["ls", ["Listing", "Listed"]],
  ["find", ["Finding", "Found"]],
  ["grep", ["Searching", "Searched"]],
  ["serve", ["Starting", "Started"]],
  ["browse", ["Browsing", "Browsed"]],
  ["screenshot", ["Capturing", "Captured"]],
  ["html_render", ["Rendering", "Rendered"]],
  ["skill", ["Loading", "Loaded"]],
  ["subagent_spawn", ["Spawning", "Spawned"]],
  ["subagent_decide", ["Reviewing question", "Reviewed question"]],
  ["subagent_send", ["Messaging", "Messaged"]],
  ["subagent_status", ["Checking", "Checked"]],
  ["subagent_cancel", ["Cancelling", "Cancelled"]],
  ["subagent_settle", ["Settling", "Settled"]],
  ["box_create", ["Creating Box", "Created Box"]],
  ["box_exec", ["Running", "Ran"]],
  ["box_serve", ["Starting", "Started"]],
  ["box_app", ["Checking app", "Checked app"]],
  ["box_fetch", ["Fetching", "Fetched"]],
  ["box_sql", ["Querying", "Queried"]],
  ["box_call", ["Calling", "Called"]],
  ["box_follow", ["Following", "Followed"]],
  ["box_unfollow", ["Unfollowing", "Unfollowed"]],
]);

export const toolVerb = (tool: Tool) => {
  const tense = TENSES.get(tool.name);

  if (tense === undefined) {
    return tool.running ? "Running" : "Ran";
  }

  return tense[tool.running ? 0 : 1];
};

export type Line = {
  readonly id: number;
  readonly role: "user" | "assistant" | "tool";
  readonly text: string;
  readonly origin?: "parent" | "child" | "box" | "ship" | "user" | undefined;
  readonly tool?: Tool;
  readonly files: ReadonlyArray<Tile>;
  readonly at?: number | undefined;
};

export type Queued = {
  readonly id: number;
  readonly mode: "steer" | "followUp";
  readonly text: string;
  readonly origin: "parent" | "child" | "ship" | "user";
  readonly files: ReadonlyArray<Tile>;
};

type Result = typeof Message.Type;

type Running = typeof Slot.Type;

const textOf = (content: typeof Content.Type) =>
  Predicate.isString(content)
    ? content
    : content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("");

export const saidIn = (entry: EntryRecord) =>
  Option.flatMap(entryOf(entry), ({ model = [] }) => {
    const { text, tiles } = readFiles(model.map((message) => textOf(message.content)).join(""));

    return text === "" && tiles.length === 0
      ? Option.none()
      : Option.some({ at: model[0]?.timestamp ?? 0, text, files: tiles });
  });

const partsOf = (content: typeof Content.Type) => (Predicate.isString(content) ? [] : content);

type Arguments = typeof Part.Type.arguments;

const Port = Schema.Struct({ port: Schema.Number, path: Schema.optional(Schema.String) });

const portOf = Schema.decodeUnknownOption(Port);

const tasksOf = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ title: Schema.String })));

const MAIN = [
  "command",
  "path",
  "sql",
  "call",
  "url",
  "target",
  "pattern",
  "query",
  "title",
  "tasks",
  "message",
  "text",
  "name",
  "box",
  "repo",
] as const;

const argOf = (args: Arguments, key: string) => {
  const value = args?.[key];

  if (Predicate.isString(value)) {
    return value.trim();
  }

  if (key === "tasks") {
    return Option.match(tasksOf(value), {
      onNone: () => "",
      onSome: (tasks) => tasks.map((task) => task.title.trim()).join(", "),
    });
  }

  return key === "target"
    ? Option.match(portOf(value), {
        onNone: () => "",
        onSome: ({ port, path }) => `preview :${port}${path ?? "/"}`,
      })
    : "";
};

const mainOf = (name: string | undefined, args: Arguments) => {
  if (args === undefined) {
    return "";
  }

  if (name === "grep" || name === "find") {
    const pattern = argOf(args, "pattern");

    const path = argOf(args, "path");

    if (pattern !== "") {
      return path === "" ? pattern : `${pattern} in ${path}`;
    }
  }

  const key =
    MAIN.find((each) => argOf(args, each) !== "") ??
    Object.keys(args).find((each) => argOf(args, each) !== "");

  if (key === undefined) {
    return "";
  }

  const box = argOf(args, "box");

  return (key === "sql" || key === "call") && box !== ""
    ? `${argOf(args, key)} · ${box}`
    : argOf(args, key);
};

const PATCH_CHARS = 100_000;

const editedOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ patch: Schema.String, diffTruncated: Schema.optional(Schema.Boolean) }),
  ),
);

const sized = (patch: string | undefined) =>
  patch === undefined || patch === "" || patch.length > PATCH_CHARS ? undefined : patch;

export type Edited = Pick<Tool, "name" | "output" | "patch" | "failed" | "running">;

export const patchOf = (tool: Edited) => {
  if (tool.name !== "edit" || tool.failed || tool.running) {
    return undefined;
  }

  if (tool.patch !== undefined || !tool.output.startsWith("{")) {
    return tool.patch;
  }

  return Option.getOrUndefined(
    Option.map(editedOf(tool.output), (edited) =>
      edited.diffTruncated === true ? undefined : sized(edited.patch),
    ),
  );
};

const htmlOf = Schema.decodeUnknownOption(HtmlRenderArgs);

const toolLine = (
  id: number,
  part: typeof Part.Type,
  results: ReadonlyMap<string, Result>,
  slots: ReadonlyMap<string, Running>,
) => {
  const call = part.id ?? "";
  const result = results.get(call);

  const slot = slots.get(call);

  const failed = result?.isError === true;

  const running = result === undefined && slot !== undefined && slot.status !== "done";

  const html =
    part.name === "html_render" && !failed && !running
      ? Option.getOrUndefined(htmlOf(part.arguments))
      : undefined;

  const tool: Tool = {
    call,
    name: part.name ?? "tool",
    output:
      result === undefined
        ? (slot?.output ?? "")
        : readFiles(textOf(result.content)).text.replace(/\n?\[exit -?\d+\]$/u, ""),
    running,
    failed,
    exit: result?.details?.exit,
    backend: result?.details?.backend,
    patch: sized(result?.details?.patch),
    html,
  };

  return {
    id,
    role: "tool",
    text: mainOf(part.name, part.arguments),
    tool,
    files: [],
  } satisfies Line;
};

const linesOf = (
  entry: typeof Entry.Type,
  results: ReadonlyMap<string, Result>,
  slots: ReadonlyMap<string, Running>,
) => {
  const role =
    entry.kind === "pi.user" ||
    entry.kind === "pi.assistant" ||
    entry.kind === "pi.tool-result" ||
    entry.kind === CHILD_REPORT ||
    entry.kind === BOX_EVENTS
      ? ROLES[entry.kind]
      : undefined;

  const raw = (entry.model ?? []).map((message) => textOf(message.content)).join("");

  const user = role === "user" ? readUser(raw) : undefined;

  const read = user ?? readFiles(raw.trim());

  const text = entry.kind === "pi.tool-result" ? "" : read.text;

  const said =
    role === undefined || (text === "" && read.tiles.length === 0)
      ? []
      : [
          {
            id: entry.id,
            role,
            text,
            origin: ORIGINS.get(entry.kind) ?? user?.origin,
            files: read.tiles,
            at: entry.model?.[0]?.timestamp,
          } satisfies Line,
        ];

  const calls =
    role === "assistant"
      ? (entry.model ?? [])
          .flatMap((message) => partsOf(message.content))
          .filter((part) => part.type === "toolCall")
          .map((part) => toolLine(entry.id, part, results, slots))
      : [];

  return [...said, ...calls];
};

const resultsOf = (entries: ReadonlyArray<typeof Entry.Type>) =>
  new Map(
    entries
      .filter((entry) => entry.kind === "pi.tool-result")
      .flatMap((entry) => entry.model ?? [])
      .flatMap((message) =>
        message.toolCallId === undefined ? [] : [[message.toolCallId, message] as const],
      ),
  );

export type Stored = Pick<EntryRecord, "kind" | "model"> & { readonly id: number };

export const linesIn = (entries: ReadonlyArray<Stored>) => {
  const read = entries.flatMap((entry) => Option.toArray(entryOf(entry)));

  const results = resultsOf(read);

  return read.flatMap((entry) => linesOf(entry, results, new Map())) satisfies ReadonlyArray<Line>;
};

const queuedOf = ({ id, mode, content, entry }: typeof Waiting.Type) => {
  const { origin, text, tiles } = readUser(textOf(content));

  return {
    id,
    mode,
    text,
    origin: entry === undefined ? origin : "child",
    files: tiles,
  } satisfies Queued;
};

const queueOf = (inbox: typeof Inbox.Type | undefined) => {
  const waiting = (inbox?.items ?? []).flatMap((item) =>
    item.mode === "write" ? [] : [queuedOf(item)],
  );

  return [
    ...waiting.filter(({ mode }) => mode === "steer"),
    ...waiting.filter(({ mode }) => mode === "followUp"),
  ] satisfies ReadonlyArray<Queued>;
};

export const queuedAmong = (items: ReadonlyArray<InboxItem>) =>
  Option.match(inboxOf({ items }), { onNone: () => [], onSome: queueOf });

const liveFlagsOf = (live: typeof Live.Type | undefined) => {
  const failure = live?.runFailure;
  const stopped = failure?.reason === "aborted" && (failure.detail ?? "") === "";

  return {
    busy: live?.run !== undefined,
    stopped,
    failure: failure === undefined || stopped ? undefined : (failure.detail ?? failure.reason),
  };
};

const answeredEntry = (entry: typeof Entry.Type) => {
  if (entry.kind !== "pi.assistant" && entry.kind !== "pi.tool-result") {
    return false;
  }

  const read = readFiles(
    (entry.model ?? [])
      .map((message) => textOf(message.content))
      .join("")
      .trim(),
  );

  return (entry.kind !== "pi.tool-result" && read.text !== "") || read.tiles.length > 0;
};

const entriesOf = Schema.decodeUnknownOption(Schema.Array(Entry));
const liveOf = Schema.decodeUnknownOption(Live);
const EMPTY_LIVE = liveFlagsOf(undefined);

const memo = <A, B>(read: (input: A) => B, initial: B) => {
  let seen: A | undefined;
  let value = initial;

  return (input: A) => {
    if (input !== seen) {
      seen = input;
      value = read(input);
    }

    return value;
  };
};

export const createTranscriptFlags = () => {
  const entries = memo(
    (raw: Parameters<typeof entriesOf>[0]) =>
      Option.map(entriesOf(raw), (list) => list.some(answeredEntry)),
    Option.none<boolean>(),
  );

  const inbox = memo(
    (raw: Parameters<typeof inboxOf>[0]) => raw === undefined || Option.isSome(inboxOf(raw)),
    true,
  );

  const live = memo(
    (raw: Parameters<typeof liveOf>[0]) =>
      raw === undefined ? Option.some(EMPTY_LIVE) : Option.map(liveOf(raw), liveFlagsOf),
    Option.some(EMPTY_LIVE),
  );

  return (view: Parameters<typeof transcript>[0]) => {
    if (!Predicate.isObject(view.docs) || Array.isArray(view.docs)) {
      return Option.none();
    }

    const answered = entries(view.entries);

    if (Option.isNone(answered) || !inbox(view.docs["pi.inbox"])) {
      return Option.none();
    }

    return Option.map(live(view.docs["pi.live"]), (flags) => ({
      ...flags,
      answered: answered.value,
    }));
  };
};

export type TranscriptFlags = Option.Option.Value<
  ReturnType<ReturnType<typeof createTranscriptFlags>>
>;

export const transcript = (
  view: View | ConversationView | { entries: ReadonlyArray<JsonObject>; docs: JsonObject },
) =>
  Option.map(conversationOf(view), (conversation) => {
    const live = conversation.docs["pi.live"];

    const results = resultsOf(conversation.entries);

    const slots = new Map((live?.tools ?? []).map((slot) => [slot.callId, slot] as const));

    const lines: ReadonlyArray<Line> = conversation.entries.flatMap((entry) =>
      linesOf(entry, results, slots),
    );

    return {
      lines,
      queued: queueOf(conversation.docs["pi.inbox"]),
      streaming: textOf(live?.generation?.message?.content ?? []),
      ...liveFlagsOf(live),
    };
  });

export type Transcript = Option.Option.Value<ReturnType<typeof transcript>>;
