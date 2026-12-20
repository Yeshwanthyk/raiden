import { Option, Schema } from "effect";
import { sha256 } from "../core/sha256.ts";
import { objectArgs } from "../protocol/feed.ts";
import type { FeedSource } from "../protocol/feed.ts";

const pageOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(Schema.Record(Schema.String, Schema.Json)).check(Schema.isMaxLength(100)),
      nextCursor: Schema.optionalKey(
        Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))),
      ),
      complete: Schema.optionalKey(Schema.Boolean),
      stale: Schema.optionalKey(Schema.Boolean),
      partial: Schema.optionalKey(Schema.Boolean),
      truncated: Schema.optionalKey(Schema.Boolean),
      hasMore: Schema.optionalKey(Schema.Boolean),
    }),
  ),
);

const previousOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const label = Schema.is(Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(256)));

export const collectionChanges = async (
  source: FeedSource,
  baseline: string | null,
  read: (source: FeedSource) => Promise<{ original: string }>,
) => {
  const args = objectArgs(source.args);

  if (Option.isNone(args) || Object.hasOwn(args.value, "cursor")) {
    throw new Error("Start a collection on its first page.");
  }

  const previous = baseline === null ? null : previousOf(baseline);
  const subjects = new Map<string, string>();
  const cursors = new Set<string>();
  const changes: Array<{ key: string; title: string }> = [];
  let request = source;

  for (let index = 0; index < 8; index++) {
    const page = pageOf((await read(request)).original);

    if (page.partial || page.stale || page.truncated) {
      throw new Error("Incomplete collection.");
    }

    for (const item of page.items) {
      if (!label(item.id) || !label(item.title) || subjects.size >= 100) {
        throw new Error("Expected up to 100 identified items.");
      }

      const key = await sha256(item.id);

      if (subjects.has(key)) {
        throw new Error("Ambiguous subject.");
      }

      const fingerprint = await sha256(JSON.stringify(item));
      subjects.set(key, fingerprint);

      if (previous && previous[key] !== fingerprint) {
        changes.push({ key, title: item.title });
      }
    }

    if (!page.nextCursor) {
      if (page.complete !== true || page.hasMore) {
        throw new Error("Incomplete collection.");
      }

      return { checkpoint: JSON.stringify(Object.fromEntries(subjects)), changes };
    }

    if (cursors.has(page.nextCursor)) {
      throw new Error("Repeated cursor.");
    }

    cursors.add(page.nextCursor);
    request = { ...source, args: JSON.stringify({ ...args.value, cursor: page.nextCursor }) };
  }

  throw new Error("Collection exceeds eight pages.");
};
