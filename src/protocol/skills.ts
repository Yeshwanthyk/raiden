import { Schema } from "effect";
import { Repo } from "./repo.ts";

export const REPO_SETUP = "repo-setup";
export const AUTOMATIONS = "automations";

export const INSTRUCTIONS_BYTES = 32 * 1024;

export const DEFAULT_SOURCE = {
  repo: "Yeshwanthyk/agent-skills",
  branch: "main",
  folder: "skills/",
} as const;

const SEGMENT = String.raw`(?!\.\.?(?:/|$))[A-Za-z0-9._-]+`;

export const Branch = Schema.String.check(
  Schema.isPattern(new RegExp(`^${SEGMENT}(?:/${SEGMENT})*$`, "u")),
  Schema.isMaxLength(200),
);

export const Folder = Schema.String.check(
  Schema.isPattern(new RegExp(`^/?(?:${SEGMENT}(?:/${SEGMENT})*/?)?$`, "u")),
  Schema.isMaxLength(200),
);

export const SkillSource = Schema.Struct({ repo: Repo, branch: Branch, folder: Folder });

export type SkillSource = typeof SkillSource.Type;

export const SkillEntry = Schema.Struct({ name: Schema.String, description: Schema.String });

export type SkillEntry = typeof SkillEntry.Type;

export const SkillsStatus = Schema.Struct({
  source: SkillSource,
  sha: Schema.NullOr(Schema.String),
  syncedAt: Schema.NullOr(Schema.Number),
  skills: Schema.Array(SkillEntry),
  skipped: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.Struct({ message: Schema.String, at: Schema.Number })),
  syncing: Schema.Boolean,
});

export type SkillsStatus = typeof SkillsStatus.Type;

const utf8 = new TextEncoder();

export const Instructions = Schema.Struct({
  text: Schema.String.check(
    Schema.makeFilter(
      (text: string) =>
        utf8.encode(text).length <= INSTRUCTIONS_BYTES ||
        `Instructions may be at most ${INSTRUCTIONS_BYTES / 1024} KiB.`,
    ),
  ),
});

export type Instructions = typeof Instructions.Type;

export const BundleFile = Schema.Struct({
  path: Schema.String,
  mode: Schema.Number,
  data: Schema.String,
});

export const Bundle = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  sha: Schema.String,
  files: Schema.Array(BundleFile),
});

export type Bundle = typeof Bundle.Type;
