import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import { clone } from "./git.ts";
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

describe("a checkout that wakes while something else happens", () => {
  it("makes every parallel tool wait for the same clone after the sandbox died", async () => {
    await seedCheckout("parallel-wake");

    const seen = await inCheckout("parallel-wake", async ({ checkout, read }) => {
      await checkout.wake();
      await checkout.sandbox.destroy();

      const before = checkout.epoch();

      const texts = await Promise.all([read("README.md"), read("README.md"), read("README.md")]);

      return { texts, wakes: checkout.epoch() - before };
    });

    expect(seen).toStrictEqual({ texts: ["# seeded\n", "# seeded\n", "# seeded\n"], wakes: 1 });
  });

  it("starts again after a stop cut the first clone short", async () => {
    const head = await seedCheckout("cut-short");

    const seen = await inCheckout("cut-short", async ({ checkout, run }) => {
      await checkout.destroy();

      const before = checkout.epoch();

      const first = checkout.wake().then(
        () => "ready",
        () => "stopped",
      );

      await checkout.destroy();

      const second = await run("git -C /workspace rev-parse HEAD");

      return { first: await first, second, wakes: checkout.epoch() - before };
    });

    expect(seen).toStrictEqual({ first: "stopped", second: head, wakes: 1 });
  });

  it("does not reopen a sandbox that was stopped during its clone", async () => {
    await seedCheckout("stays-stopped");

    const running = await inCheckout("stays-stopped", async ({ checkout }) => {
      await checkout.destroy();

      const waking = checkout.wake().catch(() => undefined);

      await checkout.destroy();
      await waking;

      return checkout.sandbox.running();
    });

    expect(running).toBe(false);
  });
});

const publish = async (id: string, texts: ReadonlyArray<string>) => {
  await inCheckout(id, async ({ run }) =>
    run(
      `cd ${ROOT} && mkdir -p docs && for text in ${texts.join(" ")}; do echo "$text" > docs/notes.txt && git add -A && git commit -qm "$text"; done && git push -q origin HEAD:main`,
    ),
  );
};

const HISTORY = `cd ${ROOT} && git log --format=%s && echo -- && git log --format=%s -- docs && echo -- && git show HEAD~1:docs/notes.txt && git status --porcelain && git rev-parse --is-shallow-repository && git fsck --connectivity-only 2>&1 | grep -c missing`;

describe("a checkout of a repository with history", () => {
  it("has every commit and old file at once, and again after its sandbox is lost", async () => {
    await seedCheckout("history-author");
    await publish("history-author", ["one", "two", "three"]);

    const head = await seedCheckout("history-reader", "scripted/history-author");

    const first = await inCheckout("history-reader", async ({ run }) => run(HISTORY));

    await publish("history-author", ["four"]);

    const again = await inCheckout("history-reader", async ({ checkout, run }) => {
      await checkout.destroy();

      return { head: await run(`git -C ${ROOT} rev-parse HEAD`), said: await run(HISTORY) };
    });

    const whole = "three\ntwo\none\nseed\n--\nthree\ntwo\none\n--\ntwo\nfalse\n0";

    expect(first).toBe(whole);
    expect(again).toStrictEqual({ head, said: whole });
  });

  it("checks out only the asked folders and still knows the whole history", async () => {
    await seedCheckout("sparse-author");
    await publish("sparse-author", ["one", "two"]);

    const seen = await inCheckout("sparse-reader", async ({ checkout, run }) => {
      const cloned = await clone(checkout, "scripted/sparse-author", "raiden/sparse-reader", ["."]);

      return {
        ok: cloned.ok,
        said: await run(
          `cd ${ROOT} && ls && git log --format=%s -- docs && git show HEAD:docs/notes.txt`,
        ),
      };
    });

    expect(seen).toStrictEqual({ ok: true, said: "README.md\ntwo\none\ntwo" });
  });
});

const storms = fc.array(
  fc.record({
    kind: fc.constantFrom("read", "read", "read", "die", "stop"),
    pause: fc.constantFrom(0, 0, 5, 40),
  }),
  { minLength: 2, maxLength: 8 },
);

describe("a checkout in any order of tools, deaths and stops", () => {
  it.each([1229, 77, 402])(
    "gives every later tool the repository through at most one more clone (seed %i)",
    async (seed) => {
      await seedCheckout(`storms-${seed}`);

      await inCheckout(`storms-${seed}`, async ({ checkout, read }) =>
        fc.assert(
          fc.asyncProperty(storms, async (storm) => {
            const early: Array<Promise<string>> = [];

            for (const { kind, pause } of storm) {
              if (kind === "read") {
                early.push(read("README.md").catch(() => "interrupted"));
              } else {
                await (kind === "die" ? checkout.sandbox.destroy() : checkout.destroy());
              }

              if (pause > 0) {
                await scheduler.wait(pause);
              }
            }

            const before = checkout.epoch();

            const late = await Promise.all([read("README.md"), read("README.md")]);

            expect(late).toStrictEqual(["# seeded\n", "# seeded\n"]);
            expect(checkout.epoch() - before).toBeLessThanOrEqual(1);

            for (const text of await Promise.all(early)) {
              expect(["# seeded\n", "interrupted"]).toContain(text);
            }

            expect(checkout.epoch() - before).toBeLessThanOrEqual(1);
          }),
          {
            numRuns: 4,
            seed,
            examples: [
              [
                [
                  { kind: "die", pause: 0 },
                  { kind: "read", pause: 5 },
                  { kind: "die", pause: 0 },
                ],
              ],
            ],
          },
        ),
      );
    },
  );
});
