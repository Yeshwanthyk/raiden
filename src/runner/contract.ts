import { Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import type { Refusable } from "../core/edge.ts";
import { unkept } from "../session/root.ts";

export const PROTOCOL = 1;

export const HEARTBEAT_MS = 30_000;

export const CODE_TTL_MS = 10 * 60_000;

export const CHUNK_BYTES = 512 * 1024;

export const REVOKED = 4401;

export const REPLACED = 4409;

export const OUTDATED = 4426;

export const PING = '{"_tag":"ping"}';

export const PONG = '{"_tag":"pong"}';

export const runnerTag = (name: string) => `runner:${name}`;

export const runnerOf = (tags: ReadonlyArray<string>) =>
  tags.find((tag) => tag.startsWith("runner:"))?.slice("runner:".length);

export const bearer = (request: Request) => {
  const header = request.headers.get("Authorization");

  return header?.startsWith("Bearer ") === true ? header.slice("Bearer ".length) : undefined;
};

export const RunnerName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u));

export type RunnerName = typeof RunnerName.Type;

export const PairCode = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u));

export const Token = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const relative = (path: string) =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.includes("\0") &&
  !path.includes("\\") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

export const kept = (path: string) =>
  !path.split("/").some((part) => part === ".git" || unkept(part));

export const FilePath = Schema.String.check(
  Schema.makeFilter((path: string) => relative(path), { expected: "a relative path" }),
  Schema.isMaxLength(1024),
);

const Dir = Schema.String.check(
  Schema.makeFilter((path: string) => path === "" || relative(path), {
    expected: "a relative directory",
  }),
);

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Mode = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0o777 }));

const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const FileEntry = Schema.Struct({ path: FilePath, hash: Hash, mode: Mode });

export type FileEntry = typeof FileEntry.Type;

export const FilePart = Schema.Struct({
  path: FilePath,
  mode: Mode,
  data: Schema.String,
  done: Schema.Boolean,
});

export type FilePart = typeof FilePart.Type;

export function* partsOf(path: string, mode: number, bytes: Uint8Array) {
  let at = 0;

  do {
    const data = Base64.encode(bytes.subarray(at, at + CHUNK_BYTES));
    at += CHUNK_BYTES;
    yield { path, mode, data, done: at >= bytes.length } satisfies FilePart;
  } while (at < bytes.length);
}

export type Incoming = { readonly mode: number; readonly chunks: Array<Uint8Array>; done: boolean };

export const takeParts = (files: Map<string, Incoming>, parts: ReadonlyArray<FilePart>) => {
  for (const part of parts) {
    const decoded = Base64.decode(part.data);
    const file = files.get(part.path) ?? { mode: part.mode, chunks: [], done: false };

    if (Result.isFailure(decoded) || file.done || file.mode !== part.mode || !kept(part.path)) {
      return false;
    }

    file.chunks.push(decoded.success);
    file.done = part.done;
    files.set(part.path, file);
  }

  return true;
};

const SessionId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u));

const ExecId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

const exec = {
  id: ExecId,
  session: SessionId,
  command: Schema.String,
  cwd: Dir,
  timeoutMs: Count,
  manifest: Schema.Array(FileEntry),
};

const files = { id: ExecId, files: Schema.Array(FilePart), last: Schema.Boolean };

const need = { id: ExecId, paths: Schema.Array(FilePath) };

const output = { id: ExecId, stream: Schema.Literals(["stdout", "stderr"]), chunk: Schema.String };

const changed = { id: ExecId, files: Schema.Array(FilePart) };

const exit = {
  id: ExecId,
  code: Schema.Int,
  changed: Schema.Array(FilePath),
  deleted: Schema.Array(FilePath),
};

const refused = { id: ExecId, reason: Schema.String };

export const Hello = Schema.Struct({
  protocol: Schema.Int,
  version: Schema.String,
  os: Schema.String,
  arch: Schema.String,
  tools: Schema.Array(Schema.String),
});

export type Hello = typeof Hello.Type;

export const Down = Schema.TaggedUnion({
  exec,
  files,
  kill: { id: ExecId },
  pong: {},
  revoked: { reason: Schema.String },
});

export type Down = typeof Down.Type;

export type ExecFrame = typeof Down.cases.exec.Type;

export const Up = Schema.TaggedUnion({
  hello: Hello.fields,
  ping: {},
  need,
  output,
  changed,
  exit,
  refused,
});

export type Up = typeof Up.Type;

export const Relay = Schema.TaggedUnion({
  need,
  output,
  changed,
  exit,
  refused,
  lost: { id: ExecId, reason: Schema.String },
});

export type Relay = typeof Relay.Type;

export const downOf = Schema.decodeUnknownOption(Schema.fromJsonString(Down));

export const upOf = Schema.decodeUnknownOption(Schema.fromJsonString(Up));

export const relayOf = Schema.decodeUnknownOption(Schema.fromJsonString(Relay));

export const RunnerView = Schema.Struct({
  name: RunnerName,
  os: Schema.NullOr(Schema.String),
  arch: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  tools: Schema.Array(Schema.String),
  pairedAt: Schema.Number,
  lastSeen: Schema.NullOr(Schema.Number),
  online: Schema.Boolean,
});

export type RunnerView = typeof RunnerView.Type;

export const RunnerList = Schema.Struct({ runners: Schema.Array(RunnerView) });

export const NewCode = Schema.Struct({ code: PairCode, expiresAt: Schema.Number });

export type NewCode = typeof NewCode.Type;

export const PairBody = Schema.Struct({ code: PairCode, name: RunnerName });

export const Paired = Schema.Struct({ name: RunnerName, token: Token });

export class CodeRefused
  extends Schema.TaggedError<CodeRefused>()("CodeRefused", {})
  implements Refusable
{
  get refusal() {
    return {
      status: 401,
      message: "That code is wrong, used or expired. Make a new one in raiden's Settings.",
    } as const;
  }
}

export class BadPair extends Schema.TaggedError<BadPair>()("BadPair", {}) implements Refusable {
  get refusal() {
    return {
      status: 400,
      message:
        'The body must be {"code", "name"}; a name is lowercase letters, digits and dashes, up to 32.',
    } as const;
  }
}

export class Unauthorized
  extends Schema.TaggedError<Unauthorized>()("Unauthorized", {})
  implements Refusable
{
  get refusal() {
    return { status: 401, message: "This runner is not paired, or it was revoked." } as const;
  }
}

export class UpgradeRequired
  extends Schema.TaggedError<UpgradeRequired>()("UpgradeRequired", {})
  implements Refusable
{
  get refusal() {
    return { status: 426, message: "Connect as a WebSocket." } as const;
  }
}

export class NoRunner
  extends Schema.TaggedError<NoRunner>()("NoRunner", { name: Schema.String })
  implements Refusable
{
  get refusal() {
    return { status: 404, message: `No runner named ${this.name}.` } as const;
  }
}

export const refuse = (error: Refusable) =>
  Response.json(
    { error: { _tag: error._tag, message: error.refusal.message } },
    { status: error.refusal.status },
  );
