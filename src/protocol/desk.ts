import { Schema } from "effect";
import { MAX_FILES } from "../files/media.ts";
import { isWorking, Ui } from "../session/state.ts";
import type { Row } from "./home.ts";
import { SessionId } from "./home.ts";
import type { Rows } from "./list.ts";
import { FileId, SubmitBody } from "./session.ts";
import { HtmlSource } from "./html.ts";
import { VisualRev, VisualSource } from "./visual.ts";

export const BRIEF_TITLE_CHARS = 80;

export const BRIEF_CHARS = 4000;

export const BRIEF_ACTION_CHARS = 80;

export const BRIEF_ACTION_DETAIL_CHARS = 120;

export const MOST_BRIEF_ACTIONS = 4;

export const NOTE_CHARS = 500;

export const CALL_CHARS = 256;

const said = (chars: number) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(chars));

export const REVIEW_TONES = ["review", "risk"] as const;

export const UPDATE_TONES = ["progress", "done"] as const;

export const BriefTone = Schema.Literals([...UPDATE_TONES, ...REVIEW_TONES]);

export type BriefTone = typeof BriefTone.Type;

export const BriefAction = Schema.Struct({
  label: said(BRIEF_ACTION_CHARS),
  detail: Schema.optionalKey(said(BRIEF_ACTION_DETAIL_CHARS)),
  reply: Schema.optionalKey(said(NOTE_CHARS)).annotate({
    description: "Exact instruction sent back to this chat when tapped; defaults to label.",
  }),
});

export type BriefAction = typeof BriefAction.Type;

const Briefed = {
  title: said(BRIEF_TITLE_CHARS),
  body: said(BRIEF_CHARS),
  tone: Schema.optionalKey(BriefTone),
  files: Schema.optionalKey(Schema.Array(FileId).check(Schema.isMaxLength(MAX_FILES))),
  actions: Schema.optionalKey(
    Schema.Array(BriefAction).check(Schema.isMaxLength(MOST_BRIEF_ACTIONS)),
  ),
};

export const BriefArgs = Schema.Struct({
  ...Briefed,
  visual: Schema.optionalKey(VisualSource),
  html: Schema.optionalKey(HtmlSource),
});

export type BriefArgs = typeof BriefArgs.Type;

export const Posted = Schema.Struct({
  ...Briefed,
  visual: Schema.optionalKey(VisualRev),
  html: Schema.optionalKey(VisualRev),
});

export type Posted = typeof Posted.Type;

export const TRACK_TITLE_CHARS = 80;

export const STEP_CHARS = 120;

export const MOST_STEPS = 8;

export const OPEN_TRACKS = 6;

export const TRACK_SHOWN_MS = 24 * 60 * 60 * 1000;

export const TrackStatus = Schema.Literals(["working", "done", "failed"]);

export type TrackStatus = typeof TrackStatus.Type;

export const StepState = Schema.Literals(["done", "now", "todo", "skipped"]);

export type StepState = typeof StepState.Type;

export const Step = Schema.Struct({ label: said(STEP_CHARS), state: StepState });

export type Step = typeof Step.Type;

export const TrackKey = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/u));

const TrackFields = {
  key: TrackKey,
  title: said(TRACK_TITLE_CHARS),
  status: Schema.optionalKey(TrackStatus),
  steps: Schema.optionalKey(Schema.Array(Step).check(Schema.isMaxLength(MOST_STEPS))),
  note: Schema.optionalKey(said(NOTE_CHARS)),
};

export const TrackArgs = Schema.Struct({
  ...TrackFields,
  visual: Schema.optionalKey(VisualSource),
});

export type TrackArgs = typeof TrackArgs.Type;

export const TrackPosted = Schema.Struct({
  ...TrackFields,
  visual: Schema.optionalKey(VisualRev),
  rev: VisualRev,
});

export type TrackPosted = typeof TrackPosted.Type;

