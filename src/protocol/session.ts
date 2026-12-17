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

export const PrFile = Schema.Struct({
  filename: Schema.String,
  previous_filename: Schema.optionalKey(Schema.String),
  status: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  patch: Schema.optionalKey(Schema.String),
});

export type PrFile = typeof PrFile.Type;

export const PrFiles = Schema.Struct({
  files: Schema.Array(PrFile),
  total: Schema.Int,
  next: Schema.NullOr(Schema.Int),
});

export type PrFiles = typeof PrFiles.Type;

export const Server = Schema.Struct({
  port: Schema.Number,
  command: Schema.String,
  state: Schema.Literals(["starting", "serving", "stopped"]),
  tail: Schema.Array(Schema.String),
});

export const SETUP = "setup";

export const Setup = Schema.Struct({
  at: Schema.Number,
  ms: Schema.Number,
  code: Schema.NullOr(Schema.Number),
  reason: Schema.String,
  tail: Schema.Array(Schema.String),
});

export type Setup = typeof Setup.Type;

export const SandboxStatus = Schema.Struct({
  running: Schema.Boolean,
  servers: Schema.Array(Server),
  setup: Schema.optionalKey(Schema.NullOr(Setup)),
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
  checkoutTimings: Schema.optionalKey(
    Schema.Struct({
      lastExit: Schema.NullOr(Schema.Struct({ exec: Schema.String, at: Schema.Number })),
      lastSave: Schema.NullOr(Schema.Struct({ at: Schema.Number, bundleBytes: Schema.Number })),
      lastClone: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            at: Schema.Number,
            ms: Schema.Number,
            mode: Schema.Literals(["lazy", "sparse", "full"]),
            paths: Schema.Number,
          }),
        ),
      ),
      lastWake: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            at: Schema.Number,
            ms: Schema.Number,
            sparse: Schema.Boolean,
          }),
        ),
      ),
    }),
  ),
});

export type SessionDebug = typeof SessionDebug.Type;

export const PrState = Schema.Literals(["open", "draft", "merged", "closed"]);

export const Mergeable = Schema.Literals(["mergeable", "conflicting", "unknown"]);

export const ChecksRollup = Schema.Literals(["success", "pending", "failure", "none"]);

export const PrCheck = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
});

export type PrCheck = typeof PrCheck.Type;

export const PrThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  author: Schema.String,
  body: Schema.String,
  url: Schema.String,
});

export type PrThread = typeof PrThread.Type;

export const PrPerson = Schema.Struct({
  login: Schema.String,
  avatar: Schema.NullOr(Schema.String),
});

export type PrPerson = typeof PrPerson.Type;

export const PrCommit = Schema.Struct({
  sha: Schema.String,
  title: Schema.String,
  author: Schema.String,
  url: Schema.String,
  at: Schema.String,
});

export type PrCommit = typeof PrCommit.Type;

export const PrVerdict = Schema.Literals([
  "requested",
  "pending",
  "commented",
  "approved",
  "changes_requested",
  "dismissed",
]);

export const PrReviewer = Schema.Struct({ ...PrPerson.fields, verdict: PrVerdict });

export type PrReviewer = typeof PrReviewer.Type;

export const PrComment = Schema.Struct({
  id: Schema.String,
  author: PrPerson,
  body: Schema.String,
  url: Schema.String,
  at: Schema.String,
  verdict: Schema.NullOr(PrVerdict),
});

export type PrComment = typeof PrComment.Type;

export const PrAsset = Schema.Struct({ id: Schema.String, url: Schema.String });

export type PrAsset = typeof PrAsset.Type;

export const PrStatus = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  title: Schema.String,
  body: Schema.String,
  author: PrPerson,
  state: PrState,
  base: Schema.String,
  head: Schema.String,
  headSha: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  files: Schema.Number,
  labels: Schema.Array(Schema.String),
  reviewers: Schema.Array(PrReviewer),
  commits: Schema.Array(PrCommit),
  commitCount: Schema.Number,
  comments: Schema.Array(PrComment),
  assets: Schema.Array(PrAsset),
  mergeable: Mergeable,
  mergeStateStatus: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  checks: Schema.Array(PrCheck),
  checksRollup: ChecksRollup,
  threads: Schema.Array(PrThread),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
});

export type PrStatus = typeof PrStatus.Type;

export const PrAnswer = Schema.Struct({
  pr: Schema.NullOr(PrStatus),
  note: Schema.optional(Schema.String),
});

export type PrAnswer = typeof PrAnswer.Type;

export const PrEntry = Schema.TaggedUnion({
  available: { number: Schema.Number, url: Schema.String, pr: PrStatus },
  unavailable: { number: Schema.Number, url: Schema.String, detail: Schema.String },
});

export type PrEntry = typeof PrEntry.Type;

export const PrList = Schema.Struct({
  latest: Schema.NullOr(Schema.Number),
  entries: Schema.Array(PrEntry),
});

export type PrList = typeof PrList.Type;

export const AttachPlace = Schema.Literals(["comment", "body"]);

export const MAX_ATTACH_FILES = 10;

export const MAX_ATTACH_COMMENT = 10_000;

export const AttachRequest = Schema.Struct({
  files: Schema.Array(FileId).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_ATTACH_FILES)),
  comment: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_ATTACH_COMMENT))),
  place: Schema.optional(AttachPlace),
});

export type AttachRequest = typeof AttachRequest.Type;

export const PrAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["link", "unlink"]),
    number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 })),
  }),
  Schema.Struct({ action: Schema.Literal("attach"), ...AttachRequest.fields }),
]);

export type PrAction = typeof PrAction.Type;

const Item = Schema.Int.check(Schema.isGreaterThan(0));

export const HandedBack = Schema.Struct({
  text: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["image", "screenshot", "video"]),
      file: FileId,
      type: Schema.String,
      name: Schema.String,
    }),
  ),
});

export type HandedBack = typeof HandedBack.Type;

export const Stopped = Schema.Struct({ ok: Schema.Boolean, back: Schema.Array(HandedBack) });

export type Stopped = typeof Stopped.Type;

export const QueueChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("mode"),
    id: Item,
    mode: Schema.Literals(["steer", "followUp"]),
  }),
  Schema.Struct({ action: Schema.Literal("move"), id: Item, before: Schema.NullOr(Item) }),
  Schema.Struct({ action: Schema.Literal("remove"), id: Item }),
]);

export type QueueChange = typeof QueueChange.Type;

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
