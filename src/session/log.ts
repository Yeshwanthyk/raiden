import { Option, Schema } from "effect";
import type { SessionEvent } from "../protocol/session.ts";
import { fold } from "./fold.ts";
import { Event, initial } from "./state.ts";

const rowOf = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.fromJsonString(Event) }));

const eventRowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    seq: Schema.Number,
    at: Schema.Number,
    src: Schema.String,
    kind: Schema.String,
    op: Schema.NullOr(Schema.String),
    data: Schema.fromJsonString(Event),
  }),
);

export const openLog = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, src TEXT NOT NULL, kind TEXT NOT NULL, op TEXT, data TEXT NOT NULL)",
  );

  let state = sql
    .exec("SELECT seq, data FROM events ORDER BY seq")
    .toArray()
    .map((raw) =>
      Option.getOrThrowWith(
        rowOf(raw),
        () => new Error(`Session event ${String(raw.seq)} does not decode as an Event.`),
      ),
    )
    .reduce((folded, row) => fold(folded, row.data), initial);

  return {
    state: () => state,
    recent: (limit = 100) =>
      sql
        .exec(
          "SELECT seq, at, src, kind, op, data FROM events ORDER BY seq DESC LIMIT ?",
          Math.max(1, Math.min(limit, 500)),
        )
        .toArray()
        .flatMap((raw) => Option.toArray(eventRowOf(raw)))
        .toReversed() satisfies ReadonlyArray<SessionEvent>,
    asked: () =>
      sql
        .exec("SELECT data FROM events WHERE kind IN ('created', 'submitted') ORDER BY seq DESC")
        .toArray()
        .flatMap((raw) => Option.toArray(rowOf(raw)))
        .flatMap(({ data }) =>
          Event.guards.submitted(data)
            ? [data.operationId]
            : Event.guards.created(data) && data.prompt !== undefined
              ? [data.prompt.operationId]
              : [],
        ) satisfies ReadonlyArray<string>,
    has: (op: string) =>
      sql.exec("SELECT 1 FROM events WHERE op = ? LIMIT 1", op).toArray().length > 0,
    append: (events: ReadonlyArray<Event>, src: string, op?: string) => {
      const at = Date.now();

      for (const event of events) {
        sql.exec(
          "INSERT INTO events (at, src, kind, op, data) VALUES (?, ?, ?, ?, ?)",
          at,
          src,
          event._tag,
          op ?? null,
          JSON.stringify(event),
        );
        state = fold(state, event);
      }

      return state;
    },
  };
};

export type Log = ReturnType<typeof openLog>;
