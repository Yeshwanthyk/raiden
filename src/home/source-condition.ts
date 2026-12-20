import { Option, Predicate, Schema } from "effect";
import type { Automation } from "../protocol/automation.ts";

type Observation = { original: string; fingerprint: string };

type Condition = "baseline" | "quiet" | "deliver" | "disarm" | "unknown";

const Snapshot = Schema.Record(Schema.String, Schema.Unknown);

type Snapshot = typeof Snapshot.Type;

const parse = Schema.decodeUnknownOption(Schema.fromJsonString(Snapshot));

const fieldOf = (snapshot: Snapshot, field: string) => {
  let value: unknown = snapshot;

  for (const key of field.split(".")) {
    if (!key || !Predicate.isObject(value) || !Object.hasOwn(value, key)) {
      return undefined;
    }

    value = value[key];
  }

  return value;
};

const completeSubject = (snapshot: Snapshot) =>
  Object.hasOwn(snapshot, "complete") &&
  snapshot.complete === true &&
  !snapshot.partial &&
  !snapshot.truncated &&
  !snapshot.hasMore &&
  !snapshot.nextPageToken &&
  !snapshot.nextCursor &&
  !fieldOf(snapshot, "pageInfo.hasNextPage") &&
  !snapshot.stale &&
  snapshot.fresh !== false;

export const conditionOf: (
  rule: Automation,
  observed: Observation,
  baseline: string | null,
  now: number,
) => Condition = (rule, observed, baseline, now) => {
  const { when } = rule;
  const { original, fingerprint } = observed;

  if (!when || !fingerprint || !original.trim() || original.length > 48_000) {
    return "unknown";
  }

  const same = baseline === fingerprint;

  switch (when.condition ?? "changed") {
    case "changed":
      return baseline === null ? "baseline" : same ? "quiet" : "deliver";

    case "matches": {
      if (!when.field || when.equals === undefined) {
        return "unknown";
      }

      if (same) {
        return "quiet";
      }

      const data = parse(original);
      const value = Option.isSome(data) ? fieldOf(data.value, when.field) : undefined;

      return value === undefined ? "unknown" : value === when.equals ? "deliver" : "quiet";
    }

    case "unchanged": {
      const deadline = Date.parse(when.at ?? "");
      const data = parse(original);

      if (
        !Number.isFinite(deadline) ||
        !Number.isFinite(now) ||
        Option.isNone(data) ||
        !completeSubject(data.value)
      ) {
        return "unknown";
      }

      if (baseline === null) {
        const canArm = now < deadline;

        return canArm ? "baseline" : "unknown";
      }

      if (!same) {
        return "disarm";
      }

      return now < deadline ? "quiet" : "deliver";
    }
  }
};

type HistoryItem = { id: string; title: string };

type HistoryResult = {
  verdict: Condition;
  checkpoint: string;
  items: ReadonlyArray<HistoryItem>;
};

const HistoryItemSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  at: Schema.Number,
});

const HistoryPage = Schema.Struct({
  complete: Schema.Boolean,
  from: Schema.Number,
  through: Schema.Number,
  items: Schema.Array(HistoryItemSchema),
});

const parseHistory = Schema.decodeUnknownOption(HistoryPage);

const Checkpoint = Schema.Struct({
  through: Schema.Number,
  seen: Schema.Array(Schema.String),
});

const parseCheckpoint = Schema.decodeUnknownOption(Schema.fromJsonString(Checkpoint));

const label = Schema.is(Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(256)));

const completeHistory = (snapshot: Snapshot) =>
  completeSubject(snapshot) &&
  !snapshot.paged &&
  !snapshot.nextPage &&
  !fieldOf(snapshot, "pageInfo.nextCursor") &&
  !fieldOf(snapshot, "pageInfo.nextPageToken");

const checkpointOf = (through: number, seen: Iterable<string>) =>
  JSON.stringify({ through, seen: [...new Set(seen)].sort() });

export const historyOf: (
  rule: Automation,
  original: string,
  baseline: string | null,
  now: number,
) => HistoryResult = (rule, original, baseline, now) => {
  const keep = baseline ?? "";
  const unknown = () => ({ verdict: "unknown" as const, checkpoint: keep, items: [] });
  const when = rule.when;
  const require = when?.require;

  if ((require !== "each" && require !== "absence") || !Number.isFinite(now)) {
    return unknown();
  }

  const deadline = require === "absence" ? Date.parse(when?.at ?? "") : null;

  if (deadline !== null && !Number.isFinite(deadline)) {
    return unknown();
  }

  if (!original.trim() || original.length > 48_000) {
    return unknown();
  }

  const data = parse(original);

  if (Option.isNone(data) || !completeHistory(data.value)) {
    return unknown();
  }

  const page = parseHistory(data.value);

  if (Option.isNone(page)) {
    return unknown();
  }

  const { from, through, items } = page.value;
  const ids = new Set<string>();

  if (
    !Number.isFinite(from) ||
    !Number.isFinite(through) ||
    from > through ||
    through > now ||
    items.length > 100
  ) {
    return unknown();
  }

  for (const item of items) {
    if (
      !label(item.id) ||
      !label(item.title) ||
      !Number.isFinite(item.at) ||
      item.at < from ||
      item.at > through ||
      ids.has(item.id)
    ) {
      return unknown();
    }

    ids.add(item.id);
  }

  if (baseline === null) {
    if (require === "absence" && !(now < (deadline ?? 0))) {
      return unknown();
    }

    return {
      verdict: "baseline",
      checkpoint: checkpointOf(through, ids),
      items: [],
    };
  }

  const armed = parseCheckpoint(baseline);

  if (
    Option.isNone(armed) ||
    !Number.isFinite(armed.value.through) ||
    armed.value.seen.some((id) => !label(id))
  ) {
    return unknown();
  }

  const previous = armed.value.through;

  if (through < previous || from > previous) {
    return unknown();
  }

  const seen = new Set(armed.value.seen);
  const unseen = items.filter((item) => item.at >= previous && !seen.has(item.id));
  const checkpoint = checkpointOf(through, ids);

  if (require === "each") {
    return unseen.length
      ? {
          verdict: "deliver",
          checkpoint,
          items: unseen.map(({ id, title }) => ({ id, title })),
        }
      : { verdict: "quiet", checkpoint, items: [] };
  }

  if (unseen.length) {
    return { verdict: "disarm", checkpoint, items: [] };
  }

  return now >= (deadline ?? Infinity) && through >= (deadline ?? Infinity)
    ? { verdict: "deliver", checkpoint, items: [] }
    : { verdict: "quiet", checkpoint, items: [] };
};
