import { Option, Schema } from "effect";
import { Brief, briefId, DeskEvent, GUIDANCE_NOTES, guidanceText } from "../protocol/desk.ts";
import type { AnsweredBy, BriefArgs, DeskEventKind, Verdict } from "../protocol/desk.ts";

const briefOf = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Brief.fields,
    files: Schema.fromJsonString(Schema.Array(Schema.String)),
    dismissed: Schema.Union([Schema.Boolean, Schema.Number]),
  }),
);

const eventOf = Schema.decodeUnknownOption(DeskEvent);

const noteOf = Schema.decodeUnknownOption(
  Schema.Struct({ question: Schema.NullOr(Schema.String), note: Schema.NullOr(Schema.String) }),
);

const BRIEFS_SHOWN = 100;

const EVENTS_SHOWN = 1000;

type Logged = {
  readonly session: string;
  readonly call: string;
  readonly kind: DeskEventKind;
  readonly by?: AnsweredBy;
  readonly verdict?: Verdict;
  readonly text?: string;
};

export const openDesk = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS desk_briefs (id TEXT PRIMARY KEY, session TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, tone TEXT NOT NULL, files TEXT NOT NULL, at INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS desk_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, session TEXT NOT NULL, call TEXT NOT NULL, kind TEXT NOT NULL, by TEXT, verdict TEXT, text TEXT)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS desk_events_call ON desk_events (session, call, kind)");

  const log = ({ session, call, kind, by, verdict, text }: Logged, at: number) => {
    sql.exec(
      "INSERT INTO desk_events (at, session, call, kind, by, verdict, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
      at,
      session,
      call,
      kind,
      by ?? null,
      verdict ?? null,
      text ?? null,
    );
  };

  const has = (session: string, call: string, kinds: ReadonlyArray<DeskEventKind>) =>
    sql
      .exec(
        `SELECT 1 FROM desk_events WHERE session = ? AND call = ? AND kind IN (${kinds.map(() => "?").join(", ")}) LIMIT 1`,
        session,
        call,
        ...kinds,
      )
      .toArray().length > 0;

  const openAsks = (session: string) =>
    sql
      .exec(
        "SELECT DISTINCT call FROM desk_events a WHERE session = ? AND kind = 'asked' AND NOT EXISTS (SELECT 1 FROM desk_events b WHERE b.session = a.session AND b.call = a.call AND b.kind IN ('answered', 'withdrawn'))",
        session,
      )
      .toArray()
      .map((row) => String(row["call"]));

  const withdraw = (session: string, at: number, why: string) => {
    const open = openAsks(session);

    for (const call of open) {
      log({ session, call, kind: "withdrawn", text: why }, at);
    }

    return open.length > 0;
  };

  return {
    asked: (session: string, call: string, question: string, at: number) => {
      if (has(session, call, ["asked"])) {
        return false;
      }

      for (const older of openAsks(session)) {
        log({ session, call: older, kind: "withdrawn", text: "asked something newer" }, at);
      }

      log({ session, call, kind: "asked", text: question }, at);

      return true;
    },
    answered: (session: string, call: string, by: AnsweredBy, at: number) => {
      if (has(session, call, ["answered"])) {
        return false;
      }

      log({ session, call, kind: "answered", by }, at);

      return true;
    },
    stale: (session: string, call: string, at: number) => {
      log({ session, call, kind: "stale" }, at);
    },
    withdraw,
    brief: (session: string, call: string, posted: BriefArgs, at: number) => {
      const id = briefId(session, call);

      const written = sql.exec(
        "INSERT OR IGNORE INTO desk_briefs (id, session, title, body, tone, files, at, dismissed) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
        id,
        session,
        posted.title,
        posted.body,
        posted.tone ?? "progress",
        JSON.stringify(posted.files ?? []),
        at,
      ).rowsWritten;

      if (written > 0) {
        log({ session, call, kind: "brief", text: posted.title }, at);
      }

      return written > 0;
    },
    dismiss: (id: string, at: number) => {
      const [stored] = sql
        .exec("SELECT session FROM desk_briefs WHERE id = ? AND dismissed = 0", id)
        .toArray();

      if (stored === undefined) {
        return false;
      }

      sql.exec("UPDATE desk_briefs SET dismissed = 1 WHERE id = ?", id);
      log(
        {
          session: String(stored["session"]),
          call: id.slice(id.indexOf(":") + 1),
          kind: "dismissed",
        },
        at,
      );

      return true;
    },
    feedback: (session: string, call: string, verdict: Verdict, note: string, at: number) => {
      log({ session, call, kind: "feedback", verdict, text: note }, at);
    },
    view: () => ({
      briefs: sql
        .exec("SELECT * FROM desk_briefs ORDER BY at DESC LIMIT ?", BRIEFS_SHOWN)
        .toArray()
        .flatMap((raw) =>
          Option.toArray(
            Option.map(
              briefOf(raw),
              (brief) =>
                ({
                  ...brief,
                  dismissed: brief.dismissed === true || brief.dismissed === 1,
                }) satisfies Brief,
            ),
          ),
        ),
      events: sql
        .exec("SELECT * FROM desk_events ORDER BY seq DESC LIMIT ?", EVENTS_SHOWN)
        .toArray()
        .flatMap((raw) => Option.toArray(eventOf(raw))),
    }),
    guidance: (sessions: ReadonlyArray<string>) => {
      if (sessions.length === 0) {
        return "";
      }

      const notes = sql
        .exec(
          `SELECT COALESCE((SELECT text FROM desk_events q WHERE q.session = f.session AND q.call = f.call AND q.kind IN ('asked', 'brief') ORDER BY q.seq LIMIT 1), f.call) AS question, f.text AS note FROM desk_events f WHERE f.kind = 'feedback' AND f.verdict = 'noise' AND f.session IN (${sessions.map(() => "?").join(", ")}) ORDER BY f.seq DESC LIMIT ?`,
          ...sessions,
          GUIDANCE_NOTES,
        )
        .toArray()
        .flatMap((raw) =>
          Option.toArray(
            Option.map(noteOf(raw), ({ question, note }) => ({
              question: question ?? "",
              note: note ?? "",
            })),
          ),
        );

      return guidanceText(notes);
    },
  };
};

export type DeskStore = ReturnType<typeof openDesk>;
