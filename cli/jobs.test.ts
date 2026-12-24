import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Predicate } from "effect";
import { Base64 } from "effect/encoding";
import { describe, expect, it } from "vitest";
import { diffOf, openJobs, scan } from "./jobs.ts";
import type { Wire } from "./jobs.ts";
import { readSaved, writeSecret } from "./runner.ts";

const scratch = async () => mkdtemp(join(tmpdir(), "raiden-runner-"));

const hex = (text: string) => createHash("sha256").update(text).digest("hex");

const TOKEN = "a".repeat(64);

type Sent = Parameters<Wire["send"]>[0];

const down = (tag: "exec" | "files", body: string) => `{"_tag":"${tag}",${body.slice(1)}`;

describe("runner token file", () => {
  it("is written 0600 and refused once others can read it", async () => {
    const dir = await scratch();

    const file = join(dir, "runners", "slumbers.json");

    await writeSecret(
      file,
      JSON.stringify({ url: "https://raiden.example.com", name: "slumbers", token: TOKEN }),
    );

    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readSaved(file)).toMatchObject({ kind: "saved", saved: { name: "slumbers" } });

    await chmod(file, 0o644);

    expect(await readSaved(file)).toEqual({ kind: "open", mode: 0o644 });
    expect(await readSaved(join(dir, "missing.json"))).toEqual({ kind: "missing" });
  });
});

describe("runner jobs", () => {
  it("detects changes even when file size and modification time match", async () => {
    const dir = await scratch();

    await writeFile(join(dir, "a.txt"), "one");
    await utimes(join(dir, "a.txt"), 100, 100);

    const before = await scan(dir);

    await writeFile(join(dir, "a.txt"), "two");
    await utimes(join(dir, "a.txt"), 100, 100);
    await writeFile(join(dir, "b.txt"), "");

    const after = await scan(dir);

    expect(diffOf(before, after)).toEqual({ changed: ["a.txt", "b.txt"], deleted: [] });
    expect(diffOf(after, new Map())).toEqual({ changed: [], deleted: ["a.txt", "b.txt"] });
  });

  const inputs = ["valid", "missing", "unfinished", "corrupt", "duplicate"];
  it.each(inputs)("runs only with verified input (%s)", async (problem) => {
    const root = await scratch();

    const sent: Array<Sent> = [];

    const exited = Promise.withResolvers<void>();

    const jobs = openJobs(root, {
      send: (frame) => {
        sent.push(frame);

        if (Predicate.isTagged(frame, "need")) {
          const part = {
            path: "src/in.txt",
            mode: 0o644,
            data: Base64.encode(
              new TextEncoder().encode(problem === "corrupt" ? "wrong" : "hello\n"),
            ),
            done: problem !== "unfinished",
          };

          const files = problem === "missing" ? [] : [part];

          if (problem === "duplicate") {
            files.push(part);
          }

          jobs.receive(down("files", JSON.stringify({ id: frame.id, files, last: true })));
        }

        if (Predicate.isTagged(frame, "exit") || Predicate.isTagged(frame, "refused")) {
          exited.resolve();
        }
      },
    });

    expect(jobs.receive("{not json")).toBe(false);
    expect(
      jobs.receive(
        down(
          "exec",
          JSON.stringify({
            id: "job-1",
            session: "s1",
            command: "cat in.txt > out.txt && echo done",
            cwd: "src",
            timeoutMs: 10_000,
            manifest: [{ path: "src/in.txt", hash: hex("hello\n"), mode: 0o644 }],
          }),
        ),
      ),
    ).toBe(true);

    await exited.promise;

    const dir = join(root, "sessions", "s1");

    if (problem !== "valid") {
      expect(sent.at(-1)?._tag).toBe("refused");
      await expect(stat(join(dir, "src", "out.txt"))).rejects.toMatchObject({ code: "ENOENT" });

      return;
    }

    expect(await readFile(join(dir, "src", "out.txt"), "utf8")).toBe("hello\n");

    const outputs = sent.flatMap((frame) =>
      Predicate.isTagged(frame, "output") ? [frame.chunk] : [],
    );

    expect(outputs.join("")).toBe("done\n");

    const changed = sent.flatMap((frame) =>
      Predicate.isTagged(frame, "changed") ? frame.files : [],
    );

    expect(changed.map((part) => part.path)).toEqual(["src/out.txt"]);

    const exit = sent.flatMap((frame) => (Predicate.isTagged(frame, "exit") ? [frame] : []));

    expect(exit).toMatchObject([{ id: "job-1", code: 0, changed: ["src/out.txt"], deleted: [] }]);
    expect(jobs.running()).toBe(0);
  });

  it("kills a job that runs past its timeout", async () => {
    const root = await scratch();

    const ended = Promise.withResolvers<Sent>();

    const jobs = openJobs(root, {
      send: (frame) => {
        if (Predicate.isTagged(frame, "exit") || Predicate.isTagged(frame, "refused")) {
          ended.resolve(frame);
        }
      },
    });

    jobs.receive(
      down(
        "exec",
        JSON.stringify({
          id: "slow",
          session: "s2",
          command: "sleep 30",
          cwd: "",
          timeoutMs: 200,
          manifest: [],
        }),
      ),
    );

    const frame = await ended.promise;

    expect(Predicate.isTagged(frame, "exit") && frame.code !== 0).toBe(true);
  });
});
