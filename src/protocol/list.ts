import { Predicate } from "effect";
import { Ui } from "../session/state.ts";
import type { BoxRow } from "./box.ts";
import { ListFrame } from "./home.ts";
import type { Listing, Row, Spend } from "./home.ts";
import { sameRepo } from "./repo.ts";

import { subtitleText } from "./subtitle.ts";

export type Rows = ReadonlyMap<string, Row>;

export type Boxes = ReadonlyMap<string, BoxRow>;

const sameIdentity = (held: Row, next: Row) =>
  held.title === next.title &&
  (held.summary ?? null) === next.summary &&
  (held.activity ?? null) === next.activity &&
  (held.avatar ?? null) === next.avatar;

const mergedRow = (held: Row | undefined, row: Row) => {
  const settledChanged =
    held !== undefined &&
    row.settled !== undefined &&
    (held.settled === true) !== (row.settled === true);

  const next = {
    ...row,
    title: row.title ?? held?.title ?? null,
    summary: row.summary ?? held?.summary ?? null,
    activity: row.activity === undefined ? (held?.activity ?? null) : row.activity,
    avatar: row.avatar === undefined ? (held?.avatar ?? null) : row.avatar,
    parent: row.parent ?? held?.parent ?? null,
    kind: row.kind ?? held?.kind ?? "session",
    forkedFrom: row.forkedFrom ?? held?.forkedFrom ?? null,
    settled: row.settled ?? held?.settled ?? false,
    runner: row.runner ?? held?.runner ?? null,
  } satisfies Row;

  if (
    held !== undefined &&
    !settledChanged &&
    (held.rev > row.rev ||
      (held.rev === row.rev && held.title !== null && sameIdentity(held, next)))
  ) {
    return held;
  }

  return next;
};

export const initialRows: (listing: ReadonlyArray<Row>) => Rows = (listing) => {
  const rows = new Map<string, Row>();

  for (const row of listing) {
    rows.set(row.id, mergedRow(rows.get(row.id), row));
  }

  return rows;
};

export const merge = (rows: Rows, row: Row) => {
  const held = rows.get(row.id);
  const next = mergedRow(held, row);

  return held === next ? rows : new Map(rows).set(row.id, next);
};

export type SessionList = {
  readonly reviews?: number;
  readonly rows: Rows;
  readonly boxes: Boxes;
  readonly projects: ReadonlyArray<string>;
};

export const initialList: (listing: Listing) => SessionList = (listing) => ({
  rows: initialRows(listing.sessions),
  boxes: new Map(listing.boxes?.map((box) => [box.id, box])),
  projects: listing.projects,
  reviews: listing.reviews ?? 0,
});

const without = <T>(items: ReadonlyMap<string, T>, id: string) => {
  const next = new Map(items);
  next.delete(id);

  return next;
};

export const foldList = (list: SessionList, frame: ListFrame) =>
  ListFrame.match(frame, {
    row: ({ row }) => {
      const rows = merge(list.rows, row);

      return rows === list.rows ? list : { ...list, rows };
    },
    removed: ({ id }) => ({ ...list, rows: without(list.rows, id) }),
    box: ({ box }) => ({ ...list, boxes: new Map(list.boxes).set(box.id, box) }),
    boxRemoved: ({ id }) => ({ ...list, boxes: without(list.boxes, id) }),
    desk: ({ reviews }) =>
      reviews === undefined || reviews === list.reviews ? list : { ...list, reviews },
    mcp: () => list,
  });

export const sidebarBoxes = (boxes: Boxes) =>
  [...boxes.values()].toSorted(
    (a, b) => a.repo.localeCompare(b.repo) || a.name.localeCompare(b.name),
  );

export const boxesFor = (boxes: Boxes, repo: string) =>
  [...boxes.values()]
    .filter((box) => [box.repo, ...box.projects].some((each) => sameRepo(each, repo)))
    .toSorted((a, b) => a.name.localeCompare(b.name));

export const ago = (at: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - at) / 1000));

  if (seconds < 45) {
    return "now";
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return `${hours}h`;
  }

  const days = Math.round(hours / 24);

  return days < 7 ? `${days}d` : `${Math.round(days / 7)}w`;
};

export const firstLine = (text: string) =>
  text.split("\n").find((line) => line.trim() !== "") ?? "";

const CAPTAIN_CHARS = 80;

export const captainName = (repo: Row["repo"]) => {
  if (repo === null) {
    return "Captain";
  }

  const short = repo.split("/").at(-1) ?? repo;

  const words = short.split(/[._-]+/u).filter((word) => word !== "");

  const name = words.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join(" ");

  return (name === "" ? short : name).slice(0, CAPTAIN_CHARS);
};

const untitled = (title: string | null) =>
  title === null || title.trim() === "" || /^ready[.!]?$/iu.test(title.trim());

