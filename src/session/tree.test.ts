import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { commit, Diff, diff, inspect } from "./git.ts";
import { filesIn } from "./read.ts";
import { MAX_UNTRACKED } from "./tree.ts";
import { openWorkspace, ROOT } from "./workspace.ts";

const SEED = { name: "seed", email: "seed@example.com" };

const inTree = async <A>(
  session: string,
  files: ReadonlyArray<string>,
  use: (workspace: ReturnType<typeof openWorkspace>, base: string) => Promise<A>,
) =>
  runInDurableObject(env.Session.getByName(session), async (_, state) => {
    const workspace = openWorkspace(state.storage, fetch);

    await workspace.fs.mkdir(ROOT, { recursive: true });
    await workspace.git.init({ dir: ROOT, defaultBranch: "main" });
    await write(workspace, files);
    await workspace.git.add({ dir: ROOT, paths: [...files] });

    const made = await workspace.git.commit({ dir: ROOT, message: "seed", author: SEED });

    return use(workspace, made.oid);
  });

const write = async (
  workspace: ReturnType<typeof openWorkspace>,
  files: ReadonlyArray<string>,
  text = "seeded\n",
) => {
  for (const file of files) {
    const path = `${ROOT}/${file}`;

    await workspace.fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await workspace.fs.writeFile(path, text);
  }
};

describe("the project tree", () => {
  it("leaves installed packages out of status, changes and commits", async () => {
    const seen = await inTree("tree-store", ["README.md"], async (workspace, base) => {
      await write(workspace, [
        ".pnpm-store/v10/files/00/aa",
        "node_modules/left/index.js",
        "apps/web/node_modules/right/index.js",
      ]);

      const status = await workspace.git.status({ dir: ROOT });
      const clean = await inspect(workspace, base);

      await write(workspace, ["apps/web/main.ts"]);

      const edited = await inspect(workspace, base);
      const made = await commit(workspace, base, "ship");

      return {
        status,
        clean,
        edited,
        ok: made.ok,
        files: await workspace.git.lsFiles({ dir: ROOT }),
      };
    });

    expect(seen).toStrictEqual({
      status: [],
      clean: { changes: false, ahead: false },
      edited: { changes: true, ahead: false },
      ok: true,
      files: ["README.md", "apps/web/main.ts"],
    });
  });

  it("keeps a repository's own committed node_modules", async () => {
    const tracked = "vendored/node_modules/left/index.js";

    const seen = await inTree("tree-tracked", ["README.md", tracked], async (workspace, base) => {
      const clean = await inspect(workspace, base);

      await write(workspace, [tracked], "edited, and longer\n");

      const edited = await workspace.git.status({ dir: ROOT });
      const made = await commit(workspace, base, "ship");

      return {
        clean,
        edited: edited.map((row) => row.path),
        ok: made.ok,
        after: await workspace.git.status({ dir: ROOT }),
      };
    });

    expect(seen).toStrictEqual({
      clean: { changes: false, ahead: false },
      edited: [tracked],
      ok: true,
      after: [],
    });
  });

  it("commits every kind of change", async () => {
    const seen = await inTree(
      "tree-kinds",
      ["edited", "deleted", "unstaged", "restored", "unindexed", "folder"],
      async (workspace, base) => {
        await write(workspace, ["edited", "unstaged", "restored", "added", "staged"], "first\n");
        await workspace.git.add({ dir: ROOT, paths: ["unstaged", "restored", "staged"] });
        await write(workspace, ["unstaged", "staged"], "second, longer\n");
        await write(workspace, ["restored"]);
        await workspace.fs.rm(`${ROOT}/deleted`);
        await workspace.git.rm({ dir: ROOT, paths: ["unindexed"] });
        await workspace.fs.rm(`${ROOT}/folder`);
        await write(workspace, ["folder/inside"]);

        const made = await commit(workspace, base, "ship");

        return {
          ok: made.ok,
          after: await workspace.git.status({ dir: ROOT }),
          files: await workspace.git.lsFiles({ dir: ROOT }),
        };
      },
    );

    expect(seen).toStrictEqual({
      ok: true,
      after: [],
      files: ["added", "edited", "folder/inside", "restored", "staged", "unindexed", "unstaged"],
    });
  });

  it("stops at its limit and refuses to ship what it did not read", async () => {
    const seen = await inTree("tree-limit", ["README.md"], async (workspace, base) => {
      await write(
        workspace,
        Array.from({ length: MAX_UNTRACKED + 50 }, (_, at) => `out/${at}`),
      );

      const inspected = await inspect(workspace, base);
      const refused = await commit(workspace, base, "ship");

      await write(workspace, [".gitignore"], "out\n");

      return { inspected, refused, shipped: (await commit(workspace, base, "ship")).ok };
    });

    expect(seen).toStrictEqual({
      inspected: { changes: true, ahead: false },
      refused: { ok: false, reason: "too_many_files" },
      shipped: true,
    });
  });
});

const NASTY = [
  "Index: c.md",
  "@@ -1,1 +1,1 @@",
  "--- a",
  "+++ b",
  "a\rIndex: d.md",
  "",
  "end",
].join("\n");

describe("a diff", () => {
  it("says clean, then lists every changed file with git's own counts", async () => {
    const seen = await inTree(
      "diff-kinds",
      ["edited", "deleted", "same"],
      async (workspace, base) => {
        const clean = await diff(workspace, base);

        await write(workspace, ["edited", "dir/added"], NASTY);
        await write(workspace, ["empty"], "");
        await workspace.fs.rm(`${ROOT}/deleted`);

        const made = await commit(workspace, base, "work");

        await write(workspace, ["after"], "later\n");

        return {
          clean,
          ok: made.ok,
          changed: await diff(workspace, base),
          summary: await workspace.git.diffSummary({ dir: ROOT, ref: base }),
        };
      },
    );

    expect(seen.ok).toBe(true);
    expect(seen.clean).toStrictEqual(Diff.cases.clean.make({}));

    const patch = Diff.guards.changed(seen.changed) ? seen.changed.patch : "";

    expect(
      filesIn(patch).map(({ path, additions, deletions }) => ({ path, additions, deletions })),
    ).toStrictEqual(
      seen.summary.map(({ path, insertions, deletions }) => ({
        path,
        additions: insertions,
        deletions,
      })),
    );
    expect(seen.summary.map((each) => each.path)).toStrictEqual([
      "after",
      "deleted",
      "dir/added",
      "edited",
      "empty",
    ]);
  });

  it("never passes a tree it could not read as clean", async () => {
    const seen = await inTree("diff-full", ["README.md"], async (workspace, base) => {
      const failed = await diff(workspace, "0".repeat(40));

      await write(
        workspace,
        Array.from({ length: MAX_UNTRACKED + 50 }, (_, at) => `out/${at}`),
      );

      return { failed, full: await diff(workspace, base) };
    });

    expect(seen).toStrictEqual({
      failed: Diff.cases.unreadable.make({ reason: "failed" }),
      full: Diff.cases.unreadable.make({ reason: "too_many_files" }),
    });
  });
});
