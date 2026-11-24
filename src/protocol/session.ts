import { Schema } from "effect";
import { FILE, MAX_FILES, MAX_TEXT_CHARS } from "../files/media.ts";
import { Event, Phase, Ui } from "../session/state.ts";

export const IdempotencyKey = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(256),
);

export const FileId = Schema.String.check(Schema.isPattern(FILE));

export const SubmitBody = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(MAX_TEXT_CHARS)),
  files: Schema.optionalKey(Schema.Array(FileId).check(Schema.isMaxLength(MAX_FILES))),
});

export const Uploaded = Schema.Struct({
  kind: Schema.Literals(["image", "video"]),
  file: FileId,
  type: Schema.String,
  name: Schema.String,
  bytes: Schema.Number,
});

export type Uploaded = typeof Uploaded.Type;

export const Receipt = Schema.Struct({ operationId: Schema.String, accepted: Schema.Boolean });

export type Receipt = typeof Receipt.Type;

const Seg = Schema.Union([Schema.String, Schema.Number]);

const Path = Schema.Array(Seg);

const Target = Schema.TupleWithRest(Schema.Tuple([Seg]), [Seg]);

const Json = Schema.MutableJson;

export const Op = Schema.Union([
  Schema.Tuple([Schema.Literal("r"), Json]),
  Schema.Tuple([Schema.Literal("s"), Target, Json]),
  Schema.Tuple([Schema.Literal("d"), Target]),
  Schema.Tuple([Schema.Literal("a"), Target, Schema.String]),
  Schema.Tuple([Schema.Literal("t"), Target, Schema.Number]),
  Schema.Tuple([
    Schema.Literal("p"),
    Path,
    Schema.Number,
    Schema.Number,
    Schema.mutable(Schema.Array(Json)),
  ]),
  Schema.Tuple([Schema.Literal("m"), Path, Schema.mutable(Schema.Array(Schema.Number))]),
]);

export type FrameOps = ReadonlyArray<typeof Op.Type>;

export const View = Schema.Record(Schema.String, Json);

export type View = typeof View.Type;

export const LiveFrame = Schema.TaggedUnion({
  snapshot: { view: View, rev: Schema.Int },
  ops: { ops: Schema.Array(Op), rev: Schema.Int },
});

export type LiveFrame = typeof LiveFrame.Type;

export const Changes = Schema.Struct({ diff: Schema.String });

export const Server = Schema.Struct({
  port: Schema.Number,
  command: Schema.String,
  state: Schema.Literals(["serving", "stopped"]),
  tail: Schema.Array(Schema.String),
});

export const SandboxStatus = Schema.Struct({
  running: Schema.Boolean,
  servers: Schema.Array(Server),
});

export type SandboxStatus = typeof SandboxStatus.Type;

export const PreviewLink = Schema.Struct({ url: Schema.String, server: Schema.optional(Server) });

export type Changes = typeof Changes.Type;

export const SessionEvent = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  src: Schema.String,
  kind: Schema.String,
  op: Schema.NullOr(Schema.String),
  data: Event,
});

export type SessionEvent = typeof SessionEvent.Type;

export const SessionDebug = Schema.Struct({
  session: Schema.String,
  parent: Schema.NullOr(Schema.String),
  rev: Schema.Number,
  ui: Ui,
  phase: Phase,
  sandbox: SandboxStatus,
  events: Schema.Array(SessionEvent),
});

export type SessionDebug = typeof SessionDebug.Type;

export const SnapshotLine = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "tool"]),
  text: Schema.String,
  tool: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
});

export const Snapshot = Schema.Struct({
  session: Schema.String,
  ui: Ui,
  busy: Schema.Boolean,
  streaming: Schema.String,
  failure: Schema.NullOr(Schema.String),
  lines: Schema.Array(SnapshotLine),
});

export type Snapshot = typeof Snapshot.Type;
