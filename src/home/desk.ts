import { Option, Schema } from "effect";
import {
  Brief,
  deskItemId,
  DeskEvent,
  GUIDANCE_NOTES,
  guidanceText,
  OPEN_TRACKS,
  REVIEW_TONES,
  UPDATE_TONES,
  Track,
  TRACK_SHOWN_MS,
} from "../protocol/desk.ts";
import type {
  AnsweredBy,
  DeskEventKind,
  Posted,
  Tracked,
  TrackPosted,
  Verdict,
} from "../protocol/desk.ts";

const briefOf = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Brief.fields,
    files: Schema.fromJsonString(Schema.Array(Schema.String)),
    actions: Schema.NullOr(Schema.fromJsonString(Brief.fields.actions)),
    dismissed: Schema.Union([Schema.Boolean, Schema.Number]),
  }),
);

const trackOf = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Track.fields,
    steps: Schema.fromJsonString(Track.fields.steps),
    dismissed: Schema.Union([Schema.Boolean, Schema.Number]),
    rev: Schema.Number,
  }),
);

const eventOf = Schema.decodeUnknownOption(DeskEvent);

const noteOf = Schema.decodeUnknownOption(
  Schema.Struct({ question: Schema.NullOr(Schema.String), note: Schema.NullOr(Schema.String) }),
);

const BRIEFS_SHOWN = 100;

const EVENTS_SHOWN = 1000;

const TRACKS_SHOWN = 50;

const SNOOZE_LIMIT = 1000;

