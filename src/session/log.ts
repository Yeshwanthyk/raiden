import { Option, Schema } from "effect";
import type { SessionEvent } from "../protocol/session.ts";
import { fold } from "./fold.ts";
import { Event, initial } from "./state.ts";
import { spokenByOwner } from "./words.ts";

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

  const ownerKeys: Array<string> = [];

  const apply = (state: typeof initial, event: Event) => {
    const key = Event.guards.submitted(event) ? event.operationId : undefined;
    const operation = Event.guards.created(event) ? event.prompt?.operationId : key;

    if (operation !== undefined && spokenByOwner(operation)) {
      ownerKeys.push(operation);
    }

    return fold(state, event);
  };

  let state = sql
    .exec("SELECT seq, data FROM events ORDER BY seq")
    .toArray()
    .map((raw) =>
      Option.getOrThrowWith(
        rowOf(raw),
        () => new Error(`Session event ${String(raw.seq)} does not decode as an Event.`),
      ),
    )
    .reduce((folded, row) => apply(folded, row.data), initial);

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
    ownerKeys: () => ownerKeys.toReversed(),
    source: (op: string, kind: Event["_tag"]) =>
      sql
        .exec(
          "SELECT src FROM events WHERE op = ? AND kind = ? ORDER BY seq DESC LIMIT 1",
          op,
          kind,
        )
        .toArray()[0]?.src,
    linked: (number: number) => {
      const [row] = sql
        .exec(
          "SELECT min(at) AS at FROM events WHERE kind = 'pr_linked' AND json_extract(data, '$.pr.number') = ?",
          number,
        )
        .toArray();

      return row === undefined || row.at === null ? undefined : Number(row.at);
    },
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
        state = apply(state, event);
      }

      return state;
    },
  };
};

export type Log = ReturnType<typeof openLog>;
