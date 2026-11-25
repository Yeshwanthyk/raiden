import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { open, seedCheckout } from "../../tools/sandbox/seed.ts";
import type { Opened } from "../../tools/sandbox/seed.ts";
import { Diff } from "./diff.ts";
import { commit, diff, inspect, unshipped } from "./git.ts";
import { openLegacy } from "./legacy.ts";
import { filesIn } from "./read.ts";
import { ROOT } from "./root.ts";
import { MAX_UNTRACKED } from "./tree.ts";
import { openWorkspace } from "./workspace.ts";

const SEED = { name: "seed", email: "seed@example.com" };

type Workspace = ReturnType<typeof openWorkspace>;

const write = async (workspace: Workspace, paths: ReadonlyArray<string>, text = "seeded\n") => {
  for (const path of paths) {
    const at = `${ROOT}/${path}`;

    await workspace.fs.mkdir(at.slice(0, at.lastIndexOf("/")), { recursive: true });
    await workspace.fs.writeFile(at, text);
  }
};

const inLegacy = async <A>(
  session: string,
  use: (opened: Opened, workspace: Workspace, base: string) => Promise<A>,
) => {
  const repo = `scripted/${session}`;

  const origin = await seedCheckout(`${session}-origin`, repo);

  return runInDurableObject(env.Session.getByName(session), async (_, state) => {
    const workspace = openWorkspace(state.storage, fetch);

    await workspace.fs.mkdir(ROOT, { recursive: true });
    await workspace.git.init({ dir: ROOT, defaultBranch: "main" });
    await write(workspace, ["README.md"], "# seeded\n");
    await workspace.git.add({ dir: ROOT, paths: ["README.md"] });

    const made = await workspace.git.commit({ dir: ROOT, message: "seed", author: SEED });

    const old = openLegacy(workspace);

    const opened = open(state, () => ({
      repo,
      branch: `raiden/${session}`,
      base: origin,
      defaultBranch: "main",
      old,
    }));

    return use(opened, workspace, made.oid);
  });
};

describe("a session from before its checkout lived in the sandbox", () => {
  it("answers what changed without waking a sandbox", async () => {
    const seen = await inLegacy("legacy-reads", async ({ checkout }, workspace, base) => {
      const clean = [await inspect(checkout, base), await diff(checkout, base)];

      const before = await unshipped(checkout, base);

      await write(workspace, ["README.md"], "# edited, and longer\n");
      await write(workspace, ["added", "node_modules/left/index.js"]);

      const changed = await diff(checkout, base);

      return {
        clean,
        before,
        inspected: await inspect(checkout, base),
        after: await unshipped(checkout, base),
        files: Diff.guards.changed(changed)
          ? filesIn(changed.patch).map(
              ({ path, additions, deletions }) => `${path} +${additions} -${deletions}`,
            )
          : [],
        running: checkout.sandbox.running(),
      };
    });

    expect(seen).toStrictEqual({
      clean: [{ changes: false, ahead: false }, Diff.cases.clean.make({})],
      before: "clean",
      inspected: { changes: true, ahead: false },
      after: "changed",
      files: ["README.md +1 -1", "added +1 -0"],
      running: false,
    });
  });

  it("never passes a tree it could not read as clean", async () => {
    const seen = await inLegacy("legacy-full", async ({ checkout }, workspace, base) => {
      const failed = await diff(checkout, "0".repeat(40));

      await write(
        workspace,
        Array.from({ length: MAX_UNTRACKED + 50 }, (_, at) => `out/${at}`),
      );

      return { failed, full: await diff(checkout, base), shipped: await unshipped(checkout, base) };
    });

    expect(seen).toStrictEqual({
      failed: Diff.cases.unreadable.make({ reason: "failed" }),
      full: Diff.cases.unreadable.make({ reason: "too_many_files" }),
      shipped: "changed",
    });
  });

  it("moves into a sandbox with every file, saves there, and ships", async () => {
    const seen = await inLegacy("legacy-moves", async (opened, workspace) => {
      const { checkout, run } = opened;

      await workspace.fs.rm(`${ROOT}/README.md`);
      await write(workspace, ["src/added.ts", "with space.txt"]);
      await workspace.fs.writeFile(`${ROOT}/tool.sh`, "#!/bin/sh\n", { mode: 0o755 });

      const moved = await run(
        "cd /workspace && git status --porcelain -uall && git branch --show-current",
      );

      const mode = await run("test -x /workspace/tool.sh && echo executable");

      await checkout.destroy();

      const again = await run("cd /workspace && git status --porcelain -uall");

      const row = checkout.saved();

      const made = await commit(checkout, row?.base ?? "", "ship");

      return { moved, mode, again, old: checkout.legacy() === undefined, ok: made.ok };
    });

    const status = ' D README.md\n?? src/added.ts\n?? tool.sh\n?? "with space.txt"';

    expect(seen).toStrictEqual({
      moved: `${status.trim()}\nraiden/legacy-moves`,
      mode: "executable",
      again: status.trim(),
      old: true,
      ok: true,
    });
  });

  it("stays as it was when the sandbox cannot take it, and moves the next time", async () => {
    const seen = await inLegacy("legacy-retry", async ({ checkout, read }, workspace) => {
      await write(workspace, ["README.md"], "# edited\n");

      const waking = checkout.wake().then(
        () => "moved",
        () => "failed",
      );

      await checkout.sandbox.destroy();

      const first = await waking;

      const kept = checkout.legacy() !== undefined;

      return { first, kept, readme: await read("README.md") };
    });

    expect(seen).toStrictEqual({ first: "failed", kept: true, readme: "# edited\n" });
  });
});