export const Track = Schema.Struct({
  id: Schema.String,
  session: Schema.String,
  key: Schema.String,
  title: Schema.String,
  status: TrackStatus,
  steps: Schema.Array(Step),
  note: Schema.NullOr(Schema.String),
  visual: Schema.NullOr(Schema.Number),
  at: Schema.Number,
  dismissed: Schema.Boolean,
});

export type Track = typeof Track.Type;

export const Tracked = Schema.Literals(["tracked", "older", "full", "gone", "failed"]);

export type Tracked = typeof Tracked.Type;

export const Brief = Schema.Struct({
  id: Schema.String,
  session: Schema.String,
  title: Schema.String,
  body: Schema.String,
  tone: BriefTone,
  files: Schema.Array(Schema.String),
  actions: Schema.Array(BriefAction),
  visual: Schema.NullOr(Schema.Number),
  html: Schema.NullOr(Schema.Number),
  at: Schema.Number,
  dismissed: Schema.Boolean,
});

export type Brief = typeof Brief.Type;

export const needsReview = ({ tone }: Brief) => REVIEW_TONES.some((value) => value === tone);

export const AnsweredBy = Schema.Literals(["desk", "chat", "captain"]);

export type AnsweredBy = typeof AnsweredBy.Type;

export const Verdict = Schema.Literals(["useful", "noise"]);

export type Verdict = typeof Verdict.Type;

export const DeskEventKind = Schema.Literals([
  "asked",
  "answered",
  "stale",
  "withdrawn",
  "brief",
  "track",
  "dismissed",
  "feedback",
]);

export type DeskEventKind = typeof DeskEventKind.Type;

export const DeskEvent = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  session: Schema.String,
  call: Schema.String,
  kind: DeskEventKind,
  by: Schema.NullOr(AnsweredBy),
  verdict: Schema.NullOr(Verdict),
  text: Schema.NullOr(Schema.String),
});

export type DeskEvent = typeof DeskEvent.Type;

export const DeskView = Schema.Struct({
  briefs: Schema.Array(Brief),
  tracks: Schema.Array(Track),
  events: Schema.Array(DeskEvent),
  snoozed: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, until: Schema.Number })),
  ),
  resurfaced: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type DeskView = typeof DeskView.Type;

export const Call = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(CALL_CHARS));

export const AnswerBody = Schema.Struct({
  call: Call,
  text: SubmitBody.fields.text.check(Schema.isPattern(/\S/u)),
  files: SubmitBody.fields.files,
  by: Schema.optionalKey(Schema.Literals(["desk", "chat"])),
});

export type AnswerBody = typeof AnswerBody.Type;

export const AnswerRefusal = Schema.Literals(["answered", "newer", "gone"]);

export type AnswerRefusal = typeof AnswerRefusal.Type;

export const AnswerMoved = Schema.Struct({ error: Schema.String, moved: AnswerRefusal });

export const FeedbackBody = Schema.Struct({
  session: SessionId,
  call: Call,
  verdict: Verdict,
  note: Schema.optionalKey(said(NOTE_CHARS)),
});

export type FeedbackBody = typeof FeedbackBody.Type;

export const DismissBody = Schema.Struct({ id: Schema.String.check(Schema.isNonEmpty()) });

export const deskItemId = (session: string, call: string | number) => `${session}:${call}`;

export const chainOf = (rows: Rows, row: Row) => {
  const chain: Array<Row> = [row];

  let parent = row.parent ?? null;

  while (parent !== null && chain.length < 4) {
    const above = rows.get(parent);

    if (above === undefined) {
      break;
    }

    chain.unshift(above);
    parent = above.parent ?? null;
  }

  return chain;
};

const resting = (chain: ReadonlyArray<Row>) => chain.some((row) => row.settled === true);

