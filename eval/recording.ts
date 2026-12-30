import { Option, Predicate, Schema } from "effect";
import { CHILD_REPORT, REPORT_RETRY } from "../src/protocol/conversation.ts";
import { readFiles } from "../src/files/media.ts";
import { Row } from "../src/protocol/home.ts";

const When = Schema.NullOr(Schema.Number);

export const Call = Schema.Struct({
  name: Schema.String,
  args: Schema.String,
  output: Schema.String,
  failed: Schema.Boolean,
});

export const Entry = Schema.Struct({
  id: Schema.Number,
  at: When,
  sent: When,
  role: Schema.Literals(["user", "assistant", "tool"]),
  from: Schema.Literals(["owner", "parent", "child", "none"]),
  text: Schema.String,
  files: Schema.Number,
  tool: Schema.NullOr(Call),
});

export type Entry = typeof Entry.Type;

const Usage = Schema.Struct({
  tokens: Schema.Number,
  input: Schema.Number,
  output: Schema.Number,
  cached: Schema.Number,
  written: Schema.optionalKey(Schema.Number),
  dollars: Schema.Number,
  billed: Schema.Boolean,
  replies: Schema.Number,
});

export const Session = Schema.Struct({
  id: Schema.String,
  parent: Schema.NullOr(Schema.String),
  kind: Schema.String,
  whole: Schema.Boolean,
  entries: Schema.Array(Entry),
  events: Schema.Array(
    Schema.Struct({ at: Schema.Number, kind: Schema.String, op: Schema.NullOr(Schema.String) }),
  ),
  states: Schema.Array(Schema.Struct({ at: Schema.Number, ui: Schema.String })),
  diff: Schema.String,
  failure: Schema.NullOr(Schema.String),
  aborted: Schema.optional(When),
  models: Schema.optional(Schema.Array(Schema.String)),
  usage: Schema.optional(Usage),
});

export type Session = typeof Session.Type;

export const OwnerMessage = Schema.Struct({
  to: Schema.String,
  text: Schema.String,
  files: Schema.Number,
  at: Schema.Number,
  step: Schema.Literals(["open", "more", "answer", "interrupt"]),
});

export type OwnerMessage = typeof OwnerMessage.Type;

const Tree = Schema.Record(Schema.String, Schema.String);

const Check = Schema.Struct({ ok: Schema.Boolean, output: Schema.String });

export const Checkout = Schema.Struct({
  id: Schema.String,
  holds: Schema.Literals(["whole", "part"]),
  tree: Tree,
  check: Check,
});

export type Checkout = typeof Checkout.Type;

export const Recording = Schema.Struct({
  task: Schema.NullOr(Schema.String),
  side: Schema.Literals(["before", "after", "saved"]),
  captain: Schema.String,
  commit: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  owner: Schema.Array(OwnerMessage),
  sessions: Schema.Array(Session),
  checkouts: Schema.optional(Schema.Array(Checkout)),
  tree: Schema.optional(Tree),
  check: Schema.optional(Schema.NullOr(Check)),
  usage: Schema.Struct({ tokens: Schema.Number, dollars: Schema.Number }),
  elapsedMs: Schema.optionalKey(Schema.Number),
  minutes: Schema.Number,
  ended: Schema.Literals(["quiet", "time", "spawned", "saved"]),
});

export type Recording = typeof Recording.Type;

export const OPENS: ReadonlySet<string> = new Set(["created", "submitted"]);

export const recordingOf = Schema.decodeUnknownOption(Schema.fromJsonString(Recording));

const Part = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Json),
});

