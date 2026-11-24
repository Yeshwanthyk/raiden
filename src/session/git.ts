import type { Workspace } from "@cloudflare/computer";
import type { ShipFailure } from "./state.ts";
import { ROOT } from "./workspace.ts";

const AUTHOR = { name: "raiden", email: "raiden@users.noreply.github.com" };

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

export const ahead = async (workspace: Workspace, base: string) =>
  workspace.git.revParse({ dir: ROOT, ref: "HEAD" }).then(
    (head) => head !== base,
    () => false,
  );

export const inspect = async (workspace: Workspace, base: string) => {
  try {
    const status = await workspace.git.status({ dir: ROOT });

    const head = await workspace.git.revParse({ dir: ROOT, ref: "HEAD" });

    return { changes: status.length > 0, ahead: head !== base };
  } catch {
    return { changes: false, ahead: false };
  }
};

export const diff = async (workspace: Workspace, base: string) => {
  try {
    return await workspace.git.diff({ dir: ROOT, ref: base });
  } catch {
    return "";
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

export const commit = async (workspace: Workspace, base: string, message: string) => {
  try {
    const status = await workspace.git.status({ dir: ROOT });

    if (status.length > 0) {
      await workspace.git.add({ dir: ROOT, paths: [], all: true });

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
