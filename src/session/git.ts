import type { Workspace } from "@cloudflare/computer";
import { Schema } from "effect";
import type { ShipFailure } from "./state.ts";
import { projectTree } from "./tree.ts";
import { ROOT } from "./workspace.ts";

const AUTHOR = { name: "raiden", email: "raiden@users.noreply.github.com" };

const BATCH = 200;

const remote = (repo: string) => `https://github.com/${repo}.git`;

export const clone = async (workspace: Workspace, repo: string, branch: string) => {
  try {
    await workspace.fs.rm(ROOT, { recursive: true, force: true });
    await workspace.git.clone({ url: remote(repo), dir: ROOT, singleBranch: true, noTags: true });

    const defaultBranch = await workspace.git.currentBranch({ dir: ROOT });

    if (defaultBranch === undefined) {
      return { ok: false, reason: `${repo} has no default branch to start from.` } as const;
    }

    await workspace.git.branch({ dir: ROOT, name: branch, checkout: true });

    const head = await workspace.git.revParse({ dir: ROOT, ref: "HEAD" });

    return { ok: true, head, defaultBranch } as const;
  } catch (error) {
    return { ok: false, reason: String(error) } as const;
  }
};

const changesIn = async (workspace: Workspace) => {
  const tree = await projectTree(workspace);

  try {
    const status = await tree.git.status({ dir: ROOT });

    return { status, full: tree.full() };
  } catch (error) {
    if (!tree.full()) {
      throw error;
    }

    return { status: [], full: true };
  }
};

const read = async (workspace: Workspace, base: string) => {
  const { status, full } = await changesIn(workspace);

  const head = await workspace.git.revParse({ dir: ROOT, ref: "HEAD" });

  return { changes: full || status.length > 0, ahead: head !== base };
};

export const inspect = async (workspace: Workspace, base: string) => {
  try {
    return await read(workspace, base);
  } catch {
    return { changes: false, ahead: false };
  }
};

export const unshipped = async (workspace: Workspace, base: string) => {
  try {
    const { changes, ahead } = await read(workspace, base);

    return changes || ahead ? ("changed" as const) : ("clean" as const);
  } catch {
    return "unreadable" as const;
  }
};

export const Diff = Schema.TaggedUnion({
  clean: {},
  changed: { patch: Schema.String },
  unreadable: { reason: Schema.Literals(["too_many_files", "failed"]) },
});

export const diff = async (workspace: Workspace, base: string) => {
  const tree = await projectTree(workspace);

  const unreadable = () =>
    Diff.cases.unreadable.make({ reason: tree.full() ? "too_many_files" : "failed" });

  try {
    const patch = await tree.git.diff({ dir: ROOT, ref: base });

    if (tree.full()) {
      return unreadable();
    }

    return patch === "" ? Diff.cases.clean.make({}) : Diff.cases.changed.make({ patch });
  } catch {
    return unreadable();
  }
};

const failure = (text: string) => {
  const reason: typeof ShipFailure.Type = /\b429\b|rate limit/iu.test(text)
    ? "rate_limited"
    : /\b40[134]\b|forbidden|unauthori[sz]ed/iu.test(text)
      ? "refused"
      : "error";

  return reason;
};

const stage = async (workspace: Workspace, status: ReadonlyArray<{ readonly path: string }>) => {
  for (let at = 0; at < status.length; at += BATCH) {
    const present: Array<string> = [];
    const gone: Array<string> = [];

    for (const { path } of status.slice(at, at + BATCH)) {
      const stat = await workspace.fs.lstat(`${ROOT}/${path}`).catch(() => undefined);

      (stat === undefined || stat.isDirectory ? gone : present).push(path);
    }

    await workspace.git.rm({ dir: ROOT, paths: gone });
    await workspace.git.add({ dir: ROOT, paths: present });
  }
};

export const commit = async (workspace: Workspace, base: string, message: string) => {
  try {
    const { status, full } = await changesIn(workspace);

    if (full) {
      return { ok: false, reason: "too_many_files" } as const;
    }

    if (status.length > 0) {
      await stage(workspace, status);

      const made = await workspace.git.commit({ dir: ROOT, message, author: AUTHOR });

      return { ok: true, head: made.oid } as const;
    }

    const head = await workspace.git.revParse({ dir: ROOT, ref: "HEAD" });

    return head === base
      ? ({ ok: false, reason: "rejected" } as const)
      : ({ ok: true, head } as const);
  } catch (error) {
    return { ok: false, reason: failure(String(error)) } as const;
  }
};

export const push = async (workspace: Workspace, repo: string, branch: string) => {
  try {
    const pushed = await workspace.git.push({
      dir: ROOT,
      url: remote(repo),
      ref: branch,
      remoteRef: branch,
    });

    return pushed.ok
      ? ({ ok: true } as const)
      : ({ ok: false, reason: failure(pushed.error ?? "") } as const);
  } catch (error) {
    return { ok: false, reason: failure(String(error)) } as const;
  }
};