const Message = Schema.Struct({
  content: Schema.Union([Schema.String, Schema.Array(Part)]),
  toolCallId: Schema.optional(Schema.String),
  isError: Schema.optional(Schema.Boolean),
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  usage: Schema.optional(
    Schema.Struct({
      input: Schema.optional(Schema.Number),
      output: Schema.optional(Schema.Number),
      cacheRead: Schema.optional(Schema.Number),
      cacheWrite: Schema.optional(Schema.Number),
      totalTokens: Schema.optional(Schema.Number),
      cost: Schema.optional(
        Schema.Struct({
          total: Schema.optional(Schema.Number),
          totalFromProvider: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  ),
});

export const Raw = Schema.Struct({
  id: Schema.Number,
  kind: Schema.String,
  model: Schema.optional(Schema.Array(Message)),
});

export type Raw = typeof Raw.Type;

export const Kept = Schema.Struct({
  captain: Schema.String,
  owner: Schema.Array(OwnerMessage),
  known: Schema.Array(
    Schema.Struct({
      row: Row,
      states: Schema.Array(Schema.Struct({ at: Schema.Number, ui: Schema.String })),
      busy: Schema.Boolean,
      failure: Schema.NullOr(Schema.String),
      aborted: Schema.NullOr(Schema.Number),
      entries: Schema.Array(Schema.Struct({ raw: Raw, at: Schema.Number })),
    }),
  ),
});

export const keptOf = Schema.decodeUnknownOption(Schema.fromJsonString(Kept));

const viewOf = Schema.decodeUnknownOption(
  Schema.Struct({
    entries: Schema.Array(Raw),
    docs: Schema.Struct({
      "pi.live": Schema.optional(
        Schema.Struct({
          run: Schema.optional(Schema.Json),
          runFailure: Schema.optional(
            Schema.Struct({ reason: Schema.String, detail: Schema.optional(Schema.String) }),
          ),
        }),
      ),
    }),
  }),
);

export type Seen = {
  readonly entries: ReadonlyMap<number, { readonly raw: Raw; readonly at: number }>;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly aborted: number | null;
};

export const UNSEEN: Seen = { entries: new Map(), busy: false, failure: null, aborted: null };

export const see = <View>(seen: Seen, view: View, at: number) =>
  Option.map(viewOf(view), ({ entries, docs }) => {
    const failure = docs["pi.live"]?.runFailure;

    return {
      entries: new Map([
        ...seen.entries,
        ...entries.map((raw) => [raw.id, { raw, at: seen.entries.get(raw.id)?.at ?? at }] as const),
      ]),
      busy: docs["pi.live"]?.run !== undefined,
      failure: failure === undefined ? seen.failure : (failure.detail ?? failure.reason),
      aborted: seen.aborted ?? (failure?.reason === "aborted" ? at : null),
    } satisfies Seen;
  });

const saidIn = (raw: Raw) =>
  readFiles(
    (raw.model ?? [])
      .flatMap(({ content }) =>
        Predicate.isString(content) ? [content] : content.map((part) => part.text ?? ""),
      )
      .join(""),
  );

const MARK = /^<raiden-parent\/>\n?/u;

const jsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Json));

export const entriesOf = (seen: Seen, sentByOwner: ReadonlyArray<string>, child: boolean) => {
  const raws = [...seen.entries.values()].toSorted((a, b) => a.raw.id - b.raw.id);

  const results = new Map(
    raws.flatMap(({ raw }) =>
      (raw.model ?? []).flatMap((message) =>
        message.toolCallId === undefined ? [] : [[message.toolCallId, message] as const],
      ),
    ),
  );

  return raws.flatMap<Entry>(({ raw, at }) => {
    const { text, tiles } = saidIn(raw);

    const line = { id: raw.id, at, sent: null, text, files: tiles.length, tool: null };

    if (raw.kind === "pi.user" || raw.kind.startsWith("raiden.")) {
      if (raw.kind === "pi.user" && text === REPORT_RETRY) {
        return [];
      }

      const bare = text.replace(MARK, "");

      const owner =
        raw.kind === "pi.user" && bare === text && sentByOwner.includes(text.trim())
          ? "owner"
          : raw.kind === CHILD_REPORT
            ? "child"
            : child
              ? "parent"
              : "child";

      return [{ ...line, text: bare, role: "user", from: owner } satisfies Entry];
    }

    if (raw.kind !== "pi.assistant") {
      return [];
    }

    const calls = (raw.model ?? [])
      .flatMap(({ content }) => (Predicate.isString(content) ? [] : content))
      .flatMap((part) => {
        if (part.type !== "toolCall") {
          return [];
        }

        const result = results.get(part.id ?? "");

        const output = result === undefined ? "" : saidIn({ ...raw, model: [result] }).text;

        return [
          {
            ...line,
            text: "",
            files: 0,
            role: "tool",
            from: "none",
            tool: {
              name: part.name ?? "tool",
              args: part.arguments === undefined ? "" : jsonText(part.arguments),
              output,
              failed: result === undefined || result.isError === true,
            },
          } satisfies Entry,
        ];
      });

    return text === ""
      ? calls
      : [{ ...line, role: "assistant", from: "none" } satisfies Entry, ...calls];
  });
};

export const timed = (entries: ReadonlyArray<Entry>, submittedAt: ReadonlyArray<number>) => {
  const users = entries.filter((entry) => entry.role === "user");

  const sent = new Map(
    users.map((entry, index) => [entry.id, submittedAt[index] ?? null] as const),
  );

  return entries.map((entry) => ({ ...entry, sent: sent.get(entry.id) ?? null }) satisfies Entry);
};

export const usageOf = (seen: Seen) => {
  const spent = [...seen.entries.values()]
    .flatMap(({ raw }) => raw.model ?? [])
    .flatMap(({ usage }) => (usage === undefined ? [] : [usage]));

  return {
    tokens: spent.reduce(
      (sum, usage) =>
        sum +
        (usage.totalTokens ??
          (usage.input ?? 0) +
            (usage.output ?? 0) +
            (usage.cacheRead ?? 0) +
            (usage.cacheWrite ?? 0)),
      0,
    ),
    input: spent.reduce((sum, usage) => sum + (usage.input ?? 0), 0),
    output: spent.reduce((sum, usage) => sum + (usage.output ?? 0), 0),
    cached: spent.reduce((sum, usage) => sum + (usage.cacheRead ?? 0), 0),
    written: spent.reduce((sum, usage) => sum + (usage.cacheWrite ?? 0), 0),
    dollars: spent.reduce((sum, usage) => sum + (usage.cost?.total ?? 0), 0),
    billed: spent.length > 0 && spent.every((usage) => usage.cost?.totalFromProvider === true),
    replies: spent.length,
  };
};

export const modelsOf = (seen: Seen) => [
  ...new Set(
    [...seen.entries.values()]
      .flatMap(({ raw }) => raw.model ?? [])
      .flatMap(({ provider, model }) =>
        provider === undefined || model === undefined ? [] : [`${provider}/${model}`],
      ),
  ),
];
