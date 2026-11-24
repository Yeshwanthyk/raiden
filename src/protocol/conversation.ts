import { Option, Predicate, Schema } from "effect";
import type { ConversationWatch } from "@earendil-works/pi-durable";
import { readFiles } from "../files/media.ts";
import type { Tile } from "../files/media.ts";
import type { View } from "./session.ts";

const Part = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  arguments: Schema.optional(
    Schema.Struct({
      command: Schema.optional(Schema.String),
      path: Schema.optional(Schema.String),
    }),
  ),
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

const Conversation = Schema.Struct({
  entries: Schema.Array(Entry),
  docs: Schema.Struct({ "pi.live": Schema.optional(Live) }),
});

const conversationOf = Schema.decodeUnknownOption(Conversation);

const ROLES = {
  "pi.user": "user",
  "pi.assistant": "assistant",
  "pi.tool-result": "assistant",
} as const;

export type Tool = {
  readonly call: string;
  readonly name: string;
  readonly output: string;
  readonly running: boolean;
  readonly failed: boolean;
  readonly exit: number | undefined;
  readonly backend: string | undefined;
};

export type Line = {
  readonly id: number;
  readonly role: "user" | "assistant" | "tool";
  readonly text: string;
  readonly tool?: Tool;
  readonly files: ReadonlyArray<Tile>;
  readonly at?: number | undefined;
};

type Result = typeof Message.Type;

type Running = typeof Slot.Type;

const textOf = (content: typeof Content.Type) =>
  Predicate.isString(content)
    ? content
    : content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("");

const partsOf = (content: typeof Content.Type) => (Predicate.isString(content) ? [] : content);

const toolLine = (
  id: number,
  part: typeof Part.Type,
  results: ReadonlyMap<string, Result>,
  slots: ReadonlyMap<string, Running>,
) => {
  const call = part.id ?? "";
  const result = results.get(call);

  const slot = slots.get(call);

  const tool: Tool = {
    call,
    name: part.name ?? "tool",
    output:
      result === undefined
        ? (slot?.output ?? "")
        : readFiles(textOf(result.content)).text.replace(/\n?\[exit -?\d+\]$/u, ""),
    running: result === undefined && slot !== undefined && slot.status !== "done",
    failed: result?.isError === true,
    exit: result?.details?.exit,
    backend: result?.details?.backend,
  };

  return {
    id,
    role: "tool",
    text: part.arguments?.command ?? part.arguments?.path ?? "",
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
    entry.kind === "pi.user" || entry.kind === "pi.assistant" || entry.kind === "pi.tool-result"
      ? ROLES[entry.kind]
      : undefined;

  const read = readFiles(
    (entry.model ?? [])
      .map((message) => textOf(message.content))
      .join("")
      .trim(),
  );

  const text = entry.kind === "pi.tool-result" ? "" : read.text;

  const said =
    role === undefined || (text === "" && read.tiles.length === 0)
      ? []
      : [
          {
            id: entry.id,
            role,
            text,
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

export const transcript = (view: View | ConversationWatch["value"]) =>
  Option.map(conversationOf(view), (conversation) => {
    const live = conversation.docs["pi.live"];

    const failure = live?.runFailure;

    const results = resultsOf(conversation.entries);

    const slots = new Map((live?.tools ?? []).map((slot) => [slot.callId, slot] as const));

    const lines: ReadonlyArray<Line> = conversation.entries.flatMap((entry) =>
      linesOf(entry, results, slots),
    );

    return {
      lines,
      streaming: textOf(live?.generation?.message?.content ?? []),
      busy: live?.run !== undefined,
      failure: failure === undefined ? undefined : (failure.detail ?? failure.reason),
    };
  });

export type Transcript = Option.Option.Value<ReturnType<typeof transcript>>;
