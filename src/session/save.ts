import { Option, Schema } from "effect";

const PART_BYTES = 1_000_000;

const SLICE_PARTS = 8;

const Sparse = Schema.fromJsonString(Schema.Array(Schema.String));

const sparseOf = Schema.decodeUnknownOption(Sparse);

const sparseText = Schema.encodeSync(Sparse);

export const decodeSparse = (raw: string | null) =>
  raw === null ? null : Option.getOrNull(sparseOf(raw));

export const encodeSparse = (paths: ReadonlyArray<string> | null | undefined) =>
  paths === null || paths === undefined || paths.length === 0 ? null : sparseText([...paths]);

const Row = Schema.Struct({
  revision: Schema.optionalKey(Schema.NullOr(Schema.String)),
  repo: Schema.String,
  origin: Schema.String,
  defaultBranch: Schema.String,
  stale: Schema.Number,
  note: Schema.NullOr(Schema.String),
  gen: Schema.Number,
  head: Schema.String,
  base: Schema.String,
  branch: Schema.String,
  changes: Schema.Number,
  full: Schema.Number,
  agents: Schema.NullOr(Schema.String),
  sparse: Schema.NullOr(Schema.String),
});

export type Saved = typeof Row.Type;

const rowOf = Schema.decodeUnknownOption(Row);

const partOf = Schema.decodeUnknownOption(
  Schema.Struct({ n: Schema.Number, bytes: Schema.instanceOf(ArrayBuffer) }),
);

export type Part = "bundle" | "patch";

export type Headline = Pick<
  Saved,
  "revision" | "head" | "base" | "branch" | "changes" | "full" | "agents"
>;

export const openSaves = (storage: DurableObjectStorage) => {
  const { sql } = storage;

  sql.exec(
    "CREATE TABLE IF NOT EXISTS checkout (slot INTEGER PRIMARY KEY CHECK (slot = 0), repo TEXT NOT NULL, origin TEXT NOT NULL, default_branch TEXT NOT NULL, stale INTEGER NOT NULL, note TEXT, gen INTEGER NOT NULL, head TEXT NOT NULL, base TEXT NOT NULL, branch TEXT NOT NULL, changes INTEGER NOT NULL, full INTEGER NOT NULL, agents TEXT, sparse TEXT)",
  );

  const cols = new Set(
    sql
      .exec("PRAGMA table_info(checkout)")
      .toArray()
      .map((column) => String(column["name"])),
  );

  if (!cols.has("revision")) {
    sql.exec("ALTER TABLE checkout ADD COLUMN revision TEXT");
  }

  if (!cols.has("sparse")) {
    sql.exec("ALTER TABLE checkout ADD COLUMN sparse TEXT");
  }

  sql.exec(
    "CREATE TABLE IF NOT EXISTS save_part (gen INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (gen, kind, n))",
  );

  const row = () => {
    const [found] = sql
      .exec(
        "SELECT repo, origin, default_branch AS defaultBranch, stale, note, gen, head, base, branch, changes, full, agents, sparse, revision FROM checkout WHERE slot = 0",
      )
      .toArray()
      .flatMap((raw) => Option.toArray(rowOf(raw)));

    return found;
  };

  const tidy = (gen: number) => {
    sql.exec("DELETE FROM save_part WHERE gen <> ?", gen);
  };

  const slice = (gen: number, kind: Part, from: number) =>
    sql
      .exec(
        "SELECT n, bytes FROM save_part WHERE gen = ? AND kind = ? AND n >= ? ORDER BY n LIMIT ?",
        gen,
        kind,
        from,
        SLICE_PARTS,
      )
      .toArray()
      .flatMap((raw) => Option.toArray(partOf(raw)));

  const parts = function* (gen: number, kind: Part) {
    let next = 0;

    for (;;) {
      const found = slice(gen, kind, next);

      if (found.length === 0) {
        return;
      }

      for (const { bytes } of found) {
        yield new Uint8Array(bytes);
      }

      next += found.length;
    }
  };

  const writer = (gen: number, kind: Part) => {
    const buffer = new Uint8Array(PART_BYTES);

    let filled = 0;

    let n = 0;

    const flush = () => {
      if (filled > 0) {
        sql.exec(
          "INSERT INTO save_part (gen, kind, n, bytes) VALUES (?, ?, ?, ?)",
          gen,
          kind,
          n,
          buffer.slice(0, filled),
        );
        n += 1;
        filled = 0;
      }
    };

    return {
      write: (bytes: Uint8Array) => {
        let at = 0;

        while (at < bytes.length) {
          const taken = bytes.subarray(at, at + PART_BYTES - filled);

          buffer.set(taken, filled);
          filled += taken.length;
          at += taken.length;

          if (filled === PART_BYTES) {
            flush();
          }
        }
      },
      flush,
    };
  };

  const put = (next: Omit<Saved, "stale" | "note">) => {
    sql.exec(
      "INSERT OR REPLACE INTO checkout (slot, repo, origin, default_branch, stale, note, gen, head, base, branch, changes, full, agents, sparse,revision) VALUES (0, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      next.repo,
      next.origin,
      next.defaultBranch,
      next.gen,
      next.head,
      next.base,
      next.branch,
      next.changes,
      next.full,
      next.agents,
      next.sparse,
      next.revision ?? null,
    );
    tidy(next.gen);
  };

  return {
    row,
    parts,
    slice: (gen: number, kind: Part, from: number) =>
      slice(gen, kind, from).map(({ bytes }) => bytes),
    begin: () => {
      const gen = row()?.gen ?? 0;

      tidy(gen);

      return { bundle: writer(gen + 1, "bundle"), patch: writer(gen + 1, "patch") };
    },
    put: (next: Omit<Saved, "stale" | "note" | "gen">) => {
      storage.transactionSync(() => put({ ...next, gen: (row()?.gen ?? 0) + 1 }));
    },
    flip: (headline: Headline) => {
      storage.transactionSync(() => {
        const current = row();

        if (current !== undefined) {
          put({ ...current, ...headline, gen: current.gen + 1 });
        }
      });
    },
    stale: () => {
      sql.exec("UPDATE checkout SET stale = 1 WHERE slot = 0");
    },
    woke: () => {
      sql.exec("UPDATE checkout SET stale = 0, note = NULL WHERE slot = 0");
    },
    note: (note: string) => {
      sql.exec("UPDATE checkout SET note = ? WHERE slot = 0", note);
    },
  };
};

export type Saves = ReturnType<typeof openSaves>;
