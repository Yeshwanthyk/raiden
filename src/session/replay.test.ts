import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option } from "effect";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { decodeFrame } from "../protocol/client.ts";
import { LiveFrame } from "../protocol/session.ts";
import { transcript } from "../protocol/conversation.ts";
import { Event } from "./state.ts";
import { createWorkspaceTools, openWorkspace, piTools, ROOT } from "./workspace.ts";

const ORIGIN = "https://raiden.test";

const FILES = ["a.txt", "b.txt"] as const;

const text = (min = 0) =>
  fc.string({ unit: fc.constantFrom("a", "b"), minLength: min, maxLength: 4 });

const path = fc.constantFrom(...FILES.map((name) => `${ROOT}/${name}`));

const ARGS = {
  read: fc.record({ path }),
  ls: fc.constant({ path: ROOT }),
  find: fc.record({ path: fc.constant(ROOT), pattern: fc.constantFrom("*", "*.txt", "a*") }),
  grep: fc.record({ path: fc.constant(ROOT), query: text(1) }),
  write: fc.record({ path, content: text() }),
  delete: fc.record({ path }),
  edit: fc.record({ path, edits: fc.tuple(fc.record({ oldText: text(1), newText: text() })) }),
};

type ArgsOf<A> = A extends fc.Arbitrary<infer T> ? T : never;

type Args = ArgsOf<(typeof ARGS)[keyof typeof ARGS]>;

const start = fc.tuple(fc.option(text()), fc.option(text()));

const workspaceOf = (state: DurableObjectState) => openWorkspace(state.storage, fetch);

const snapshot = async (state: DurableObjectState) => {
  const workspace = workspaceOf(state);

  const files = await Promise.all(
    FILES.map(async (name) => {
      try {
        return await workspace.fs.readFile(`${ROOT}/${name}`, "utf8");
      } catch {
        return null;
      }
    }),
  );

  return files;
};

const call = async (state: DurableObjectState, name: string, args: Args) => {
  const { execute } = piTools(workspaceOf(state).fs);

  await execute({ id: `call-${name}`, name, arguments: args });

  return snapshot(state);
};

const replays = async (name: string, files: ReadonlyArray<string | null>, args: Args) => {
  const stub = env.Session.getByName(`replay-${name}`);

  const once = await runInDurableObject(stub, async (_, state) => {
    const workspace = workspaceOf(state);

    await workspace.fs.rm(ROOT, { recursive: true, force: true });
    await workspace.fs.mkdir(ROOT, { recursive: true });

    for (const [index, content] of files.entries()) {
      if (content !== null) {
        await workspace.fs.writeFile(`${ROOT}/${FILES[index] ?? ""}`, content);
      }
    }

    return call(state, name, args);
  });

  await evictDurableObject(stub);

  const twice = await runInDurableObject(stub, async (_, state) => call(state, name, args));

  return { once, twice };
};

const idempotent = async (name: keyof typeof ARGS) => {
  const checked = await fc.check(
    fc.asyncProperty(start, ARGS[name], async (files, args) => {
      const { once, twice } = await replays(name, files, args);

      return JSON.stringify(once) === JSON.stringify(twice);
    }),
    { numRuns: 20, seed: 1, endOnFailure: true },
  );

  return !checked.failed;
};

const grows = async () => {
  const { once, twice } = await replays("edit", ["a", null], {
    path: `${ROOT}/a.txt`,
    edits: [{ oldText: "a", newText: "ab" }],
  });

  return once[0] === "ab" && twice[0] === "abb";
};

const post = (session: string, key: string) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ text: `say ${key}` }),
  });

const ready = async (session: string) => {
  const stub = env.Session.getByName(session);

  const events = [
    Event.cases.created.make({ repo: "acme/seeded", branch: `raiden/${session}`, key: "seed" }),
    Event.cases.cloned.make({ head: "0".repeat(40), defaultBranch: "main" }),
  ];

  await runInDurableObject(stub, (_, state) => {
    for (const event of events) {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
        Date.now(),
        event._tag,
        JSON.stringify(event),
      );
    }
  });
  await evictDurableObject(stub);
};

const said = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  if (!socket) {
    return [];
  }

  const first = new Promise<string>((resolve) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
  });

  socket.accept();

  const frame = decodeFrame(await first);

  socket.close();

  return Option.match(frame, {
    onNone: () => [],
    onSome: (value) =>
      LiveFrame.guards.snapshot(value)
        ? Option.match(transcript(value.view), {
            onNone: () => [],
            onSome: (model) => [
              ...model.lines.filter((line) => line.role === "user").map((line) => line.text),
              ...model.queued.map((item) => item.text),
            ],
          })
        : [],
  });
};

const Step = fc.oneof(
  fc.record({ kind: fc.constant("post"), key: fc.constantFrom("k1", "k2", "k3") }),
  fc.record({ kind: fc.constant("evict"), key: fc.constant("") }),
);

describe("I1 stand-in: replay-safe marks match idempotence, with no mid-call crash", () => {
  it("resets both present and absent files before reusing a replay fixture", async () => {
    await replays("write", ["old-a", "old-b"], { path: `${ROOT}/b.txt`, content: "leftover" });

    const next = await replays("write", [null, null], { path: `${ROOT}/a.txt`, content: "new-a" });

    expect(next).toStrictEqual({ once: ["new-a", null], twice: ["new-a", null] });
  });

  it("marks safe exactly the tools where running twice across an eviction equals running once", async () => {
    const marked = await runInDurableObject(env.Session.getByName("replay-registry"), (_, state) =>
      Object.fromEntries(
        createWorkspaceTools(workspaceOf(state).fs, () => true).map((tool) => [
          tool.name,
          tool.replay === "safe",
        ]),
      ),
    );

    const names = Object.keys(ARGS).filter((name): name is keyof typeof ARGS => name in ARGS);

    const found = Object.fromEntries(
      await Promise.all(
        names.map(
          async (name) =>
            [name, name === "edit" ? !(await grows()) : await idempotent(name)] as const,
        ),
      ),
    );

    expect(Object.keys(marked).toSorted()).toStrictEqual(names.toSorted());
    expect(marked).toStrictEqual(found);
  });
});

describe("I3: one user message per accepted Idempotency-Key, run or still queued", () => {
  it("records each key once across repeats and evictions", async () => {
    let sessions = 0;

    await fc.assert(
      fc.asyncProperty(fc.array(Step, { minLength: 1, maxLength: 8 }), async (steps) => {
        sessions += 1;

        const session = `i3-${sessions}`;

        await ready(session);

        const accepted = new Map<string, number>();

        for (const step of steps) {
          if (step.kind === "evict") {
            const pinged = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/ping`, {
              method: "POST",
            });

            await pinged.text();
            await evictDurableObject(env.Session.getByName(session));
            continue;
          }

          const response = await post(session, step.key);

          const body: { accepted?: boolean } = await response.json();

          if (response.status === 202 && body.accepted === true) {
            accepted.set(step.key, (accepted.get(step.key) ?? 0) + 1);
          }
        }

        expect([...accepted.values()].every((count) => count === 1)).toBe(true);

        const expected = [...accepted.keys()].map((key) => `say ${key}`).toSorted();

        await vi.waitFor(
          async () => expect((await said(session)).toSorted()).toStrictEqual(expected),
          {
            timeout: 3000,
          },
        );
      }),
      { numRuns: 15, seed: 3 },
    );
  });
});