const RESURFACED_SHOWN = 100;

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
  sql.exec("CREATE INDEX IF NOT EXISTS desk_open ON desk_briefs(tone) WHERE dismissed=0");
  sql.exec("CREATE INDEX IF NOT EXISTS desk_events_call ON desk_events (session, call, kind)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS desk_tracks (session TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, steps TEXT NOT NULL, note TEXT, visual INTEGER, rev INTEGER NOT NULL, at INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (session, key))",
  );

  sql.exec(
    "CREATE TABLE IF NOT EXISTS desk_attention (id TEXT PRIMARY KEY, wake INTEGER, surfaced INTEGER)",
  );
  sql.exec(
    "CREATE INDEX IF NOT EXISTS desk_attention_wake ON desk_attention(wake) WHERE wake IS NOT NULL",
  );

  const briefCols = new Set(
    sql
      .exec("PRAGMA table_info(desk_briefs)")
      .toArray()
      .map((col) => String(col["name"])),
  );

  if (!briefCols.has("visual")) {
    sql.exec("ALTER TABLE desk_briefs ADD COLUMN visual INTEGER");
  }

  if (!briefCols.has("actions")) {
    sql.exec("ALTER TABLE desk_briefs ADD COLUMN actions TEXT");
  }

  if (!briefCols.has("html")) {
    sql.exec("ALTER TABLE desk_briefs ADD COLUMN html INTEGER");
  }

  const tracked = (session: string, key: string) =>
    Option.getOrUndefined(
      Option.flatMap(
        Option.fromNullishOr(
          sql
            .exec(
              "SELECT session || '/' || key AS id, * FROM desk_tracks WHERE session = ? AND key = ?",
              session,
              key,
            )
            .toArray()[0],
        ),
        trackOf,
      ),
    );

  const clearAttention = (id: string) => {
    sql.exec("DELETE FROM desk_attention WHERE id = ?", id);
  };

  const trimResurfaced = () => {
    sql.exec(
      "DELETE FROM desk_attention WHERE wake IS NULL AND id NOT IN (SELECT id FROM desk_attention WHERE wake IS NULL ORDER BY surfaced DESC, rowid DESC LIMIT ?)",
      RESURFACED_SHOWN,
    );
  };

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

  return {
    snooze: (id: string, until: number, now: number) => {
      if (until === 0) {
        return (
          sql.exec("DELETE FROM desk_attention WHERE id = ? AND wake IS NOT NULL", id).rowsWritten >
          0
        );
      }

      if (!Number.isFinite(until) || until <= now) {
        return false;
      }

      return (
        sql.exec(
          "INSERT INTO desk_attention (id, wake) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM desk_attention WHERE id = ? AND wake IS NOT NULL) OR (SELECT count(*) FROM desk_attention WHERE wake IS NOT NULL) < ? ON CONFLICT(id) DO UPDATE SET wake = excluded.wake, surfaced = NULL WHERE wake IS NOT excluded.wake",
          id,
          until,
          id,
          SNOOZE_LIMIT,
        ).rowsWritten > 0
      );
    },
    resurface: (id: string, now: number) => {
      sql.exec("INSERT OR REPLACE INTO desk_attention (id, surfaced) VALUES (?, ?)", id, now);
      trimResurfaced();
    },
    next: () =>
      Number(
        sql.exec("SELECT min(wake) AS at FROM desk_attention WHERE wake IS NOT NULL").one().at ??
          Infinity,
      ),
    wake: (now: number) => {
      const changed =
        sql.exec(
          "INSERT OR REPLACE INTO desk_attention (id, surfaced) SELECT id, ? FROM desk_attention WHERE wake <= ? ORDER BY wake, rowid",
          now,
          now,
        ).rowsWritten > 0;

      if (changed) {
        trimResurfaced();
      }

      return changed;
    },
    reviews: () =>
      Number(
        sql
          .exec(
            "SELECT count(*) AS n FROM (SELECT 1 FROM desk_briefs b WHERE dismissed=0 AND tone IN (?,?) AND NOT EXISTS (SELECT 1 FROM desk_attention a WHERE a.id = b.id AND a.wake IS NOT NULL) LIMIT ?)",
            ...REVIEW_TONES,
            BRIEFS_SHOWN,
          )
          .one().n,
      ),
    activeTrack: (sessions: ReadonlyArray<string>) =>
      sql
        .exec(
          "SELECT session || '/' || key AS id, * FROM desk_tracks WHERE session IN (SELECT value FROM json_each(?)) AND status = 'working' AND dismissed = 0 ORDER BY at DESC, rowid DESC LIMIT 1",
          JSON.stringify(sessions),
        )
        .toArray()
        .flatMap((raw) => Option.toArray(trackOf(raw)))[0],
    asked: (session: string, call: string, question: string, at: number) => {
      if (has(session, call, ["asked"])) {
        return false;
      }

      for (const older of openAsks(session)) {
        log({ session, call: older, kind: "withdrawn", text: "asked something newer" }, at);
        clearAttention(deskItemId(session, older));
      }

      log({ session, call, kind: "asked", text: question }, at);

      return true;
    },
    answered: (session: string, call: string, by: AnsweredBy, at: number) => {
      if (has(session, call, ["answered"])) {
        return false;
      }

      log({ session, call, kind: "answered", by }, at);
      clearAttention(deskItemId(session, call));

      return true;
    },
    stale: (session: string, call: string, at: number) => {
      log({ session, call, kind: "stale" }, at);
    },
    withdraw: (sessions: ReadonlyArray<string>, at: number, why: string) => {
      const calls = sql
        .exec(
          "INSERT INTO desk_events (at, session, call, kind, text) SELECT DISTINCT ?, a.session, a.call, 'withdrawn', ? FROM desk_events a WHERE a.session IN (SELECT value FROM json_each(?)) AND a.kind = 'asked' AND NOT EXISTS (SELECT 1 FROM desk_events b WHERE b.session = a.session AND b.call = a.call AND b.kind IN ('answered', 'withdrawn')) RETURNING session, call",
          at,
          why,
          JSON.stringify(sessions),
        )
        .toArray();

      for (const call of calls) {
        clearAttention(deskItemId(String(call.session), String(call.call)));
      }

      return calls.length > 0;
    },
    remove: (session: string) => {
      const briefs = sql.exec("DELETE FROM desk_briefs WHERE session = ?", session).rowsWritten;
      const tracks = sql.exec("DELETE FROM desk_tracks WHERE session = ?", session).rowsWritten;
      const events = sql.exec("DELETE FROM desk_events WHERE session = ?", session).rowsWritten;

      const attention = sql.exec(
        "DELETE FROM desk_attention WHERE substr(id, 1, ?) IN (?, ?)",
        session.length + 1,
        `${session}:`,
        `${session}/`,
      ).rowsWritten;

      return briefs + tracks + events + attention > 0;
    },
    brief: (session: string, call: string, posted: Posted, at: number) => {
      const id = deskItemId(session, call);

      if (
        call.startsWith("reminder:item:") &&
        sql.exec(
          "UPDATE desk_briefs SET title=?,body=?,at=?,dismissed=0 WHERE id=? AND session=?",
          posted.title,
          posted.body,
          at,
          id,
          session,
        ).rowsWritten
      ) {
        log({ session, call, kind: "brief", text: posted.title }, at);

        return true;
      }

      const written = sql.exec(
        "INSERT OR IGNORE INTO desk_briefs (id, session, title, body, tone, files, actions, visual, html, at, dismissed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
        id,
        session,
        posted.title,
        posted.body,
        posted.tone ?? "progress",
        JSON.stringify(posted.files ?? []),
        JSON.stringify(posted.actions ?? []),
        posted.visual ?? null,
        posted.html ?? null,
        at,
      ).rowsWritten;

      if (written > 0) {
        log({ session, call, kind: "brief", text: posted.title }, at);
      }

      return written > 0;
    },
    track: (session: string, call: string, posted: TrackPosted, at: number) => {
      const before = tracked(session, posted.key);

      if (before !== undefined && before.rev >= posted.rev) {
        return "older" satisfies Tracked;
      }

      const open = sql
        .exec(
          "SELECT count(*) AS open FROM desk_tracks WHERE session = ? AND status = 'working' AND dismissed = 0 AND key != ?",
          session,
          posted.key,
        )
        .toArray()
        .map((row) => Number(row["open"]))[0];

      const status = posted.status ?? before?.status ?? "working";

      if (status === "working" && before?.status !== "working" && (open ?? 0) >= OPEN_TRACKS) {
        return "full" satisfies Tracked;
      }

      sql.exec(
        "INSERT INTO desk_tracks (session, key, title, status, steps, note, visual, rev, at, dismissed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT (session, key) DO UPDATE SET title = excluded.title, status = excluded.status, steps = excluded.steps, note = excluded.note, visual = excluded.visual, rev = excluded.rev, at = excluded.at, dismissed = 0",
        session,
        posted.key,
        posted.title,
        status,
        JSON.stringify(posted.steps ?? before?.steps ?? []),
        posted.note ?? before?.note ?? null,
        posted.visual ?? before?.visual ?? null,
        posted.rev,
        at,
      );

      if (before === undefined) {
        log({ session, call, kind: "track", text: posted.title }, at);
      }

      return "tracked" satisfies Tracked;
    },
    dismiss: (id: string, at: number) => {
      const [stored] = sql
        .exec("SELECT session FROM desk_briefs WHERE id = ? AND dismissed = 0", id)
        .toArray();

      if (stored === undefined) {
        const [session, key] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];

        const track = id.includes("/") ? tracked(session, key) : undefined;

        if (track === undefined || track.dismissed === true || track.dismissed === 1) {
          return false;
        }

        sql.exec(
          "UPDATE desk_tracks SET dismissed = 1 WHERE session = ? AND key = ?",
          session,
          key,
        );
        log({ session, call: key, kind: "dismissed" }, at);
        clearAttention(id);

        return true;
      }

      sql.exec("UPDATE desk_briefs SET dismissed = 1 WHERE id = ?", id);
      clearAttention(id);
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
    view: (now: number) => ({
      briefs: [
        ...sql
          .exec(
            "SELECT * FROM desk_briefs WHERE rowid IN (SELECT b.rowid FROM desk_briefs b LEFT JOIN desk_attention a ON b.id=a.id WHERE b.dismissed=0 AND b.tone IN (?,?) AND a.wake IS NULL ORDER BY b.rowid LIMIT ?) OR rowid IN (SELECT b.rowid FROM desk_briefs b JOIN desk_attention a ON b.id=a.id WHERE b.dismissed=0 AND b.tone IN (?,?) AND a.wake IS NOT NULL ORDER BY a.wake LIMIT ?) ORDER BY rowid",
            ...REVIEW_TONES,
            BRIEFS_SHOWN,
            ...REVIEW_TONES,
            BRIEFS_SHOWN,
          )
          .toArray(),
        ...sql
          .exec(
            "SELECT * FROM desk_briefs WHERE dismissed = 0 AND tone IN (?, ?) ORDER BY rowid DESC LIMIT ?",
            ...UPDATE_TONES,
            BRIEFS_SHOWN,
          )
          .toArray(),
      ].flatMap((raw) =>
        Option.toArray(
          Option.map(
            briefOf(raw),
            (brief) =>
              ({
                ...brief,
                actions: brief.actions ?? [],
                dismissed: brief.dismissed === true || brief.dismissed === 1,
              }) satisfies Brief,
          ),
        ),
      ),
      tracks: sql
        .exec(
          "SELECT session || '/' || key AS id, * FROM desk_tracks WHERE dismissed = 0 AND (status = 'working' OR at > ?) ORDER BY at DESC LIMIT ?",
          now - TRACK_SHOWN_MS,
          TRACKS_SHOWN,
        )
        .toArray()
        .flatMap((raw) =>
          Option.toArray(
            Option.map(
              trackOf(raw),
              ({ rev: _rev, ...track }) =>
                ({
                  ...track,
                  dismissed: track.dismissed === true || track.dismissed === 1,
                }) satisfies Track,
            ),
          ),
        ),
      snoozed: sql
        .exec("SELECT id, wake FROM desk_attention WHERE wake IS NOT NULL ORDER BY wake, rowid")
        .toArray()
        .map(({ id, wake }) => ({ id: String(id), until: Number(wake) })),
      resurfaced: sql
        .exec("SELECT id FROM desk_attention WHERE wake IS NULL ORDER BY surfaced DESC, rowid DESC")
        .toArray()
        .map(({ id }) => String(id)),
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
          `SELECT COALESCE((SELECT text FROM desk_events q WHERE q.session = f.session AND q.call = f.call AND q.kind IN ('asked', 'brief') ORDER BY q.seq LIMIT 1), f.call) AS question, f.text AS note FROM desk_events f WHERE f.kind = 'feedback' AND f.verdict = 'noise' AND f.session IN (SELECT value FROM json_each(?)) ORDER BY f.seq DESC LIMIT ?`,
          JSON.stringify(sessions),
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
