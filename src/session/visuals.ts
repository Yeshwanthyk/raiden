import { Option, Schema } from "effect";

const calledOf = Schema.decodeUnknownOption(
  Schema.Struct({
    rev: Schema.Number,
    visual: Schema.NullOr(Schema.String),
    html: Schema.NullOr(Schema.String),
  }),
);

const sourceOf = Schema.decodeUnknownOption(Schema.Struct({ visual: Schema.String }));

const htmlRowOf = Schema.decodeUnknownOption(Schema.Struct({ html: Schema.String }));

export const openDeskCalls = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS desk_calls (rev INTEGER PRIMARY KEY AUTOINCREMENT, call TEXT NOT NULL UNIQUE, visual TEXT, html TEXT)",
  );

  const cols = new Set(
    sql
      .exec("PRAGMA table_info(desk_calls)")
      .toArray()
      .map((col) => String(col["name"])),
  );

  if (!cols.has("html")) {
    sql.exec("ALTER TABLE desk_calls ADD COLUMN html TEXT");
  }

  return {
    record: (call: string, visual: string | undefined, html?: string) => {
      sql.exec(
        "INSERT OR IGNORE INTO desk_calls (call, visual, html) VALUES (?, ?, ?)",
        call,
        visual ?? null,
        html ?? null,
      );

      return Option.getOrUndefined(
        Option.map(
          calledOf(sql.exec("SELECT rev, visual, html FROM desk_calls WHERE call = ?", call).one()),
          (called) => ({
            rev: called.rev,
            visual: called.visual === null ? undefined : called.rev,
            html: called.html === null ? undefined : called.rev,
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
    html: (rev: number) =>
      Option.getOrUndefined(
        Option.flatMap(
          Option.fromNullishOr(
            sql
              .exec("SELECT html FROM desk_calls WHERE rev = ? AND html IS NOT NULL", rev)
              .toArray()[0],
          ),
          (row) => Option.map(htmlRowOf(row), ({ html }) => html),
        ),
      ),
  };
};

export type DeskCalls = ReturnType<typeof openDeskCalls>;
