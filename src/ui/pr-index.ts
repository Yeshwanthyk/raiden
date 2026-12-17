import { displayName } from "../protocol/list.ts";
import type { Row } from "../protocol/home.ts";
import { PrEntry } from "../protocol/session.ts";
import type { PrList } from "../protocol/session.ts";

export type LoadedPrs =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "loaded"; readonly list: PrList };

export type PullSelection = { readonly session: string; readonly number: number };

export type Pull = {
  entry: PrEntry;
  owner: Row | undefined;
  readonly local: boolean;
  readonly sources: Array<Row>;
};

const updated = ({ entry }: Pull) => (PrEntry.guards.available(entry) ? entry.pr.updatedAt : "");

export const pullIndex = (
  session: LoadedPrs,
  crew: ReadonlyArray<Row>,
  results: ReadonlyMap<string, LoadedPrs>,
) => {
  const pulls = new Map<string, Pull>();
  const failures: Array<{ row: Row | undefined; detail: string }> = [];
  let loading = false;

  const add = (loaded: LoadedPrs | undefined, row?: Row) => {
    if (!loaded || loaded.state === "loading") {
      loading = true;

      return;
    }

    if (loaded.state === "failed") {
      failures.push({ row, detail: loaded.detail });

      return;
    }

    for (const entry of loaded.list.entries) {
      const key = entry.url.toLowerCase();
      const existing = pulls.get(key);

      if (!existing) {
        pulls.set(key, { entry, owner: row, local: !row, sources: row ? [row] : [] });
      } else if (row) {
        existing.sources.push(row);

        if (PrEntry.guards.unavailable(existing.entry) && PrEntry.guards.available(entry)) {
          existing.entry = entry;
          existing.owner = row;
        }
      }
    }
  };

  add(session);

  for (const row of crew) {
    add(results.get(row.id), row);
  }

  const active: Array<Pull> = [];
  const history: Array<Pull> = [];
  const unknown: Array<Pull> = [];

  for (const pull of pulls.values()) {
    const { entry } = pull;

    if (PrEntry.guards.unavailable(entry)) {
      unknown.push(pull);
    } else if (entry.pr.state === "merged" || entry.pr.state === "closed") {
      history.push(pull);
    } else {
      active.push(pull);
    }
  }

  active.sort((a, b) => Number(b.local) - Number(a.local) || updated(b).localeCompare(updated(a)));
  history.sort((a, b) => updated(b).localeCompare(updated(a)));

  return { count: pulls.size, active, history, unknown, failures, loading };
};

export const matchesPull = ({ entry, sources, local }: Pull, query: string) => {
  const needle = query.trim().toLowerCase();

  if (!needle) {
    return true;
  }

  const terms = [`#${entry.number}`, local ? "this session" : "", ...sources.map(displayName)];

  if (PrEntry.guards.available(entry)) {
    terms.push(entry.pr.title, entry.pr.state);
  }

  return terms.some((term) => term.toLowerCase().includes(needle));
};
