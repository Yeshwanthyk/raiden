import { Option, Schema } from "effect";
import { Check } from "./handoff.ts";
import type { Saved } from "./save.ts";

export const Receipt = Schema.Struct({
  version: Schema.Literal(1),
  operation: Schema.String,
  call: Schema.String,
  command: Check,
  backend: Schema.String,
  input: Schema.String,
  output: Schema.String,
  manifest: Schema.optionalKey(Schema.String),
  landed: Schema.optionalKey(Schema.String),
  exit: Schema.Int,
});

export type Receipt = typeof Receipt.Type;

export const Facts = Schema.Struct({
  operation: Schema.String,
  objective: Schema.String,
  success: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.String),
  required: Schema.optionalKey(Check),
  receipt: Schema.optionalKey(Receipt),
  revision: Schema.optionalKey(Schema.String),
  paths: Schema.Array(Schema.String),
  state: Schema.Literals(["not_required", "unverified", "stale", "passed", "failed"]),
});

export type Facts = typeof Facts.Type;

export const revisionOf = (saved: Saved | undefined) =>
  saved?.stale === 0 && saved.note === null ? (saved.revision ?? undefined) : undefined;

export const checkOf = Schema.decodeUnknownOption(Check);

export const verdict = (
  operation: string,
  command: typeof Check.Type | undefined,
  receipt: Receipt | undefined,
  revision: string | undefined,
  backend: string,
) => {
  if (
    receipt === undefined ||
    revision === undefined ||
    receipt.operation !== operation ||
    receipt.backend !== backend ||
    (command !== undefined && command !== receipt.command) ||
    (backend !== "cloud" && (receipt.manifest === undefined || receipt.landed === undefined))
  ) {
    return "unverified" as const;
  }

  if (
    receipt.input !== receipt.output ||
    receipt.output !== revision ||
    receipt.manifest !== receipt.landed
  ) {
    return "stale" as const;
  }

  return receipt.exit === 0 ? ("passed" as const) : ("failed" as const);
};

const receiptOf = Schema.decodeUnknownOption(Receipt);

export const openChecks = ({ kv }: DurableObjectStorage) => ({
  begin: (operation: string, call: string) => kv.put(`check:${operation}`, call),
  record: (receipt: Receipt) => {
    const key = `receipt:${receipt.operation}:${receipt.call}`;

    if (kv.get(key) === undefined) {
      kv.put(key, receipt);

      if (kv.get(`check:${receipt.operation}`) === receipt.call) {
        kv.put(`check:${receipt.operation}`, receipt);
      }
    }
  },
  latest: (operation: string) => Option.getOrUndefined(receiptOf(kv.get(`check:${operation}`))),
});
