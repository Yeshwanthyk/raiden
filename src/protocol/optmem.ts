import { Schema } from "effect";
import { Repo } from "./repo.ts";

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Line = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(280),
  Schema.makeFilter(
    (text) =>
      !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) && new TextEncoder().encode(text).length <= 280,
    { expected: "one line of at most 280 UTF-8 bytes" },
  ),
);

const Positive = Schema.Int.check(Schema.isGreaterThan(0));

export const OptMemArgs = Schema.Struct({
  scope: Schema.Literals(["personal", "project"]),
  action: Schema.Literals(["wake", "note", "nap", "recall", "zoom"]),
  text: Schema.optional(Line),
  entryId: Schema.optional(Positive),
  block: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{1,4}-\d{1,4}$/u))),
  revision: Schema.optional(Revision),
  part: Schema.optional(Positive),
});

export type OptMemArgs = typeof OptMemArgs.Type;

const Scope = Schema.Union([Schema.Literal("personal"), Repo]);

export const OptMemEdit = Schema.Struct({
  scope: Scope,
  revision: Revision,
  action: Schema.Literals(["enable", "disable", "correct", "forget"]),
  id: Schema.optional(Schema.String),
  text: Schema.optional(Line),
});

export const OptMemScope = Schema.Struct({
  scope: Scope,
  enabled: Schema.Boolean,
  revision: Revision,
  notes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      text: Line,
      session: Schema.String,
      entryId: Positive,
      corrected: Schema.Boolean,
      date: Schema.String,
    }),
  ),
});

export const OptMemView = Schema.Struct({ scopes: Schema.Array(OptMemScope) });

export type OptMemView = typeof OptMemView.Type;
