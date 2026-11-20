import { Ui } from "../session/state.ts";
import { ListFrame } from "./home.ts";
import type { Row } from "./home.ts";

export type Rows = ReadonlyMap<string, Row>;

export const merge = (rows: Rows, row: Row) => {
  const held = rows.get(row.id);

  if (held !== undefined && (held.rev > row.rev || (held.rev === row.rev && held.title !== null))) {
    return rows;
  }

  return new Map(rows).set(row.id, { ...row, title: row.title ?? held?.title ?? null });
};

export const fold = (rows: Rows, frame: ListFrame) =>
  ListFrame.match(frame, {
    row: (changed) => merge(rows, changed.row),
    removed: (removed) => new Map([...rows].filter(([id]) => id !== removed.id)),
  });

export const firstLine = (text: string) =>
  text.split("\n").find((line) => line.trim() !== "") ?? "";

export type Group = { readonly repo: string; readonly rows: ReadonlyArray<Row> };

export const groups = (rows: Rows, projects: ReadonlyArray<string>) => {
  const sorted = [...rows.values()].toSorted((a, b) => b.updated - a.updated);

  const repos = [...new Set([...sorted.map((row) => row.repo), ...projects])];

  return repos.map(
    (repo) => ({ repo, rows: sorted.filter((row) => row.repo === repo) }) satisfies Group,
  );
};

export const ORPHANED_AFTER = 60_000;

export const orphaned = (row: Row, now: number) =>
  Ui.guards.new(row.ui) && row.rev === 0 && now - row.updated > ORPHANED_AFTER;
