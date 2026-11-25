import { Option, Schema } from "effect";
import { BoxEventNames } from "../protocol/box.ts";
import type { BoxEvent, BoxFollower } from "../protocol/box.ts";

export const MAX_FOLLOWERS = 32;

const MAX_HELD = 200;

const MAX_HANDED = 50;

const HAND_FOR = 60 * 60_000;

const followerOf = Schema.decodeUnknownOption(
  Schema.Struct({
    session: Schema.String,
    events: Schema.fromJsonString(BoxEventNames),
    acked: Schema.Number,
  }),
);

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.Number,
    event: Schema.String,
    data: Schema.String,
    source: Schema.NullOr(Schema.String),
  }),
);

export const openFollowers = (sql: SqlStorage) => {
  const followed = () =>
    sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_box_followers'")
      .toArray().length > 0;

  const rows = () =>
    followed()
      ? sql
          .exec("SELECT session, events, acked FROM _box_followers ORDER BY session")
          .toArray()
          .flatMap((raw) => Option.toArray(followerOf(raw)))
      : [];

  const newest = () =>
    Number(sql.exec("SELECT coalesce(max(id), 0) AS id FROM _box_events").one().id);

  const ack = (session: string, upto: number) => {
    sql.exec("UPDATE _box_followers SET acked = max(acked, ?) WHERE session = ?", upto, session);
  };

  return {
    list: () =>
      rows().map(({ session, events }) => ({
        session,
        events,
      })) satisfies ReadonlyArray<BoxFollower>,
    follow: (session: string, events: ReadonlyArray<string>) => {
      sql.exec(
        "CREATE TABLE IF NOT EXISTS _box_events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL, data TEXT NOT NULL, source TEXT, at INTEGER NOT NULL)",
      );
      sql.exec(
        "CREATE TABLE IF NOT EXISTS _box_followers (session TEXT PRIMARY KEY, events TEXT NOT NULL, acked INTEGER NOT NULL)",
      );

      const known = rows();

      if (known.length >= MAX_FOLLOWERS && !known.some((each) => each.session === session)) {
        return false;
      }

      sql.exec(
        "INSERT INTO _box_followers (session, events, acked) VALUES (?, ?, ?) ON CONFLICT (session) DO UPDATE SET events = excluded.events",
        session,
        JSON.stringify(events),
        newest(),
      );

      return true;
    },
    unfollow: (session: string) =>
      followed() &&
      sql.exec("DELETE FROM _box_followers WHERE session = ?", session).rowsWritten > 0,
    record: (
      events: ReadonlyArray<Pick<BoxEvent, "event" | "data">>,
      source: string | null,
      at: number,
    ) => {
      if (events.length === 0 || rows().length === 0) {
        return false;
      }

      for (const { event, data } of events) {
        sql.exec(
          "INSERT INTO _box_events (event, data, source, at) VALUES (?, ?, ?, ?)",
          event,
          data,
          source,
          at,
        );
      }

      sql.exec("DELETE FROM _box_events WHERE id <= ?", newest() - MAX_HELD);

      return true;
    },
    owed: (now: number) =>
      rows().flatMap(({ session, events, acked }) => {
        const upto = newest();

        const wanted = sql
          .exec(
            "SELECT id, event, data, source FROM _box_events WHERE id > ? AND at > ? ORDER BY id",
            acked,
            now - HAND_FOR,
          )
          .toArray()
          .flatMap((raw) => Option.toArray(rowOf(raw)))
          .filter((row) => row.source !== session && events.includes(row.event))
          .map(({ id, event, data }) => ({ id, event, data }) satisfies BoxEvent)
          .slice(-MAX_HANDED);

        if (wanted.length === 0) {
          ack(session, upto);

          return [];
        }

        return [{ session, upto, events: wanted }];
      }),
    ack,
  };
};
