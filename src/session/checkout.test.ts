import { describe, expect, it } from "vitest";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import { ROOT } from "./root.ts";

describe("a session's checkout", () => {
  it("wakes with its edits after the sandbox is lost", async () => {
    const head = await seedCheckout("wakes");

    const seen = await inCheckout("wakes", async ({ checkout, read, run, write }) => {
      await write("/workspace/README.md", "# edited\n");
      await write("/workspace/notes.txt", "untracked\n");
      await checkout.destroy();

      return {
        readme: await read("README.md"),
        notes: await read("notes.txt"),
        branch: await run("git -C /workspace branch --show-current"),
        head: await run("git -C /workspace rev-parse HEAD"),
        status: await run("git -C /workspace status --porcelain"),
      };
    });

    expect(seen).toStrictEqual({
      readme: "# edited\n",
      notes: "untracked\n",
      branch: "raiden/wakes",
      head,
      status: "M README.md\n?? notes.txt",
    });
  });
});

describe("a session's checkout after trouble", () => {
  it("drops every edit if a runner's batch fails partway through applying", async () => {
    const id = "runner-partial-batch";

    await seedCheckout(id);

    const seen = await inCheckout(id, async ({ checkout, files, read, run, write }) => {
      await write(`${ROOT}/kept.txt`, "kept");

      const bytes = new TextEncoder().encode("partial");

      await expect(
        files.landRunner(
          "exec-1",
          [
            { kind: "file", path: "partial.txt", mode: 0o644, bytes },
            { kind: "file", path: "README.md/invalid.txt", mode: 0o644, bytes },
          ],
          new AbortController().signal,
        ),
      ).rejects.toThrow();

      return {
        running: checkout.sandbox.running(),
        names: (await run(`ls -A ${ROOT}`)).split("\n").toSorted(),
        kept: await read("kept.txt"),
      };
    });

    expect(seen).toEqual({
      running: false,
      names: [".git", "README.md", "kept.txt"],
      kept: "kept",
    });
  });

  it("keeps an edit of the same size made in the second after the clone", async () => {
    await seedCheckout("same-size");

    const seen = await inCheckout("same-size", async ({ checkout, read, write }) => {
      await write("/workspace/README.md", "# changed\n".slice(0, "# seeded\n".length));
      await checkout.destroy();

      return read("README.md");
    });

    expect(seen).toBe("# changed\n".slice(0, "# seeded\n".length));
  });

  it("says what it lost when the sandbox died before the last save", async () => {
    await seedCheckout("died");

    const seen = await inCheckout("died", async ({ checkout, read, run, write }) => {
      await write("/workspace/kept", "saved\n");
      await run("echo later > /workspace/lost");
      checkout.touch();
      await checkout.destroy();

      const kept = await read("kept");

      return {
        kept,
        lost: await read("lost").catch(() => "gone"),
        notice: checkout.notice(),
        again: checkout.notice(),
      };
    });

    expect(seen).toMatchObject({ kept: "saved\n", lost: "gone" });
    expect(JSON.stringify(seen.notice)).toContain("changes made since that save are gone too");
    expect(JSON.stringify(seen.again)).not.toContain("gone");
  });

  it("keeps commits, branches, staged work and small ignored files across a restart", async () => {
    await seedCheckout("rich");

    const seen = await inCheckout("rich", async ({ checkout, run }) => {
      await run(
        "cd /workspace && echo .env > .gitignore && echo SECRET=1 > .env && git add -A && git commit -qm one && git branch side && echo staged > README.md && git add README.md && echo working > README.md && ln -s README.md link",
      );
      checkout.touch();
      await checkout.save();
      await checkout.destroy();

      return run(
        "cd /workspace && cat .env && git log -1 --format=%s && git rev-parse side HEAD | uniq | wc -l | tr -d ' ' && git status --porcelain && git show :README.md && cat README.md && readlink link",
      );
    });

    expect(seen).toBe("SECRET=1\none\n1\nMM README.md\n?? link\nstaged\nworking\nREADME.md");
  });

  it("keeps the last save and says so when the new files are too large to save", async () => {
    await seedCheckout("large");

    const seen = await inCheckout("large", async ({ checkout, run, write }) => {
      await write("/workspace/kept", "saved\n");
      await run("truncate -s 300M /workspace/big");
      checkout.touch();
      await checkout.save();

      const noted = JSON.stringify(checkout.unsaved());

      await run("rm /workspace/big");
      checkout.touch();
      await checkout.save();

      return { noted, cleared: JSON.stringify(checkout.unsaved()) };
    });

    expect(seen.noted).toContain("add up to 300 MB; raiden saves at most 256 MB");
    expect(seen.cleared).not.toContain("MB");
  });

  it("forgets that the files were too large once it woke without them", async () => {
    await seedCheckout("forgets");

    const seen = await inCheckout("forgets", async ({ checkout, read, run, write }) => {
      await write("/workspace/kept", "saved\n");
      await run("truncate -s 300M /workspace/big");
      checkout.touch();
      await checkout.save();
      await checkout.destroy();

      return { kept: await read("kept"), unsaved: JSON.stringify(checkout.unsaved()) };
    });

    expect(seen.kept).toBe("saved\n");
    expect(seen.unsaved).not.toContain("MB");
  });
});
