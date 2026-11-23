import { Effect, Option, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { DEFAULT_SOURCE, SkillEntry, SkillSource } from "../protocol/skills.ts";
import type { Bundle, SkillsStatus } from "../protocol/skills.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { Collected } from "../skills/collect.ts";
import { headSha, readSkills, SyncRefused, tarball } from "../skills/source.ts";

export const SKILLS_ROOT = "skills/";

const liveOf = Schema.decodeUnknownOption(
  Schema.Struct({
    ...SkillSource.fields,
    sha: Schema.String,
    prefix: Schema.String,
    synced_at: Schema.Number,
    skipped: Schema.fromJsonString(Schema.Array(Schema.String)),
  }),
);

const failureOf = Schema.decodeUnknownOption(
  Schema.Struct({ message: Schema.String, at: Schema.Number }),
);

const entryOf = Schema.decodeUnknownOption(SkillEntry);

const instructionsOf = Schema.decodeUnknownOption(Schema.Struct({ text: Schema.String }));

export type Live = { readonly prefix: string; readonly skills: ReadonlyArray<SkillEntry> };

export type Swap = {
  readonly source: SkillSource;
  readonly sha: string;
  readonly prefix: string;
  readonly skills: ReadonlyArray<SkillEntry>;
  readonly skipped: ReadonlyArray<string>;
  readonly at: number;
};

export const openSkills = (storage: DurableObjectStorage) => {
  const sql = storage.sql;

  sql.exec(
    "CREATE TABLE IF NOT EXISTS skills_live (slot INTEGER PRIMARY KEY CHECK (slot = 0), repo TEXT NOT NULL, branch TEXT NOT NULL, folder TEXT NOT NULL, sha TEXT NOT NULL, prefix TEXT NOT NULL, synced_at INTEGER NOT NULL, skipped TEXT NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS skills_index (name TEXT PRIMARY KEY, description TEXT NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS skills_failure (slot INTEGER PRIMARY KEY CHECK (slot = 0), message TEXT NOT NULL, at INTEGER NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS instructions (slot INTEGER PRIMARY KEY CHECK (slot = 0), text TEXT NOT NULL, updated INTEGER NOT NULL)",
  );

  const live = () =>
    sql
      .exec("SELECT * FROM skills_live WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(liveOf(raw)))[0];

  const index = () =>
    sql
      .exec("SELECT name, description FROM skills_index ORDER BY name")
      .toArray()
      .flatMap((raw) => Option.toArray(entryOf(raw)));

  const failure = () =>
    sql
      .exec("SELECT message, at FROM skills_failure WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(failureOf(raw)))[0];

  return {
    live: () => {
      const current = live();

      return current === undefined
        ? null
        : ({ prefix: current.prefix, skills: index() } satisfies Live);
    },
    status: (syncing: boolean) => {
      const current = live();

      return {
        source:
          current === undefined
            ? DEFAULT_SOURCE
            : { repo: current.repo, branch: current.branch, folder: current.folder },
        sha: current?.sha ?? null,
        syncedAt: current?.synced_at ?? null,
        skills: index(),
        skipped: current?.skipped ?? [],
        error: failure() ?? null,
        syncing,
      } satisfies SkillsStatus;
    },
    swap: (next: Swap) => {
      storage.transactionSync(() => {
        sql.exec("DELETE FROM skills_index");

        for (const skill of next.skills) {
          sql.exec(
            "INSERT INTO skills_index (name, description) VALUES (?, ?)",
            skill.name,
            skill.description,
          );
        }

        sql.exec(
          "INSERT OR REPLACE INTO skills_live (slot, repo, branch, folder, sha, prefix, synced_at, skipped) VALUES (0, ?, ?, ?, ?, ?, ?, ?)",
          next.source.repo,
          next.source.branch,
          next.source.folder,
          next.sha,
          next.prefix,
          next.at,
          JSON.stringify(next.skipped),
        );
        sql.exec("DELETE FROM skills_failure");
      });
    },
    fail: (message: string, at: number) => {
      sql.exec(
        "INSERT OR REPLACE INTO skills_failure (slot, message, at) VALUES (0, ?, ?)",
        message,
        at,
      );
    },
    instructions: () =>
      sql
        .exec("SELECT text FROM instructions WHERE slot = 0")
        .toArray()
        .flatMap((raw) => Option.toArray(instructionsOf(raw)))[0]?.text ?? "",
    setInstructions: (text: string) => {
      sql.exec(
        "INSERT OR REPLACE INTO instructions (slot, text, updated) VALUES (0, ?, ?)",
        text,
        Date.now(),
      );
    },
  };
};

export type SkillStore = ReturnType<typeof openSkills>;

const hex = async (text: string) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const bundleKey = (prefix: string, name: string) => `${prefix}${name}.json`;

const bundleOf = (skill: Collected, sha: string) =>
  ({
    name: skill.name,
    description: skill.description,
    sha,
    files: skill.files.map((file) => ({
      path: file.path,
      mode: file.mode,
      data: Base64.encode(file.bytes),
    })),
  }) satisfies Bundle;

const r2 = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: () => new SyncRefused({ message: "R2 refused the skill files.", status: 502 }),
  });

export const prune = async (bucket: R2Bucket, keep: ReadonlySet<string>) => {
  const listed = await bucket.list({ prefix: SKILLS_ROOT, delimiter: "/" });

  for (const prefix of listed.delimitedPrefixes.filter((found) => !keep.has(found))) {
    const objects = await bucket.list({ prefix });

    await bucket.delete(objects.objects.map((object) => object.key));
  }
};

export const syncSkills = (
  fetch: Fetch,
  bucket: R2Bucket,
  store: SkillStore,
  source: SkillSource,
  token: string | null,
) =>
  Effect.gen(function* () {
    const sha = yield* headSha(fetch, source.repo, source.branch, token);

    const body = yield* tarball(fetch, source.repo, sha, token);

    const collected = yield* readSkills(body, source.folder);

    if (collected.skills.length === 0) {
      return yield* new SyncRefused({
        message: `${source.repo}/${source.folder} has no skills: each is a folder holding a SKILL.md with a description.`,
        status: 422,
      });
    }

    const digest = yield* Effect.promise(async () =>
      hex(JSON.stringify([source.repo, source.folder])),
    );

    const prefix = `${SKILLS_ROOT}${sha}-${digest.slice(0, 12)}/`;

    for (const skill of collected.skills) {
      yield* r2(async () =>
        bucket.put(bundleKey(prefix, skill.name), JSON.stringify(bundleOf(skill, sha)), {
          httpMetadata: { contentType: "application/json" },
        }),
      );
    }

    const before = store.live()?.prefix;

    store.swap({
      source,
      sha,
      prefix,
      skills: collected.skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
      })),
      skipped: collected.skipped,
      at: Date.now(),
    });

    yield* Effect.promise(async () =>
      prune(bucket, new Set([prefix, ...(before === undefined ? [] : [before])])).catch(
        () => undefined,
      ),
    );

    return store.status(false);
  });
