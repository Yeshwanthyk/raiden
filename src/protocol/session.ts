import { Schema } from "effect";

export const IdempotencyKey = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(256),
);

export const SubmitBody = Schema.Struct({ text: Schema.String.check(Schema.isNonEmpty()) });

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

export type Changes = typeof Changes.Type;
