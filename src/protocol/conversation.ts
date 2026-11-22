import { Option, Predicate, Schema } from "effect";
import type { ConversationWatch } from "@earendil-works/pi-durable";
import { readFiles } from "../files/media.ts";
import type { Tile } from "../files/media.ts";
import type { View } from "./session.ts";

const Part = Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) });

const Content = Schema.Union([Schema.String, Schema.Array(Part)]);

const Message = Schema.Struct({ role: Schema.String, content: Content });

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

export type Line = {
  readonly id: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly files: ReadonlyArray<Tile>;
};

const textOf = (content: typeof Content.Type) =>
  Predicate.isString(content)
    ? content
    : content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("");

const lineOf = (entry: typeof Entry.Type) => {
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

  return role === undefined || (text === "" && read.tiles.length === 0)
    ? []
    : [{ id: entry.id, role, text, files: read.tiles } satisfies Line];
};

export const transcript = (view: View | ConversationWatch["value"]) =>
  Option.map(conversationOf(view), (conversation) => {
    const live = conversation.docs["pi.live"];

    const failure = live?.runFailure;

    return {
      lines: conversation.entries.flatMap(lineOf),
      streaming: textOf(live?.generation?.message?.content ?? []),
      busy: live?.run !== undefined,
      failure: failure === undefined ? undefined : (failure.detail ?? failure.reason),
    };
  });

export type Transcript = Option.Option.Value<ReturnType<typeof transcript>>;
