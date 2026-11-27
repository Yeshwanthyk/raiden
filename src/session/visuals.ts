import { Option, Schema } from "effect";

const calledOf = Schema.decodeUnknownOption(
  Schema.Struct({ rev: Schema.Number, visual: Schema.NullOr(Schema.String) }),
);

const sourceOf = Schema.decodeUnknownOption(Schema.Struct({ visual: Schema.String }));

export const openDeskCalls = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS desk_calls (rev INTEGER PRIMARY KEY AUTOINCREMENT, call TEXT NOT NULL UNIQUE, visual TEXT)",
  );

  return {
    record: (call: string, visual: string | undefined) => {
      sql.exec(
        "INSERT OR IGNORE INTO desk_calls (call, visual) VALUES (?, ?)",
        call,
        visual ?? null,
      );

      return Option.getOrUndefined(
        Option.map(
          calledOf(sql.exec("SELECT rev, visual FROM desk_calls WHERE call = ?", call).one()),
          (called) => ({
            rev: called.rev,
            visual: called.visual === null ? undefined : called.rev,
          }),
        ),
      );
    },
    source: (rev: number) =>
      Option.getOrUndefined(
        Option.flatMap(
          Option.fromNullishOr(
            sql
              .exec("SELECT visual FROM desk_calls WHERE rev = ? AND visual IS NOT NULL", rev)
              .toArray()[0],
          ),
          (row) => Option.map(sourceOf(row), ({ visual }) => visual),
        ),
      ),
  };
};

export type DeskCalls = ReturnType<typeof openDeskCalls>;
