import { Option, Schema } from "effect";
import { MemoryKind, MemoryOrigin } from "./project.ts";
import type { MemoryItem, ProjectedDelta } from "./project.ts";

const StateRow = Schema.Struct({
  cursor_entry_id: Schema.Number,
  scope_start_id: Schema.Number,
  retries: Schema.Number,
  last_error: Schema.NullOr(Schema.String),
});

const decodeState = Schema.decodeUnknownOption(StateRow);

const Attachments = Schema.fromJsonString(Schema.Array(Schema.String));

const ItemRow = Schema.Struct({
  entry_id: Schema.Number,
  part: Schema.Number,
  scope_start_id: Schema.Number,
  origin: MemoryOrigin,
  kind: MemoryKind,
  tool_name: Schema.NullOr(Schema.String),
  call_id: Schema.NullOr(Schema.String),
  ts: Schema.Number,
  text: Schema.String,
  truncated: Schema.Number,
  attachments: Attachments,
  revision: Schema.Number,
});

const decodeItem = Schema.decodeUnknownOption(ItemRow);

const CheckpointRow = Schema.Struct({
  scope_start_id: Schema.Number,
  first_kept_id: Schema.Number,
  body: Schema.String,
  tokens: Schema.Number,
  created_at: Schema.Number,
});

const decodeCheckpoint = Schema.decodeUnknownOption(CheckpointRow);

const MetaRow = Schema.Struct({
  kind: Schema.String,
  scope_start_id: Schema.Number,
  revision: Schema.Number,
});

const decodeMeta = Schema.decodeUnknownOption(MetaRow);

const IdRow = Schema.Struct({
  entry_id: Schema.Number,
});

const decodeId = Schema.decodeUnknownOption(IdRow);

const EditRow = Schema.Struct({
  source_id: Schema.Number,
  action: Schema.Literals(["omit", "replace"]),
});

const decodeEdit = Schema.decodeUnknownOption(EditRow);

const ITEM_COLUMNS =
  "entry_id, part, scope_start_id, origin, kind, tool_name, call_id, ts, text, truncated, attachments, revision";

const CORRECTION_ROWS = 64;

const toMemoryItem = (row: typeof ItemRow.Type) =>
  ({
    entryId: row.entry_id,
    part: row.part,
    scopeStartId: row.scope_start_id,
    origin: row.origin,
    kind: row.kind,
    toolName: row.tool_name,
    callId: row.call_id,
    ts: row.ts,
    text: row.text,
    truncated: row.truncated !== 0,
    attachments: row.attachments,
    revision: row.revision,
  }) satisfies MemoryItem;

export type RecallQuery = {
  readonly query: string;
  readonly origin?: MemoryOrigin;
  readonly limit?: number;
};

const SNIPPET_CHARS = 240;

const snippetOf = (text: string, needle: string) => {
  const flat = text.replaceAll(/\s+/gu, " ").trim();

  if (flat.length <= SNIPPET_CHARS) {
    return flat;
  }

  const index = flat.toLowerCase().indexOf(needle.toLowerCase());

  if (index === -1) {
    return `${flat.slice(0, SNIPPET_CHARS - 1)}…`;
  }

  const start = Math.max(0, index - 60);

  const end = Math.min(flat.length, start + SNIPPET_CHARS);

  const prefix = start > 0 ? "…" : "";

  const suffix = end < flat.length ? "…" : "";

  return `${prefix}${flat.slice(start, end)}${suffix}`;
};

const escapeLike = (term: string) =>
  term
    .replaceAll("\\", String.raw`\\`)
    .replaceAll("%", String.raw`\%`)
    .replaceAll("_", String.raw`\_`);