const blockerOf = (rows: Rows, row: Row) => {
  const { ui } = row;

  if (!Ui.guards.waiting(ui) && !Ui.guards.error(ui)) {
    return;
  }

  const chain = chainOf(rows, row);

  if (resting(chain)) {
    return;
  }

  if (Ui.guards.error(ui)) {
    const { cause, detail } = ui;

    return row.parent && cause !== "clone" && cause !== "sign_in"
      ? undefined
      : ({ kind: "failure", id: `${row.id}:failure:${row.rev}`, row, cause, detail } as const);
  }

  const { question, why, call, options = [], visual, html, browser } = ui;
  const id = deskItemId(row.id, call ?? row.rev);

  return {
    kind: "ask",
    id,
    row,
    call,
    question,
    why,
    options,
    visual,
    html,
    browser,
    chain,
  } as const;
};

export type Blocker = NonNullable<ReturnType<typeof blockerOf>>;

export type Ask = Extract<Blocker, { kind: "ask" }>;

export const blockersOf = (rows: Rows) => {
  const items: Array<Blocker> = [];

  for (const row of rows.values()) {
    const item = blockerOf(rows, row);

    if (item !== undefined) {
      items.push(item);
    }
  }

  return items.sort(
    (a, b) =>
      a.row.updated - b.row.updated || Number(a.kind === "failure") - Number(b.kind === "failure"),
  );
};

export const asksOf = (rows: Rows) => blockersOf(rows).filter((item) => item.kind === "ask");

