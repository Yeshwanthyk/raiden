import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import type { Opened } from "../../tools/sandbox/seed.ts";
import { Diff } from "./diff.ts";
import { clone, commit, diff, inspect, parseHead, probeHead, push, unshipped } from "./git.ts";
import { filesIn } from "./read.ts";
import { MAX_UNTRACKED } from "./tree.ts";

const write = async ({ files }: Opened, paths: ReadonlyArray<string>, text = "seeded\n") => {
  await files.land(
    paths.map((path) => ({
      kind: "file",
      path,
      mode: 0o644,
      bytes: new TextEncoder().encode(text),
    })),
  );
};

const git = async ({ run }: Opened, args: string) => run(`git -C /workspace ${args}`);

const tracked = async (opened: Opened) => (await git(opened, "ls-files")).split("\n");

const inTree = async <A>(
  session: string,
  paths: ReadonlyArray<string>,
  use: (opened: Opened, base: string) => Promise<A>,
) => {
  const origin = await seedCheckout(session);

  return inCheckout(session, async (opened) => {
    if (paths.length === 0) {
      return use(opened, origin);
    }

    await write(opened, paths);
    await git(opened, `add -f ${paths.join(" ")}`);
    await git(opened, "commit -qm seed");

    const base = await git(opened, "rev-parse HEAD");

    opened.rebase(base);

    return use(opened, base);
  });
};

const MANY = Array.from({ length: MAX_UNTRACKED + 50 }, (_, at) => `out/${at}`);

const full = async ({ run }: Opened) =>
  run(`mkdir -p /workspace/out && cd /workspace/out && touch $(seq 1 ${MANY.length})`);

