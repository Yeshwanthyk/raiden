import { Option, Schema } from "effect";
import { ModelChoice } from "../providers/contract.ts";
import { MAX_FILES } from "../files/media.ts";

export const Check = Schema.Literals([
  "pnpm check",
  "pnpm test",
  "npm test",
  "npm run check",
  "yarn test",
  "yarn check",
  "bun test",
  "go test ./...",
  "cargo test",
  "make check",
  "make test",
]);

const condition = Schema.optionalKey(
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(1000)),
);

export const requirements = {
  memories: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isUUID())).check(Schema.isMaxLength(4)),
  ),
  scope: condition,
  success: condition,
  check: Schema.optionalKey(Check),
  inherit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))),
};

export type Requirements = Schema.Struct.Type<typeof requirements>;

const Original = Schema.Struct({
  source: Schema.String,
  at: Schema.Number,
  text: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      name: Schema.String,
      type: Schema.String,
      kind: Schema.Literals(["image", "video", "screenshot"]),
    }),
  ).check(Schema.isMaxLength(MAX_FILES)),
});

export type Original = typeof Original.Type;

const Assignment = Schema.Struct({
  ...requirements,
  objective: Schema.String,
  originals: Schema.Array(Original),
});

export type Assignment = typeof Assignment.Type;

export const Base = Schema.Struct({ ref: Schema.String, sha: Schema.String });

export type Base = typeof Base.Type;

const Dispatch = Schema.Struct({
  base: Schema.optionalKey(Base),
  recipient: Schema.String,
  text: Schema.String,
  files: Schema.Array(Schema.String),
  assignment: Assignment,
  model: Schema.optionalKey(ModelChoice),
});

export type Dispatch = typeof Dispatch.Type;

const readDispatch = Schema.decodeUnknownSync(Dispatch);
const readAssignment = Schema.decodeUnknownSync(Assignment);

export const instructions = (objective: string, { scope, success, check }: Requirements) =>
  [
    objective,
    ...(scope === undefined ? [] : [`Scope: ${scope}`]),
    ...(success === undefined ? [] : [`Success: ${success}`]),
    ...(check === undefined
      ? []
      : [`After the final edit run this command alone at the repository root: ${check}`]),
  ].join("\n");

export const openAssignments = (storage: DurableObjectStorage) => {
  const { kv } = storage;

  const outgoing = (key: string) =>
    Option.getOrUndefined(
      Option.map(Option.fromNullishOr(kv.get(`dispatch:${key}`)), readDispatch),
    );

  const incoming = (key: string) =>
    Option.getOrUndefined(
      Option.map(Option.fromNullishOr(kv.get(`assignment:${key}`)), readAssignment),
    );

  return {
    outgoing,
    freeze: (key: string, value: Dispatch) => {
      const prior = outgoing(key);

      if (prior !== undefined) {
        return prior;
      }

      const frozen = readDispatch(value);
      kv.put(`dispatch:${key}`, frozen);

      return frozen;
    },
    receive: (key: string, value: Assignment) => {
      if (incoming(key) === undefined) {
        kv.put(`assignment:${key}`, value);
      }
    },
    incoming,
  };
};
