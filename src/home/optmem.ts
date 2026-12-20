import { Option, Schema } from "effect";
import { OptMemArgs, OptMemEdit, OptMemScope } from "../protocol/optmem.ts";
import type { Row } from "../protocol/home.ts";
import { serial } from "../session/exec.ts";
import { Tree } from "./memo.ts";
import type { MemoRequest, MemoResult } from "./memo.ts";

const Stored = Schema.Struct({
  ...OptMemScope.fields,
  tree: Tree,
  log: Schema.NullOr(Schema.String),
});

type Stored = typeof Stored.Type;

const decode = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.fromJsonString(Stored) }));

const editOf = Schema.decodeUnknownOption(Schema.fromJsonString(OptMemEdit));

const MAX_NOTES = 512;

const stale = "Memory changed. Wake again before writing.";

const argvOf = ({ action, text, block, part }: OptMemArgs) => {
  switch (action) {
    case "wake":
      return part === undefined ? [action] : [action, String(part)];
    case "note":
    case "recall":
      return text === undefined ? undefined : [action, text];
    case "nap":
      return text === undefined && block === undefined
        ? [action]
        : text !== undefined && block !== undefined
          ? [action, block, text]
          : undefined;
    case "zoom":
      return block === undefined ? undefined : [action, block];
  }
};

export const sourcesOf = (output: string, notes: Stored["notes"]) => {
  const positions = new Map<number, string>();

  for (const line of output.split("\n")) {
    const match = /^(?:  )?#(\d+)(?:-(\d+) | \d{4}-\d{2}-\d{2} )/u.exec(line);

    if (!match) {
      continue;
    }

    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);

    if (last >= notes.length) {
      continue;
    }

    for (let index = first; index <= last; index += 1) {
      positions.set(index, match[2] === undefined ? "leaf" : `derived #${first}-${last}`);
    }
  }

  return notes.flatMap(({ id, session, entryId, corrected }, index) =>
    positions.has(index)
      ? [{ id, index, session, entryId, corrected, via: positions.get(index) }]
      : [],
  );
};

const refused = (error: string, status = 400) => Response.json({ error }, { status });

export const openOptMem = (
  sql: SqlStorage,
  run: (job: MemoRequest) => Promise<typeof MemoResult.Type>,
) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS optmem (scope TEXT PRIMARY KEY COLLATE NOCASE, data TEXT NOT NULL)",
  );
  const queue = serial();

  const load = (scope: string) => {
    const [record] = sql.exec("SELECT data FROM optmem WHERE scope = ?", scope).toArray();

    return record === undefined
      ? { scope, revision: 0, enabled: false, notes: [], log: null, tree: {} }
      : decode(record).data;
  };

  const save = (state: Stored) => {
    sql.exec(
      "INSERT OR REPLACE INTO optmem(scope,data) VALUES (?,?)",
      state.scope,
      JSON.stringify(state),
    );
  };

  const view = () => {
    const names = sql
      .exec<{ scope: string }>(
        "SELECT 'personal' AS scope UNION ALL SELECT repo FROM projects ORDER BY scope",
      )
      .toArray();

    const scopes = names.map(({ scope }) => {
      const { enabled, revision, notes } = load(scope);

      return { scope, enabled, revision, notes };
    });

    return Response.json({ scopes }, { headers: { "cache-control": "no-store" } });
  };

  const edit = async (request: Request) => {
    const parsed = editOf(await request.text());

    if (Option.isNone(parsed)) {
      return refused("Use a single line of at most 280 UTF-8 bytes and a current revision.");
    }

    const { scope, revision, action, id, text } = parsed.value;

    return queue(async () => {
      if (
        scope !== "personal" &&
        sql.exec("SELECT 1 FROM projects WHERE repo = ? COLLATE NOCASE", scope).toArray().length ===
          0
      ) {
        return refused("Unknown project.");
      }

      const state = load(scope);

      if (revision !== state.revision) {
        return refused("Memory changed. Refresh and try again.", 409);
      }

      if (action === "enable" || action === "disable") {
        save({ ...state, enabled: action === "enable", revision: revision + 1 });
      } else {
        if (!state.notes.some((note) => note.id === id)) {
          return refused("Unknown note.");
        }

        if (action === "correct" && text === undefined) {
          return refused("Provide a correction.");
        }

        const notes = state.notes.flatMap((note) =>
          note.id !== id
            ? [note]
            : action === "forget" || text === undefined
              ? []
              : [{ ...note, id: crypto.randomUUID(), text, corrected: true }],
        );

        save({ ...state, revision: revision + 1, notes, tree: {}, log: null });
      }

      return view();
    });
  };

  const call = async (row: Row | undefined, args: OptMemArgs) => {
    if (!row || !Schema.is(OptMemArgs)(args)) {
      return "OptMem unavailable for this session or invalid arguments.";
    }

    const scope = args.scope === "personal" ? "personal" : row.repo;

    if (scope === null) {
      return "No project for this session.";
    }

    return queue(async () => {
      const state = load(scope);

      if (!state.enabled) {
        return "OptMem disabled for this scope. Only the owner can enable it in Settings.";
      }

      const argv = argvOf(args);
      const writing = args.action === "note" || (args.action === "nap" && args.text !== undefined);

      if (!argv || (args.action === "note" && args.entryId === undefined)) {
        return "Missing text, source entryId or block.";
      }

      if (
        (writing || args.part !== undefined || args.revision !== undefined) &&
        args.revision !== state.revision
      ) {
        return stale;
      }

      if (args.action === "note") {
        if (state.notes.length >= MAX_NOTES) {
          return "Memory full. Ask the owner to review notes in Settings.";
        }

        if (
          state.notes.some(
            (note) =>
              note.session === row.id && note.entryId === args.entryId && note.text === args.text,
          )
        ) {
          return "Already saved.";
        }
      }

      const result = await run({
        argv,
        tree: state.tree,
        log: state.log,
        notes: state.log === null ? state.notes.map(({ date, text }) => ({ date, text })) : [],
      });

      const notes = [...state.notes];

      if (
        result.ok &&
        args.action === "note" &&
        args.text !== undefined &&
        args.entryId !== undefined
      ) {
        notes.push({
          id: crypto.randomUUID(),
          session: row.id,
          entryId: args.entryId,
          text: args.text,
          date: new Date().toISOString().slice(0, 10),
          corrected: false,
        });
      }

      const revision = state.revision + Number(writing && result.ok);

      if (result.ok && (writing || state.log === null)) {
        save({ ...state, notes, revision, log: result.log, tree: result.tree });
      }

      const sources = sourcesOf(result.output, notes);

      return JSON.stringify({ revision, output: result.output, sources });
    });
  };

  const enabled = (row: Row | undefined) =>
    row === undefined
      ? []
      : [load("personal"), ...(row.repo === null ? [] : [load(row.repo)])].filter(
          (state) => state.enabled,
        );

  const scopes = (row: Row | undefined) =>
    enabled(row).map((state) => (state.scope === "personal" ? "personal" : "project"));

  const select = (row: Row | undefined, ids: ReadonlyArray<string>) => {
    if (row?.kind !== "captain" || ids.length > 4) {
      return null;
    }

    const notes = enabled(row).flatMap((state) => state.notes);
    const selected = ids.flatMap((id) => notes.filter((note) => note.id === id));

    return selected.length === ids.length ? selected : null;
  };

  return { view, edit, call, scopes, select };
};
