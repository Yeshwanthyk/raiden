import { Schema } from "effect";
import { ModelChoice, offered, unmatched } from "../providers/contract.ts";
import { Ui } from "../session/state.ts";
import { BoxRow } from "./box.ts";
import { Repo } from "./repo.ts";
import { SubmitBody } from "./session.ts";
import { RunnerName } from "../runner/contract.ts";

export const SessionId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u));

export const SessionKind = Schema.Literals(["session", "captain", "subagent"]);

export type SessionKind = typeof SessionKind.Type;

const PORTRAIT_SLOTS = [
  "cyan",
  "amber",
  "emerald",
  "valkyrie",
  "blaze",
  "kitsune",
  "owl",
  "wolf",
  "panther",
  "ronin",
  "tiger",
  "falcon",
  null,
  "witch",
  "panda",
  "mecha",
] as const;

export const PORTRAITS = PORTRAIT_SLOTS.filter((portrait) => portrait !== null);

export const portraitAt = (hash: number) => PORTRAIT_SLOTS[hash % PORTRAIT_SLOTS.length] ?? "amber";

export const Avatar = Schema.Literals(PORTRAITS);

const Title = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(80));

export const SessionIdentity = Schema.Struct({
  title: Schema.optional(Title),
  avatar: Schema.optional(Schema.NullOr(Avatar)),
});

const DefaultModel = ModelChoice.check(
  Schema.makeFilter(
    (choice) => offered(choice.provider, choice.model) && unmatched(choice) === undefined,
    { expected: "an offered model at an effort it takes" },
  ),
);

export const Preferences = Schema.Struct({
  captain: DefaultModel,
  thread: DefaultModel,
  subagent: Schema.optional(DefaultModel),
});

export const Spend = Schema.Struct({
  dollars: Schema.Number,
  tokens: Schema.Number,
  estimated: Schema.Boolean,
});

export type Spend = typeof Spend.Type;

export const Row = Schema.Struct({
  id: Schema.String,
  repo: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  title: Schema.NullOr(Schema.String),
  activity: Schema.optional(Schema.NullOr(Schema.String)),
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  avatar: Schema.optional(Schema.NullOr(Avatar)),
  spend: Schema.optional(Schema.NullOr(Spend)),
  rev: Schema.Number,
  ui: Ui,
  updated: Schema.Number,
  parent: Schema.optional(Schema.NullOr(Schema.String)),
  kind: Schema.optional(SessionKind),
  settled: Schema.optional(Schema.Boolean),
  forkedFrom: Schema.optional(Schema.NullOr(Schema.String)),
  runner: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Row = typeof Row.Type;

export const Listing = Schema.Struct({
  reviews: Schema.optionalKey(Schema.Int),
  projects: Schema.Array(Schema.String),
  sessions: Schema.Array(Row),
  boxes: Schema.optional(Schema.Array(BoxRow)),
});

export type Listing = typeof Listing.Type;

export const ListFrame = Schema.TaggedUnion({
  row: { row: Row },
  removed: { id: Schema.String },
  box: { box: BoxRow },
  boxRemoved: { id: Schema.String },
  desk: { reviews: Schema.optionalKey(Schema.Int) },
  mcp: {},
});

export type ListFrame = typeof ListFrame.Type;

export const CreateSession = Schema.Struct({
  id: SessionId,
  repo: Schema.optionalKey(Schema.NullOr(Repo)),
  text: SubmitBody.fields.text.check(Schema.isNonEmpty()),
  files: SubmitBody.fields.files,
  kind: Schema.optional(Schema.Literals(["session", "captain"])),
  title: Schema.optional(Title),
  parent: Schema.optional(Schema.NullOr(SessionId)),
  model: Schema.optional(ModelChoice),
  runner: Schema.optional(Schema.NullOr(RunnerName)),
});

export const ForkSession = Schema.Struct({
  id: SessionId,
  from: SessionId,
  at: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
});

export type ForkSession = typeof ForkSession.Type;

export const homeApi = {
  optmem: ["/api/optmem", "GET"],
  editOptmem: ["/api/optmem", "POST"],
  vault: ["/api/vault", "GET"],
  storeGithub: ["/api/vault/github", "PUT"],
  repos: ["/api/repos", "GET"],
  models: ["/api/models", "GET"],
  beginChatgpt: ["/api/models/chatgpt", "POST"],
  forgetChatgpt: ["/api/models/chatgpt", "DELETE"],
  skills: ["/api/skills", "GET"],
  syncSkills: ["/api/skills/sync", "POST"],
  instructions: ["/api/instructions", "GET"],
  saveInstructions: ["/api/instructions", "PUT"],
  sessions: ["/api/sessions", "GET"],
  create: ["/api/sessions", "POST"],
  fork: ["/api/sessions/fork", "POST"],
  automation: ["/api/automations", "POST"],
  feed: ["/api/desk/feed", "GET"],
  review: ["/api/desk/feed", "POST"],
  feedOriginal: ["/api/desk/original", "POST"],
  feedTools: ["/api/desk/tools", "GET"],
  desk: ["/api/desk", "GET"],
  feedback: ["/api/desk/feedback", "POST"],
  snooze: ["/api/desk/snooze", "POST"],
  dismiss: ["/api/desk/dismiss", "POST"],
  preferences: ["/api/preferences", "GET"],
  savePreferences: ["/api/preferences", "PUT"],
  boxes: ["/api/boxes", "GET"],
  createBox: ["/api/boxes", "POST"],
} as const;

export const Created = Schema.Struct({ id: Schema.String, accepted: Schema.Boolean });

export const Deleted = Schema.Struct({ id: Schema.String, removed: Schema.Array(Schema.String) });

export type Deleted = typeof Deleted.Type;

export const Refused = Schema.Struct({
  error: Schema.Struct({
    _tag: Schema.Literals(["NoKey", "BadBody", "Conflict", "Unforkable", "Busy"]),
    message: Schema.String,
  }),
});

export type Refused = typeof Refused.Type;

export const GithubStatus = Schema.Literals(["missing", "active", "refused"]);

export const VaultStatus = Schema.Struct({ github: GithubStatus });

export const RepoPage = Schema.Struct({
  repos: Schema.Array(Repo),
  nextPage: Schema.NullOr(Schema.Number),
});

export type RepoPage = typeof RepoPage.Type;

export const PageQuery = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 100 }),
);

export const SECRETS_SCAN = "/api/dev/secrets-scan";

export const ScanBody = Schema.Struct({ sources: Schema.Record(Schema.String, Schema.String) });

export const ScanAnswer = Schema.Struct({
  stored: Schema.Number,
  found: Schema.Array(Schema.String),
});

export type ScanAnswer = typeof ScanAnswer.Type;

export const VaultBody = Schema.Struct({
  token: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(255)),
});