export const queueOf = <T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  later: ReadonlyArray<string>,
) => {
  if (later.length === 0) {
    return items;
  }

  const rank = new Map(later.map((id, index) => [id, index + 1]));

  return items.toSorted((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
};

export const workingOf = (rows: Rows) =>
  [...rows.values()]
    .filter((row) => isWorking(row.ui) && !resting(chainOf(rows, row)))
    .toSorted((a, b) => b.updated - a.updated);

export type Shown =
  | { readonly kind: "working"; readonly label: "Working" }
  | { readonly kind: "needs"; readonly label: "Needs you" }
  | { readonly kind: "stopped"; readonly label: string }
  | { readonly kind: "paused"; readonly label: "Paused" }
  | { readonly kind: "done"; readonly label: "Done" }
  | { readonly kind: "failed"; readonly label: "Didn't work" };

const STOPPED = {
  clone: "Stopped: clone failed",
  sign_in: "Stopped: needs sign-in",
  blocked: "Stopped: blocked",
  run: "Stopped: run failed",
  ship: "Stopped: hand-off failed",
} as const;

export const trackShown = (track: Track, row: Row | undefined) => {
  const shown: Shown =
    track.status === "done"
      ? { kind: "done", label: "Done" }
      : track.status === "failed"
        ? { kind: "failed", label: "Didn't work" }
        : row === undefined || Ui.guards.deleted(row.ui)
          ? { kind: "stopped", label: "Stopped" }
          : Ui.guards.waiting(row.ui)
            ? { kind: "needs", label: "Needs you" }
            : Ui.guards.error(row.ui)
              ? { kind: "stopped", label: STOPPED[row.ui.cause] }
              : isWorking(row.ui)
                ? { kind: "working", label: "Working" }
                : { kind: "paused", label: "Paused" };

  return shown;
};

export const feedOf = (
  rows: Rows,
  view: DeskView,
  later: ReadonlyArray<string> = [],
  blockers: ReadonlyArray<Blocker> = blockersOf(rows),
) => {
  const briefs = view.briefs
    .filter((brief) => !brief.dismissed)
    .map((brief) => ({ kind: "brief", id: brief.id, at: brief.at, brief }) as const);

  const reviews = briefs.filter(({ brief }) => needsReview(brief)).toSorted((a, b) => a.at - b.at);
  const pending = queueOf([...blockers, ...reviews], later);

  const progress = view.tracks
    .filter((track) => !track.dismissed)
    .map((track) => {
      const row = rows.get(track.session);

      return {
        kind: "track",
        id: track.id,
        at: track.at,
        track,
        row,
        shown: trackShown(track, row),
      } as const;
    });

  const recent = [...briefs.filter(({ brief }) => !needsReview(brief)), ...progress];

  return [...pending, ...recent.toSorted((a, b) => b.at - a.at)];
};

export type FeedItem = ReturnType<typeof feedOf>[number];

export const pending = (entry: FeedItem) =>
  entry.kind === "ask" ||
  entry.kind === "failure" ||
  (entry.kind === "brief" && needsReview(entry.brief));

export const readingFeed = (
  incoming: ReadonlyArray<FeedItem>,
  heldIds: ReadonlyArray<string> | undefined,
  later: ReadonlyArray<string>,
) => {
  if (!heldIds) {
    return { feed: incoming, updates: 0 };
  }

  const current = new Map(incoming.map((item) => [item.id, item]));
  const needs: Array<FeedItem> = [];
  const recent: Array<FeedItem> = [];

  for (const id of heldIds) {
    const item = current.get(id);

    if (item) {
      (pending(item) ? needs : recent).push(item);
    }
  }

  const feed = [...queueOf(needs, later), ...recent];

  return { feed, updates: incoming.length - feed.length };
};

const middle = (values: ReadonlyArray<number>, at: number) => {
  const sorted = values.toSorted((a, b) => a - b);

  return sorted.length === 0 ? undefined : sorted[Math.max(0, Math.ceil(at * sorted.length) - 1)];
};

export type Audit = {
  readonly asked: number;
  readonly answered: Readonly<Record<AnsweredBy, number>>;
  readonly open: number;
  readonly withdrawn: number;
  readonly stale: number;
  readonly briefs: number;
  readonly dismissed: number;
  readonly useful: number;
  readonly noise: number;
  readonly p50: number | undefined;
  readonly p90: number | undefined;
  readonly noisy: ReadonlyArray<DeskEvent>;
};

const pair = (event: DeskEvent) => `${event.session}\n${event.call}`;

export const audit = (events: ReadonlyArray<DeskEvent>) => {
  const asked = new Map<string, DeskEvent>();

  const closed = new Set<string>();

  const waits: Array<number> = [];

  const answered = { desk: 0, chat: 0, captain: 0 };

  let withdrawn = 0;

  for (const event of events.toSorted((a, b) => a.seq - b.seq)) {
    const key = pair(event);

    if (event.kind === "asked" && !asked.has(key)) {
      asked.set(key, event);
    }

    if (event.kind === "answered" && event.by !== null && !closed.has(key)) {
      closed.add(key);
      answered[event.by] += 1;

      const start = asked.get(key);

      if (start !== undefined) {
        waits.push(event.at - start.at);
      }
    }

    if (event.kind === "withdrawn" && !closed.has(key)) {
      closed.add(key);
      withdrawn += 1;
    }
  }

  const count = (kind: DeskEventKind) => events.filter((event) => event.kind === kind).length;

  const feedback = events.filter((event) => event.kind === "feedback");

  return {
    asked: asked.size,
    answered,
    open: [...asked.keys()].filter((key) => !closed.has(key)).length,
    withdrawn,
    stale: count("stale"),
    briefs: count("brief"),
    dismissed: count("dismissed"),
    useful: feedback.filter((event) => event.verdict === "useful").length,
    noise: feedback.filter((event) => event.verdict === "noise").length,
    p50: middle(waits, 0.5),
    p90: middle(waits, 0.9),
    noisy: feedback.filter((event) => event.verdict === "noise").toSorted((a, b) => b.at - a.at),
  } satisfies Audit;
};

export const GUIDANCE_NOTES = 8;

export const guidanceText = (
  notes: ReadonlyArray<{ readonly question: string; readonly note: string }>,
) =>
  notes.length === 0
    ? ""
    : [
        "The owner marked these past questions or briefs as ones they should not have been sent. Settle similar things yourself:",
        ...notes.map(({ question, note }) =>
          note === "" ? `- ${question}` : `- ${question} (owner: ${note})`,
        ),
      ].join("\n");
