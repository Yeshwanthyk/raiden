import { SQLiteWorkspaceProvider } from "@cloudflare/computer";
import type { Workspace } from "@cloudflare/computer";
import { createGitClient } from "@cloudflare/computer/git";
import type { GitClientFactory } from "@cloudflare/computer/git";
import { Predicate } from "effect";
import { ROOT, unkept } from "./root.ts";

export const MAX_UNTRACKED = 5000;

export const MAX_LISTED = 20_000;

type Listing = Awaited<ReturnType<SQLiteWorkspaceProvider["readdir"]>>;

type Entry = Listing[number];

type Tracked = () => Promise<ReadonlySet<string>>;

const nameOf = (entry: Entry) => (Predicate.isString(entry) ? entry : entry.name);

const INTERNAL = `${ROOT}/.git`;

const internal = (path: string) => path === INTERNAL || path.startsWith(`${INTERNAL}/`);

const withParents = (paths: ReadonlyArray<string>) => {
  const all = new Set<string>();

  for (const path of paths) {
    let at = `${ROOT}/${path}`;

    while (at !== ROOT && !all.has(at)) {
      all.add(at);
      at = at.slice(0, at.lastIndexOf("/"));
    }
  }

  return all;
};

class ProjectTree extends SQLiteWorkspaceProvider {
  readonly #tracked: Tracked;

  constructor(source: SQLiteWorkspaceProvider, tracked: Tracked) {
    super(source.db, { now: source.now });
    this.#tracked = tracked;
  }

  override async readdir(path: string, options?: { withFileTypes?: boolean }) {
    const found = await super.readdir(path, options);

    if (internal(path) || !found.some((entry) => unkept(nameOf(entry)))) {
      return found;
    }

    const tracked = await this.#tracked();

    const names: Array<string> = [];

    const entries: Array<Exclude<Entry, string>> = [];

    for (const entry of found) {
      const name = nameOf(entry);

      if (!unkept(name) || tracked.has(`${path}/${name}`)) {
        if (Predicate.isString(entry)) {
          names.push(entry);
        } else {
          entries.push(entry);
        }
      }
    }

    return options?.withFileTypes === true ? entries : names;
  }
}

class BoundedTree extends ProjectTree {
  readonly #known: ReadonlySet<string>;

  #untracked = 0;

  #listed = 0;

  constructor(source: SQLiteWorkspaceProvider, known: ReadonlySet<string>) {
    super(source, async () => known);
    this.#known = known;
  }

  full() {
    return this.#untracked > MAX_UNTRACKED || this.#listed > MAX_LISTED;
  }

  override async readdir(path: string, options?: { withFileTypes?: boolean }) {
    const found = await super.readdir(path, options);

    if (internal(path)) {
      return found;
    }

    for (const entry of found) {
      if (!this.#known.has(`${path}/${nameOf(entry)}`)) {
        this.#listed += 1;
      }
    }

    return this.full() ? [] : found;
  }

  override async lstat(path: string, options?: { bigint?: boolean }) {
    if (!internal(path) && !this.#known.has(path)) {
      this.#untracked += 1;
    }

    if (this.full()) {
      throw new Error("The tree holds too many untracked files to read.");
    }

    return super.lstat(path, options);
  }
}

const trackedIn = async (ws: Pick<Workspace, "provider">) =>
  withParents(
    await createGitClient()({ ws })
      .lsFiles({ dir: ROOT })
      .catch(() => []),
  );

export const projectGit = (fetcher: typeof fetch) => {
  const factory: GitClientFactory = ({ ws, ...rest }) =>
    createGitClient({ fetch: fetcher })({
      ws: { provider: () => new ProjectTree(ws.provider(), async () => trackedIn(ws)) },
      ...rest,
    });

  return factory;
};

export const projectTree = async (workspace: Workspace) => {
  const tree = new BoundedTree(workspace.provider(), await trackedIn(workspace));

  return {
    git: createGitClient()({ ws: { provider: () => tree } }),
    full: () => tree.full(),
  };
};
