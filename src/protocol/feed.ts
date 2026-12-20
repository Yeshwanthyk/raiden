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

export const WatchInput = Schema.Struct({
  server: McpServerName,
  revision: Schema.String,
  read: tool,
  args: field(8000),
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

export const FeedCard = Schema.Struct({
  id: Schema.String,
  target: Schema.String,
  rule: Schema.String,
  revision: Schema.Number,
  version: Schema.Number,
  run: Schema.String,
  at: Schema.Number,
  until: Schema.Number,
  title: Schema.String,
  body: Schema.String,
  draft: Schema.String,
  args: Schema.String,
  fingerprint: Schema.String,
  status: Schema.Literals(["open", "done", "unknown", "applied", "stale"]),
  result: Schema.String,
  rating: Schema.NullOr(Schema.Literals(["useful", "noise"])),
  source: FeedSource,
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

export const payload = (card: FeedCard) => {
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