export const displayName = (row: Row) => {
  if (row.title !== null && !untitled(row.title)) {
    return row.title.trim();
  }

  return row.kind === "captain" ? captainName(row.repo) : firstLine(row.prompt);
};

export type Group = { readonly repo: Row["repo"]; readonly rows: ReadonlyArray<Row> };

export const isRoot = (row: Row) => row.parent === undefined || row.parent === null;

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

export const retainOrder = <T>(
  items: ReadonlyArray<T>,
  rank: ReadonlyMap<string, number>,
  key: (item: T) => string,
  insert: "first" | "last" = "first",
) => {
  const next = insert === "first" ? -1 : rank.size;

  return items.toSorted((a, b) => (rank.get(key(a)) ?? next) - (rank.get(key(b)) ?? next));
};

const newest = (a: Row, b: Row) => b.updated - a.updated;

const alive = (row: Row) => !Predicate.isTagged(row.ui, "deleted");

const byParent = new WeakMap<Rows, Map<string, Array<Row>>>();

const below = (rows: Rows, parentId: string) => {
  let index = byParent.get(rows);

  if (index === undefined) {
    index = new Map<string, Array<Row>>();

    for (const row of rows.values()) {
      if (row.parent === null || row.parent === undefined) {
        continue;
      }

      const children = index.get(row.parent);

      if (children === undefined) {
        index.set(row.parent, [row]);
      } else {
        children.push(row);
      }
    }

    for (const children of index.values()) {
      children.sort(newest);
    }

    byParent.set(rows, index);
  }

  return index.get(parentId) ?? [];
};

export const childrenOf = (rows: Rows, parentId: string) => below(rows, parentId).filter(alive);

export const captainsOf = (rows: Rows) =>
  [...rows.values()]
    .filter((row) => row.kind === "captain" && row.settled !== true && alive(row))
    .toSorted(newest);

export const threadsOf = (rows: Rows, captainId: string) =>
  childrenOf(rows, captainId).filter((row) => row.kind === "session");

export const subagentsOf = (rows: Rows, parentId: string) =>
  childrenOf(rows, parentId).filter((row) => row.kind === "subagent");

export const crewOf = (rows: Rows, rootId: string) => {
  const crew: Array<Row> = [];

  for (const child of below(rows, rootId)) {
    if (alive(child)) {
      crew.push(child);
    }

    for (const member of below(rows, child.id)) {
      if (alive(member)) {
        crew.push(member);
      }
    }
  }

  return crew;
};

export const crewSpend: (rows: Rows, rootId: string) => Spend | null = (rows, rootId) => {
  const pending = new Set([rootId]);
  const spends: Array<Spend> = [];

  for (const id of pending) {
    for (const child of below(rows, id)) {
      pending.add(child.id);
    }

    const spend = rows.get(id)?.spend;

    if (spend !== undefined && spend !== null) {
      spends.push(spend);
    }
  }

  return spends.length === 0
    ? null
    : {
        dollars: spends.reduce((sum, spend) => sum + spend.dollars, 0),
        tokens: spends.reduce((sum, spend) => sum + spend.tokens, 0),
        estimated: spends.some((spend) => spend.estimated),
      };
};

export const spentLabel = ({ dollars, estimated }: Spend) => {
  const amount =
    dollars > 0 && dollars < 0.005 ? "<$0.01" : `$${dollars.toFixed(dollars < 10 ? 2 : 0)}`;

  return estimated ? `~${amount}` : amount;
};

const TOKEN_UNITS = [
  [1e12, "T"],
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "K"],
] as const;

export const tokensLabel = (tokens: number) => {
  if (tokens < 100) {
    return Math.round(tokens).toString();
  }

  for (const [size, unit] of TOKEN_UNITS) {
    if (tokens >= size * 0.9995 || (unit === "K" && tokens >= 100)) {
      const rounded = Math.round((tokens / size) * 10) / 10;

      return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}${unit}`;
    }
  }

  return Math.round(tokens).toString();
};

const topicOf = (text: string) =>
  firstLine(text)
    .replace(/^\s*(?:#+|>|[*-]|\d+[.)])\s+/u, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

export const captainSubtitle = (row: Row, crew: ReadonlyArray<Row>) => {
  const summary = subtitleText(row.activity) || subtitleText(row.summary);

  if (summary !== "") {
    return summary.replace(/^\*\*([^*]+)\*\*(?=\s|$)/u, "$1");
  }

  const [thread] = crew
    .filter(
      (child) =>
        child.kind === "session" &&
        child.parent === row.id &&
        child.settled !== true &&
        alive(child) &&
        !untitled(child.title),
    )
    .toSorted(newest);

  return subtitleText(thread?.title) || subtitleText(topicOf(row.prompt));
};

export const ORPHANED_AFTER = 60_000;

export const orphaned = (row: Row, now: number) =>
  Ui.guards.new(row.ui) && row.rev === 0 && now - row.updated > ORPHANED_AFTER;
