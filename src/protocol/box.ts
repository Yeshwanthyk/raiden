import { Effect, Schema } from "effect";
import { Repo } from "./repo.ts";
import { Server } from "./session.ts";

export const BoxId = Schema.String.check(Schema.isPattern(/^box_[A-Za-z0-9_-]{1,56}$/u));

export const BoxName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,47}$/u));

export const BoxCallName = Schema.String.check(Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/u));

export const BOX_GUIDE_CHARS = 2000;

export const BoxGuide = Schema.String.check(Schema.isMaxLength(BOX_GUIDE_CHARS));

export const BoxKind = Schema.Literals(["container", "linux"]);

export type BoxKind = typeof BoxKind.Type;

export const BoxRow = Schema.Struct({
  id: BoxId,
  repo: Schema.String,
  name: BoxName,
  kind: BoxKind.pipe(Schema.withDecodingDefaultKey(Effect.succeed("container" as const))),
  description: Schema.String,
  setup: Schema.String,
  command: Schema.String,
  port: Schema.Number,
  updated: Schema.Number,
  guide: BoxGuide.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  projects: Schema.Array(Repo).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

export type BoxRow = typeof BoxRow.Type;

export const CreateBoxBody = Schema.Struct({
  repo: Repo,
  name: BoxName,
  kind: Schema.optional(BoxKind),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
  setup: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  command: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  port: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  ),
  guide: Schema.optional(BoxGuide),
});

export type CreateBoxBody = typeof CreateBoxBody.Type;

export const UpdateBoxBody = Schema.Struct({
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
  setup: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  command: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  port: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  ),
  guide: Schema.optional(BoxGuide),
  projects: Schema.optional(Schema.Array(Repo)),
});

export type UpdateBoxBody = typeof UpdateBoxBody.Type;

export const BoxExecBody = Schema.Struct({
  command: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(10_000)),
  cwd: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  timeoutMs: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 100, maximum: 600_000 })),
  ),
});

export type BoxExecBody = typeof BoxExecBody.Type;

export const BoxExecResult = Schema.Struct({
  exit: Schema.Number,
  output: Schema.String,
});

export type BoxExecResult = typeof BoxExecResult.Type;

export const BoxServeBody = Schema.Struct({
  command: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  port: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  ),
  setup: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  cwd: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export type BoxServeBody = typeof BoxServeBody.Type;

export const BoxServeResult = Schema.Struct({
  ok: Schema.Boolean,
  detail: Schema.String,
  url: Schema.optional(Schema.String),
  server: Schema.optional(Server),
});

export type BoxServeResult = typeof BoxServeResult.Type;

export const BoxFetchBody = Schema.Struct({
  port: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  path: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(2000)),
  method: Schema.optional(Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"])),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optional(Schema.String.check(Schema.isMaxLength(256_000))),
});

export type BoxFetchBody = typeof BoxFetchBody.Type;

export const BoxFetchResult = Schema.Struct({
  status: Schema.Number,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
});

export type BoxFetchResult = typeof BoxFetchResult.Type;

export const SqlParam = Schema.Union([Schema.String, Schema.Number, Schema.Null]);

export const BoxSqlBody = Schema.Struct({
  sql: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
  params: Schema.optional(Schema.Array(SqlParam).check(Schema.isMaxLength(64))),
});

export type BoxSqlBody = typeof BoxSqlBody.Type;

export const BoxSqlResult = Schema.Struct({
  rows: Schema.Array(Schema.Record(Schema.String, Schema.MutableJson)),
  rowsRead: Schema.Number,
  rowsWritten: Schema.Number,
});

export type BoxSqlResult = typeof BoxSqlResult.Type;

export type BoxCall = {
  readonly name: string;
  readonly description: string;
  readonly input: Readonly<Record<string, Schema.MutableJson>>;
};

export type BoxCaller =
  | { readonly kind: "page" }
  | {
      readonly kind: "captain" | "session" | "subagent";
      readonly session: string;
      readonly repo: string;
    };

export const BoxCallBody = Schema.Struct({
  call: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(48)),
  input: Schema.optional(Schema.Record(Schema.String, Schema.MutableJson)),
});

export type BoxCallBody = typeof BoxCallBody.Type;

export const BoxEventNames = Schema.Array(BoxCallName).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(16),
);

export const BoxEvent = Schema.Struct({
  id: Schema.Number,
  event: BoxCallName,
  data: Schema.String,
});

export type BoxEvent = typeof BoxEvent.Type;

export const BoxFollower = Schema.Struct({
  session: Schema.String,
  events: Schema.Array(BoxCallName),
});

export type BoxFollower = typeof BoxFollower.Type;

export const BoxFollowers = Schema.Array(BoxFollower);

export const BoxLinuxExit = Schema.Struct({
  code: Schema.Number,
  kind: Schema.String,
  reason: Schema.String,
  at: Schema.Number,
});

export type BoxLinuxExit = typeof BoxLinuxExit.Type;

export const BoxLinuxFlush = Schema.Struct({
  outcome: Schema.Literals(["ok", "unconfirmed", "error", "skipped"]),
  at: Schema.Number,
  detail: Schema.optional(Schema.String),
});

export type BoxLinuxFlush = typeof BoxLinuxFlush.Type;

export const BoxLinuxStatus = Schema.Struct({
  generation: Schema.Number,
  instanceId: Schema.optional(Schema.String),
  bootedAt: Schema.optional(Schema.Number),
  lastExit: Schema.optional(BoxLinuxExit),
  lastFlush: Schema.optional(BoxLinuxFlush),
});

export type BoxLinuxStatus = typeof BoxLinuxStatus.Type;

export const BoxStatus = Schema.Struct({
  id: Schema.String,
  running: Schema.Boolean,
  servers: Schema.Array(Server),
  tables: Schema.Array(Schema.String),
  unsavedFilesLost: Schema.optional(Schema.Boolean),
  linux: Schema.optional(BoxLinuxStatus),
});

export type BoxStatus = typeof BoxStatus.Type;

export const BoxAppLink = Schema.Struct({ url: Schema.String, ready: Schema.Boolean });

export type BoxAppLink = typeof BoxAppLink.Type;

export const BoxPreviewStart = Schema.Struct({
  url: Schema.String,
  detail: Schema.optional(Schema.String),
  server: Schema.optional(Server),
});

export type BoxPreviewStart = typeof BoxPreviewStart.Type;
