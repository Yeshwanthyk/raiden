import { Option, Schema } from "effect";
import { fold } from "./fold.ts";
import { Event, initial } from "./state.ts";

const rowOf = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.fromJsonString(Event) }));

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
