import { Ui } from "../session/state.ts";
import type { BoxRow } from "./box.ts";
import { ListFrame } from "./home.ts";
import type { Row } from "./home.ts";

export type Rows = ReadonlyMap<string, Row>;

export type Boxes = ReadonlyMap<string, BoxRow>;

export const merge = (rows: Rows, row: Row) => {
  const held = rows.get(row.id);

  const settledChanged =
    held !== undefined &&
    row.settled !== undefined &&
    (held.settled === true) !== (row.settled === true);

  if (
    held !== undefined &&
    !settledChanged &&
    (held.rev > row.rev || (held.rev === row.rev && held.title !== null))
  ) {
    return rows;
  }

  return new Map(rows).set(row.id, {
    ...row,
    title: row.title ?? held?.title ?? null,
    parent: row.parent ?? held?.parent ?? null,
    kind: row.kind ?? held?.kind ?? "session",
    forkedFrom: row.forkedFrom ?? held?.forkedFrom ?? null,
    settled: row.settled ?? held?.settled ?? false,
    runner: row.runner ?? held?.runner ?? null,
  });
};

export const fold = (rows: Rows, frame: ListFrame) =>
  ListFrame.match(frame, {
    row: (changed) => merge(rows, changed.row),
    removed: (removed) => new Map([...rows].filter(([id]) => id !== removed.id)),
    box: () => rows,
    boxRemoved: () => rows,
  });

export const mergeBox = (boxes: Boxes, box: BoxRow) => new Map(boxes).set(box.id, box);

export const foldBoxes = (boxes: Boxes, frame: ListFrame) =>
  ListFrame.match(frame, {
    row: () => boxes,
    removed: () => boxes,
    box: (changed) => mergeBox(boxes, changed.box),
    boxRemoved: (removed) => new Map([...boxes].filter(([id]) => id !== removed.id)),
  });

export const boxesFor = (boxes: Boxes, repo: string) =>
  [...boxes.values()]
    .filter((box) => box.repo === repo)
    .toSorted((a, b) => a.name.localeCompare(b.name));

export const firstLine = (text: string) =>
  text.split("\n").find((line) => line.trim() !== "") ?? "";

export type Group = { readonly repo: string; readonly rows: ReadonlyArray<Row> };

const isRoot = (row: Row) => row.parent === undefined || row.parent === null;

const orderRow = (a: Row, b: Row) => {
  const captainA = a.kind === "captain" ? 0 : 1;

  const captainB = b.kind === "captain" ? 0 : 1;

  return captainA - captainB || b.updated - a.updated;
};

export const groups = (rows: Rows, projects: ReadonlyArray<string>) => {
  const allRoots = [...rows.values()].filter(isRoot);

  const roots = allRoots.filter((row) => row.settled !== true).toSorted(orderRow);

  const settledRepos = new Set(allRoots.flatMap((row) => (row.settled === true ? [row.repo] : [])));

  const activeRepos = new Set(roots.map((row) => row.repo));

  const repos = [
    ...new Set([
      ...roots.map((row) => row.repo),
      ...projects.filter((repo) => activeRepos.has(repo) || !settledRepos.has(repo)),
    ]),
  ];

  return repos.map(
    (repo) => ({ repo, rows: roots.filter((row) => row.repo === repo) }) satisfies Group,
  );
};

export const settledRoots = (rows: Rows) =>
  [...rows.values()]
    .filter((row) => isRoot(row) && row.settled === true && !Ui.guards.deleted(row.ui))
    .toSorted(orderRow);

export const childrenOf = (rows: Rows, parentId: string) =>
  [...rows.values()]
    .filter((row) => row.parent === parentId && !Ui.guards.deleted(row.ui))
    .toSorted((a, b) => b.updated - a.updated);

export const ORPHANED_AFTER = 60_000;

export const orphaned = (row: Row, now: number) =>
  Ui.guards.new(row.ui) && row.rev === 0 && now - row.updated > ORPHANED_AFTER;