export const openMemoryStore = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS memory_state (slot INTEGER PRIMARY KEY CHECK (slot = 0), cursor_entry_id INTEGER NOT NULL DEFAULT 0, scope_start_id INTEGER NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0, last_error TEXT)",
  );
  sql.exec(
    "INSERT OR IGNORE INTO memory_state (slot, cursor_entry_id, scope_start_id, retries, last_error) VALUES (0, 0, 0, 0, NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS memory_items (entry_id INTEGER NOT NULL, part INTEGER NOT NULL, scope_start_id INTEGER NOT NULL, origin TEXT NOT NULL, kind TEXT NOT NULL, tool_name TEXT, call_id TEXT, ts INTEGER NOT NULL, text TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0, attachments TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (entry_id, part))",
  );
  sql.exec(
    "CREATE INDEX IF NOT EXISTS memory_items_scope_entry ON memory_items (scope_start_id, entry_id)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS memory_checkpoints (scope_start_id INTEGER NOT NULL, first_kept_id INTEGER NOT NULL, body TEXT NOT NULL, tokens INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (scope_start_id, first_kept_id))",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS memory_edits (target_id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, scope_start_id INTEGER NOT NULL, action TEXT NOT NULL)",
  );

  const NONE_ERROR: string | null = null;

  const state = () => {
    const [raw] = sql
      .exec(
        "SELECT cursor_entry_id, scope_start_id, retries, last_error FROM memory_state WHERE slot = 0",
      )
      .toArray();

    return Option.match(decodeState(raw), {
      onNone: () => ({
        cursorEntryId: 0,
        scopeStartId: 0,
        retries: 0,
        lastError: NONE_ERROR,
      }),
      onSome: (row) => ({
        cursorEntryId: row.cursor_entry_id,
        scopeStartId: row.scope_start_id,
        retries: row.retries,
        lastError: row.last_error,
      }),
    });
  };

  const upsertItem = (item: MemoryItem) => {
    sql.exec(
      "INSERT OR REPLACE INTO memory_items (entry_id, part, scope_start_id, origin, kind, tool_name, call_id, ts, text, truncated, attachments, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      item.entryId,
      item.part,
      item.scopeStartId,
      item.origin,
      item.kind,
      item.toolName,
      item.callId,
      item.ts,
      item.text,
      item.truncated ? 1 : 0,
      JSON.stringify(item.attachments),
      item.revision,
    );
  };

  return {
    state,
    entryMeta: (entryId: number) => {
      const [raw] = sql
        .exec(
          "SELECT kind, scope_start_id, revision FROM memory_items WHERE entry_id = ? LIMIT 1",
          entryId,
        )
        .toArray();

      return Option.getOrUndefined(decodeMeta(raw));
    },
    applyDelta: (delta: ProjectedDelta) => {
      for (const item of delta.upsert) {
        upsertItem(item);
      }

      for (const omittedId of delta.omittedEntryIds) {
        sql.exec("DELETE FROM memory_items WHERE entry_id = ?", omittedId);
      }

      for (const replaced of delta.replacedEntries) {
        sql.exec("DELETE FROM memory_items WHERE entry_id = ?", replaced.targetId);

        for (const item of replaced.items) {
          upsertItem(item);
        }
      }

      for (const edit of delta.edits) {
        sql.exec(
          "INSERT OR REPLACE INTO memory_edits (target_id, source_id, scope_start_id, action) VALUES (?, ?, ?, ?)",
          edit.targetId,
          edit.sourceEntryId,
          edit.scopeStartId,
          edit.action,
        );
      }

      if (delta.invalidateFromEntryId !== null) {
        sql.exec(
          "DELETE FROM memory_checkpoints WHERE first_kept_id > ?",
          delta.invalidateFromEntryId,
        );
      }

      sql.exec(
        "UPDATE memory_state SET cursor_entry_id = ?, scope_start_id = ?, retries = 0, last_error = NULL WHERE slot = 0",
        delta.cursorEntryId,
        delta.scopeStartId,
      );
    },
    recordFailure: (message: string) => {
      sql.exec(
        "UPDATE memory_state SET retries = retries + 1, last_error = ? WHERE slot = 0",
        message.slice(0, 500),
      );
    },
    resetForFork: () => {
      sql.exec("DELETE FROM memory_items");
      sql.exec("DELETE FROM memory_checkpoints");
      sql.exec("DELETE FROM memory_edits");
      sql.exec(
        "UPDATE memory_state SET cursor_entry_id = 0, scope_start_id = 0, retries = 0, last_error = NULL WHERE slot = 0",
      );
    },
    recall: ({ query, origin, limit = 10 }: RecallQuery) => {
      const current = state();

      const capped = Math.max(1, Math.min(limit, 25));

      const tokens = query
        .trim()
        .split(/\s+/u)
        .filter((token) => token.length > 0)
        .slice(0, 6);

      if (tokens.length === 0) {
        return [];
      }

      const conditions = ["scope_start_id >= ?"];

      const bindings: Array<string | number> = [current.scopeStartId];

      if (origin !== undefined) {
        conditions.push("origin = ?");
        bindings.push(origin);
      }

      for (const token of tokens) {
        conditions.push(String.raw`LOWER(text) LIKE ? ESCAPE '\'`);
        bindings.push(`%${escapeLike(token.toLowerCase())}%`);
      }

      bindings.push(capped);

      const rows = sql
        .exec(
          `SELECT entry_id, part, scope_start_id, origin, kind, tool_name, call_id, ts, text, truncated, attachments, revision FROM memory_items WHERE ${conditions.join(" AND ")} ORDER BY entry_id DESC, part ASC LIMIT ?`,
          ...bindings,
        )
        .toArray();

      const needle = tokens[0] ?? query;

      return rows.flatMap((raw) =>
        Option.match(decodeItem(raw), {
          onNone: () => [],
          onSome: (row) => [
            {
              entryId: row.entry_id,
              part: row.part,
              origin: row.origin,
              kind: row.kind,
              toolName: row.tool_name,
              ts: row.ts,
              truncated: row.truncated !== 0,
              snippet: snippetOf(row.text, needle),
            },
          ],
        }),
      );
    },
    itemsInRange: (scopeStartId: number, firstKeptId: number, maxRows = 400) => {
      const newest = sql
        .exec(
          `SELECT ${ITEM_COLUMNS} FROM memory_items WHERE scope_start_id >= ? AND entry_id >= ? AND entry_id < ? ORDER BY entry_id DESC, part DESC LIMIT ?`,
          scopeStartId,
          scopeStartId,
          firstKeptId,
          maxRows,
        )
        .toArray()
        .flatMap((raw) => Option.toArray(Option.map(decodeItem(raw), toMemoryItem)));

      const corrections = sql
        .exec(
          `SELECT ${ITEM_COLUMNS} FROM memory_items WHERE scope_start_id >= ? AND entry_id >= ? AND entry_id < ? AND origin IN ('owner', 'parent') ORDER BY entry_id DESC, part DESC LIMIT ?`,
          scopeStartId,
          scopeStartId,
          firstKeptId,
          CORRECTION_ROWS,
        )
        .toArray()
        .flatMap((raw) => Option.toArray(Option.map(decodeItem(raw), toMemoryItem)));

      const merged = new Map<string, MemoryItem>();

      for (const item of [...newest, ...corrections]) {
        merged.set(`${item.entryId}.${item.part}`, item);
      }

      return [...merged.values()].toSorted(
        (left, right) => left.entryId - right.entryId || left.part - right.part,
      );
    },
    latestEditOf: (targetId: number, scopeStartId: number) => {
      const [raw] = sql
        .exec(
          "SELECT source_id, action FROM memory_edits WHERE target_id = ? AND scope_start_id >= ?",
          targetId,
          scopeStartId,
        )
        .toArray();

      return Option.getOrUndefined(
        Option.map(decodeEdit(raw), (row) => ({ sourceId: row.source_id, action: row.action })),
      );
    },
    latestCorrectionEntryId: (scopeStartId: number, firstKeptId: number) => {
      const [raw] = sql
        .exec(
          "SELECT entry_id FROM memory_items WHERE scope_start_id >= ? AND entry_id >= ? AND entry_id < ? AND origin IN ('owner', 'parent') ORDER BY entry_id DESC LIMIT 1",
          scopeStartId,
          scopeStartId,
          firstKeptId,
        )
        .toArray();

      return Option.getOrUndefined(Option.map(decodeId(raw), (row) => row.entry_id));
    },
    visibleIdsInRange: (scopeStartId: number, firstKeptId: number) =>
      new Set(
        sql
          .exec(
            "SELECT DISTINCT entry_id FROM memory_items WHERE scope_start_id >= ? AND entry_id >= ? AND entry_id < ?",
            scopeStartId,
            scopeStartId,
            firstKeptId,
          )
          .toArray()
          .flatMap((raw) => Option.toArray(Option.map(decodeId(raw), (row) => row.entry_id))),
      ),
    getCheckpoint: (scopeStartId: number, firstKeptId: number) => {
      const [raw] = sql
        .exec(
          "SELECT scope_start_id, first_kept_id, body, tokens, created_at FROM memory_checkpoints WHERE scope_start_id = ? AND first_kept_id = ?",
          scopeStartId,
          firstKeptId,
        )
        .toArray();

      return Option.getOrUndefined(decodeCheckpoint(raw));
    },
    putCheckpoint: (
      scopeStartId: number,
      firstKeptId: number,
      body: string,
      tokens: number,
      createdAt: number,
    ) => {
      sql.exec(
        "INSERT OR REPLACE INTO memory_checkpoints (scope_start_id, first_kept_id, body, tokens, created_at) VALUES (?, ?, ?, ?, ?)",
        scopeStartId,
        firstKeptId,
        body,
        tokens,
        createdAt,
      );
    },
  };
};

export type MemoryStore = ReturnType<typeof openMemoryStore>;