const pkt = (line: string) => `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;

describe("a clone", () => {
  it("keeps git's own reason when the repository refuses it", async () => {
    const seen = await inCheckout("clone-refused", async ({ checkout }) => [
      await clone(checkout, "elsewhere/missing", "raiden/x"),
      await clone(checkout, "scripted/empty-repo", "raiden/x"),
      await unshipped(checkout, "0".repeat(40)),
    ]);

    expect(seen).toStrictEqual([
      {
        ok: false,
        reason:
          "Repository not found.\nrepository 'https://github.com/elsewhere/missing.git/' not found",
      },
      { ok: false, reason: "scripted/empty-repo has no default branch to start from." },
      "unreadable",
    ]);
  });

  it("parses HEAD and default branch from smart-HTTP info/refs", () => {
    const sha = "a".repeat(40);

    const body = `${pkt("# service=git-upload-pack\n")}0000${pkt(`${sha} HEAD\0multi_ack symref=HEAD:refs/heads/main agent=git/2.47\n`)}0000`;

    expect(parseHead(body)).toStrictEqual({ head: sha, defaultBranch: "main" });
    expect(parseHead(`${pkt("# service=git-upload-pack\n")}00000000`)).toBeUndefined();
    expect(parseHead("not-a-pkt-line")).toBeUndefined();
  });

  it("names itself when it asks GitHub for AGENTS.md, which GitHub refuses otherwise", async () => {
    const sha = "a".repeat(40);

    const refs = `${pkt("# service=git-upload-pack\n")}0000${pkt(`${sha} HEAD\0symref=HEAD:refs/heads/main\n`)}0000`;

    const fetch = async (request: Request) => {
      if (request.url.includes("/info/refs")) {
        return new Response(refs);
      }

      return request.headers.has("user-agent")
        ? new Response("REPO-RULE")
        : new Response("Please make sure your request has a User-Agent header", { status: 403 });
    };

    expect(await probeHead({ fetch }, "scripted/repo")).toStrictEqual({
      head: sha,
      defaultBranch: "main",
      agents: "REPO-RULE",
    });
  });

  it("clones sparsely, preserves scope across wake, and records timings", async () => {
    const seen = await inCheckout("clone-sparse", async ({ checkout, run }) => {
      const cloned = await clone(checkout, "scripted/repo", "raiden/sparse", ["."]);

      const first = checkout.timings().lastClone;

      const root = await run("ls -1 /workspace");

      await checkout.destroy();
      await checkout.wake();

      const woke = checkout.timings().lastWake;

      const after = await run("ls -1 /workspace");

      return { cloned, first, woke, root, after };
    });

    expect(seen.cloned.ok).toBe(true);
    expect(seen.first?.mode).toBe("sparse");
    expect(seen.first?.paths).toBe(1);
    expect(seen.woke?.sparse).toBe(true);
    expect(seen.root).toContain("README.md");
    expect(seen.after).toBe(seen.root);
  });

  it("defers container startup until first wake with no false restart notice", async () => {
    const head = await seedCheckout("clone-lazy-seed");

    const seen = await inCheckout("clone-lazy", async ({ checkout, run }) => {
      checkout.deferred("scripted/clone-lazy-seed", "raiden/lazy", head, "main", 42, "# Agents\n");

      const beforeRunning = checkout.sandbox.running();

      const cloneTiming = checkout.timings().lastClone;

      const agents = checkout.saved()?.agents;

      await checkout.wake();

      const notice = checkout.notice();

      const branch = await run("git -C /workspace rev-parse --abbrev-ref HEAD");

      return { beforeRunning, cloneTiming, agents, notice, branch };
    });

    expect(seen.beforeRunning).toBe(false);
    expect(seen.cloneTiming?.mode).toBe("lazy");
    expect(seen.cloneTiming?.ms).toBe(42);
    expect(seen.agents).toBe("# Agents\n");
    expect(Option.isNone(seen.notice)).toBe(true);
    expect(seen.branch).toBe("raiden/lazy");
  });
});

describe("the project tree", () => {
  it("leaves installed packages out of changes and commits", async () => {
    const seen = await inTree("tree-store", [], async (opened, base) => {
      await write(opened, [
        ".pnpm-store/v10/files/00/aa",
        "node_modules/left/index.js",
        "apps/web/node_modules/right/index.js",
      ]);

      const clean = await unshipped(opened.checkout, base);

      await write(opened, ["apps/web/main.ts"]);

      const edited = await unshipped(opened.checkout, base);

      const made = await commit(opened.checkout, base, "ship");

      return { clean, edited, ok: made.ok, files: await tracked(opened) };
    });

    expect(seen).toStrictEqual({
      clean: "clean",
      edited: "changed",
      ok: true,
      files: ["README.md", "apps/web/main.ts"],
    });
  });

  it("keeps a repository's own committed node_modules", async () => {
    const own = "vendored/node_modules/left/index.js";

    const seen = await inTree("tree-tracked", [own], async (opened, base) => {
      const clean = await unshipped(opened.checkout, base);

      await write(opened, [own], "edited, and longer\n");

      const made = await commit(opened.checkout, base, "ship");

      return {
        clean,
        ok: made.ok,
        shipped: await git(opened, `diff --name-only ${base} HEAD`),
        after: await git(opened, "status --porcelain"),
      };
    });

    expect(seen).toStrictEqual({ clean: "clean", ok: true, shipped: own, after: "" });
  });

  it("commits every kind of change", async () => {
    const seen = await inTree(
      "tree-kinds",
      ["edited", "deleted", "unstaged", "restored", "unindexed", "folder"],
      async (opened, base) => {
        await write(opened, ["edited", "unstaged", "restored", "added", "staged"], "first\n");
        await git(opened, "add unstaged restored staged");
        await write(opened, ["unstaged", "staged"], "second, longer\n");
        await write(opened, ["restored"]);
        await git(opened, "rm -q --cached unindexed");
        await opened.run("cd /workspace && rm deleted folder && mkdir folder");
        await write(opened, ["folder/inside"]);

        const made = await commit(opened.checkout, base, "ship");

        return {
          ok: made.ok,
          after: await git(opened, "status --porcelain"),
          files: await tracked(opened),
        };
      },
    );

    expect(seen).toStrictEqual({
      ok: true,
      after: "",
      files: [
        "README.md",
        "added",
        "edited",
        "folder/inside",
        "restored",
        "staged",
        "unindexed",
        "unstaged",
      ],
    });
  });

  it("stops at its limit and refuses to ship what it did not read", async () => {
    const seen = await inTree("tree-limit", [], async (opened, base) => {
      await full(opened);
      opened.checkout.touch();
      await opened.checkout.save();

      const inspected = await inspect(opened.checkout, base);

      const refused = await commit(opened.checkout, base, "ship");

      await write(opened, [".gitignore"], "out\n");

      return { inspected, refused, shipped: (await commit(opened.checkout, base, "ship")).ok };
    });

    expect(seen).toStrictEqual({
      inspected: { changes: true, ahead: false },
      refused: { ok: false, reason: "too_many_files" },
      shipped: true,
    });
  });

  it("refuses to ship a tree with nothing in it to ship", async () => {
    const seen = await inTree("tree-empty", [], async ({ checkout }, base) =>
      commit(checkout, base, "ship"),
    );

    expect(seen).toStrictEqual({ ok: false, reason: "rejected" });
  });

  it("pushes the head the ship committed, not what the branch holds by then", async () => {
    const seen = await inTree("tree-push", [], async (opened, base) => {
      await write(opened, ["first"]);

      const made = await commit(opened.checkout, base, "ship");

      const head = made.ok ? made.head : "";

      await write(opened, ["second"]);
      await git(opened, "add -A");
      await git(opened, "commit -qm later");

      const pushed = await push(
        opened.checkout,
        "scripted/tree-push",
        "raiden/tree-push",
        head,
        "fast-forward",
      );

      const there = await git(opened, "ls-remote origin refs/heads/raiden/tree-push");

      return { pushed, same: there.startsWith(head) && head !== "" };
    });

    expect(seen).toStrictEqual({ pushed: { ok: true }, same: true });
  });

  it("refuses to rewrite the branch until its pull request has merged, then replaces it", async () => {
    const seen = await inTree("tree-replace", [], async (opened, base) => {
      const branch = "raiden/tree-replace";

      const shipped = async (path: string) => {
        await write(opened, [path]);

        const made = await commit(opened.checkout, base, "ship");

        return made.ok ? made.head : "";
      };

      const first = await shipped("first");

      await push(opened.checkout, "scripted/tree-replace", branch, first, "fast-forward");
      await git(opened, `reset -q --hard ${base}`);

      const second = await shipped("second");

      const kept = await push(
        opened.checkout,
        "scripted/tree-replace",
        branch,
        second,
        "fast-forward",
      );

      const replaced = await push(
        opened.checkout,
        "scripted/tree-replace",
        branch,
        second,
        "replace",
      );

      const there = await git(opened, `ls-remote origin refs/heads/${branch}`);

      return { kept, replaced, moved: there.startsWith(second) && second !== first };
    });

    expect(seen).toStrictEqual({
      kept: { ok: false, reason: "rejected" },
      replaced: { ok: true },
      moved: true,
    });
  });
});

const NASTY = [
  "diff --git a/c.md b/c.md",
  "Index: c.md",
  "@@ -1,1 +1,1 @@",
  "--- a",
  "+++ b",
  "a\rdiff --git a/d.md b/d.md",
  "",
  "end",
].join("\n");

describe("a diff", () => {
  it("says clean, then lists every changed file with git's own counts", async () => {
    const seen = await inTree("diff-kinds", ["edited", "deleted", "same"], async (opened, base) => {
      const clean = await diff(opened.checkout, base);

      await write(opened, ["edited", "dir/added", "spa ced é.md"], NASTY);
      await write(opened, ["empty"], "");
      await opened.run("rm /workspace/deleted");

      const made = await commit(opened.checkout, base, "work");

      await write(opened, ["after"], "later\n");
      opened.checkout.touch();

      return { clean, ok: made.ok, changed: await diff(opened.checkout, base) };
    });

    expect(seen.ok).toBe(true);
    expect(seen.clean).toStrictEqual(Diff.cases.clean.make({}));

    const patch = Diff.guards.changed(seen.changed) ? seen.changed.patch : "";

    expect(
      filesIn(patch).map(({ path, additions, deletions }) => `${path} +${additions} -${deletions}`),
    ).toStrictEqual([
      "after +1 -0",
      "deleted +0 -1",
      "dir/added +8 -0",
      "edited +8 -1",
      "empty +0 -0",
      "spa ced é.md +8 -0",
    ]);
  });

  it("never passes a tree it could not read as clean", async () => {
    const seen = await inTree("diff-full", [], async (opened, base) => {
      const before = await diff(opened.checkout, base);

      await write(opened, ["README.md"], "# edited\n");

      const elsewhere = await diff(opened.checkout, "0".repeat(40));

      await full(opened);
      opened.checkout.touch();

      return { before, elsewhere, full: await diff(opened.checkout, base) };
    });

    expect(seen).toStrictEqual({
      before: Diff.cases.clean.make({}),
      elsewhere: Diff.cases.unreadable.make({ reason: "failed" }),
      full: Diff.cases.unreadable.make({ reason: "too_many_files" }),
    });
  });
});
