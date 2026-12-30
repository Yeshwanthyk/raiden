import { Option, Predicate, Schema } from "effect";
import { JsonSchemaObject, McpServerName, TOOL_NAME } from "./mcp.ts";

const field = (max: number) =>
  Schema.String.check(Schema.isMaxLength(max), Schema.isPattern(/\S/u));

const tool = Schema.String.check(Schema.isPattern(TOOL_NAME));
const decodeArgs = Schema.decodeUnknownOption(Schema.fromJsonString(JsonSchemaObject));

const bounded: (value: Schema.Json, depth: number) => boolean = (value, depth) => {
  if (
    value === null ||
    Predicate.isString(value) ||
    Predicate.isBoolean(value) ||
    Predicate.isNumber(value)
  ) {
    return true;
  }

  return (
    depth < 32 && Object.values<Schema.Json>(value).every((child) => bounded(child, depth + 1))
  );
};

export const objectArgs = (text: string) =>
  Option.filter(decodeArgs(text), (value) => bounded(value, 0));

const ignoredPath = Schema.String.check(
  Schema.isMaxLength(120),
  Schema.isPattern(/^(?:(?:\*|[^.*\s]+)\.)*[^.*\s]+$/u),
);

export const WatchInput = Schema.Struct({
  server: McpServerName,
  revision: Schema.String,
  read: tool,
  args: field(8000),
  ignore: Schema.optionalKey(
    Schema.Array(ignoredPath).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
  ),
  action: Schema.optionalKey(
    Schema.Struct({
      tool,
      server: Schema.optionalKey(McpServerName),
      revision: Schema.String,
      args: field(8000),
      field: Schema.String.check(Schema.isMaxLength(120)),
    }),
  ),
});

export const FeedSource = Schema.Struct({
  ...WatchInput.fields,
  audience: Schema.optionalKey(Schema.Literal("subagent")),
});

export type FeedSource = typeof FeedSource.Type;

export const actionServer = (source: FeedSource) => source.action?.server ?? source.server;

const contentFields = new Set([
  "body",
  "body_text",
  "comment",
  "content",
  "description",
  "markdown",
  "text",
]);

export const draftField = (name: string, schema?: JsonSchemaObject) => {
  if (!name) {
    return true;
  }

  if (!contentFields.has(name)) {
    return false;
  }

  const properties = schema?.properties;

  if (properties === undefined) {
    return true;
  }

  const property = Predicate.isObject(properties) ? properties[name] : undefined;

  return Predicate.isObject(property) && property.type === "string";
};

export const validSource = (source: FeedSource) =>
  Option.isSome(objectArgs(source.args)) &&
  (!source.action ||
    (draftField(source.action.field) && Option.isSome(objectArgs(source.action.args))));

export const FeedKind = Schema.Literals(["watch", "task", "check", "reminder"]);

export type FeedKind = typeof FeedKind.Type;

export const FeedBlock = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("context"),
    label: field(160).annotate({ description: "Context label." }),
    sublabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
    url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
    route: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  }),
  Schema.Struct({
    kind: Schema.Literal("diff"),
    rows: Schema.Array(
      Schema.Struct({
        label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
        from: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
        to: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
        avatar: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  }),
  Schema.Struct({
    kind: Schema.Literal("list"),
    heading: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
    items: Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
        title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
        meta: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
        status: Schema.optionalKey(Schema.Literals(["open", "done", "merged", "risk", "info"])),
        url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
        route: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
        detail: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(30)),
  }),
  Schema.Struct({
    kind: Schema.Literal("metrics"),
    items: Schema.Array(
      Schema.Struct({
        label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
        value: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
        tone: Schema.optionalKey(Schema.Literals(["neutral", "good", "warn", "risk"])),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  }),
  Schema.Struct({
    kind: Schema.Literal("quote"),
    author: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    meta: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
  }),
  Schema.Struct({
    kind: Schema.Literal("draft"),
    label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
    field: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
    status: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  }),
  Schema.Struct({
    kind: Schema.Literal("summary"),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  }),
  Schema.Struct({
    kind: Schema.Literal("visual"),
    format: Schema.Literals(["chart", "html"]),
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
    source: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32_000)),
  }),
]);

export type FeedBlock = typeof FeedBlock.Type;

export const FeedCard = Schema.Struct({
  id: Schema.String,
  kind: FeedKind,
  target: Schema.String,
  rule: Schema.String,
  revision: Schema.Number,
  version: Schema.Number,
  run: Schema.String,
  at: Schema.Number,
  until: Schema.Number,
  title: Schema.String,
  app: Schema.String,
  blocks: Schema.Array(FeedBlock).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  draft: Schema.String,
  args: Schema.String,
  fingerprint: Schema.String,
  status: Schema.Literals(["open", "done", "unknown", "applied", "stale"]),
  result: Schema.String,
  rating: Schema.NullOr(Schema.Literals(["useful", "noise"])),
  source: Schema.optionalKey(FeedSource),
  session: Schema.optionalKey(Schema.String),
  cta: Schema.optionalKey(Schema.String),
});

export type FeedCard = typeof FeedCard.Type;

export const FeedRequest = Schema.Struct({
  id: Schema.String,
  version: Schema.Int,
  action: Schema.Literals([
    "done",
    "restore",
    "later",
    "save",
    "apply",
    "useful",
    "noise",
    "dismiss",
    "resolve",
  ]),
  delivered: Schema.optionalKey(Schema.Boolean),
  until: Schema.optionalKey(Schema.Number),
  destination: Schema.optionalKey(McpServerName),
  draft: Schema.optionalKey(field(8000)),
  args: Schema.optionalKey(field(16_000)),
});

export type FeedRequest = typeof FeedRequest.Type;

export const FeedView = Schema.Struct({
  cards: Schema.Array(FeedCard),
  suggestions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      target: Schema.String,
      prompt: Schema.String,
      times: Schema.Number,
    }),
  ),
});

export type FeedView = typeof FeedView.Type;

export const FeedTools = Schema.Array(
  Schema.Struct({
    server: Schema.String,
    name: Schema.String,
    description: Schema.String,
    revision: Schema.String,
    inputSchema: JsonSchemaObject,
    readable: Schema.Boolean,
  }),
);

export type FeedTools = typeof FeedTools.Type;

export const fallbackBlocks = (kind: FeedKind, text: string, actionField?: string) => {
  const body = text.trim() || "No details.";

  if (kind !== "watch") {
    const blocks: ReadonlyArray<FeedBlock> = [{ kind: "summary", text: body }];

    return blocks;
  }

  const draft = { kind: "draft", text: body, status: "Draft, not posted" } satisfies FeedBlock;

  const blocks: ReadonlyArray<FeedBlock> =
    actionField === undefined ? [draft] : [{ ...draft, field: actionField }];

  return blocks;
};

export const payload = (card: FeedCard) => {
  if (card.kind !== "watch" || !card.source) {
    return undefined;
  }

  const args = objectArgs(card.args);

  if (Option.isNone(args)) {
    return undefined;
  }

  const fieldName = card.source.action?.field;

  if (!fieldName) {
    return args.value;
  }

  return draftField(fieldName) ? { ...args.value, [fieldName]: card.draft } : undefined;
};
