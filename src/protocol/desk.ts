import { Schema } from "effect";
import { MAX_FILES } from "../files/media.ts";
import { Ui } from "../session/state.ts";
import type { Row } from "./home.ts";
import { SessionId } from "./home.ts";
import type { Rows } from "./list.ts";
import { FileId, SubmitBody } from "./session.ts";

export const BRIEF_TITLE_CHARS = 80;

export const BRIEF_CHARS = 4000;

export const NOTE_CHARS = 500;

export const CALL_CHARS = 256;

const said = (chars: number) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(chars));

export const BriefTone = Schema.Literals(["progress", "review", "done", "risk"]);

export type BriefTone = typeof BriefTone.Type;

export const BriefArgs = Schema.Struct({
  title: said(BRIEF_TITLE_CHARS),
  body: said(BRIEF_CHARS),
  tone: Schema.optionalKey(BriefTone),
  files: Schema.optionalKey(Schema.Array(FileId).check(Schema.isMaxLength(MAX_FILES))),
});

export type BriefArgs = typeof BriefArgs.Type;

export const Brief = Schema.Struct({
  id: Schema.String,
  session: Schema.String,
  title: Schema.String,
  body: Schema.String,
  tone: BriefTone,
  files: Schema.Array(Schema.String),
  at: Schema.Number,
  dismissed: Schema.Boolean,
});

export type Brief = typeof Brief.Type;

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
  events: Schema.Array(DeskEvent),
});

export type DeskView = typeof DeskView.Type;

export const Call = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(CALL_CHARS));

export const AnswerBody = Schema.Struct({
  call: Call,
  text: SubmitBody.fields.text.check(Schema.isPattern(/\S/u)),
  files: SubmitBody.fields.files,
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

export const DESK_PATH = "/api/desk";

export const DESK_FEEDBACK_PATH = "/api/desk/feedback";

export const DESK_DISMISS_PATH = "/api/desk/dismiss";

export const briefId = (session: string, call: string) => `${session}:${call}`;

export type Ask = {
  readonly row: Row;
  readonly call: string | undefined;
  readonly question: string;
  readonly why: string | undefined;
  readonly options: ReadonlyArray<{ readonly label: string; readonly detail?: string }>;
  readonly chain: ReadonlyArray<Row>;
};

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

export const asksOf = (rows: Rows) =>
  [...rows.values()]
    .flatMap((row) => {
      if (!Ui.guards.waiting(row.ui)) {
        return [];
      }

      const chain = chainOf(rows, row);

      if (resting(chain)) {
        return [];
      }

      const { question, why, call, options = [] } = row.ui;

      return [{ row, call, question, why, options, chain } satisfies Ask];
    })
    .toSorted((a, b) => a.row.updated - b.row.updated);

export const askKey = (ask: Ask) => `${ask.row.id}:${ask.call ?? ask.row.rev}`;

export const queueOf = (asks: ReadonlyArray<Ask>, later: ReadonlyArray<string>) => {
  const deferred = new Set(later);

  return [
    ...asks.filter((ask) => !deferred.has(askKey(ask))),
    ...later.flatMap((key) => asks.filter((ask) => askKey(ask) === key)),
  ];
};

const WORKING = [
  "new",
  "cloning",
  "running_turn",
  "running_command",
  "shipping",
  "resuming",
] as const;

export const workingOf = (rows: Rows) =>
  [...rows.values()]
    .filter(
      (row) =>
        Ui.isAnyOf(WORKING)(row.ui) &&
        row.settled !== true &&
        !resting(chainOf(rows, row)) &&
        !Ui.guards.deleted(row.ui),
    )
    .toSorted((a, b) => b.updated - a.updated);

export const freshBriefs = (briefs: ReadonlyArray<Brief>) =>
  briefs.filter((brief) => !brief.dismissed).toSorted((a, b) => b.at - a.at);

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
