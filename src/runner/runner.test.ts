import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { sha256 } from "../core/sha256.ts";
import { runnerBox } from "../session/runner.ts";
import { ROOT } from "../session/root.ts";
import { SessionDebug } from "../protocol/session.ts";
import { Lock, Phase } from "../session/state.ts";
import { settle } from "../session/exec.ts";
import type { RunEvent } from "../session/exec.ts";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import { Down, downOf, NewCode, Paired, REVOKED, RunnerList, Up } from "./contract.ts";

const ORIGIN = "https://raiden.test";

const home = () => env.Home.getByName(OWNER);

const codeOf = Schema.decodeUnknownOption(Schema.fromJsonString(NewCode));

const pairedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Paired));

const listOf = Schema.decodeUnknownOption(Schema.fromJsonString(RunnerList));

const refusedOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ _tag: Schema.String }) })),
);

const tagOf = async (response: Response) =>
  Option.getOrThrow(refusedOf(await response.text())).error._tag;

const mint = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/runners/codes`, { method: "POST" });

  expect(response.status).toBe(200);

  return Option.getOrThrow(codeOf(await response.text())).code;
};

const pairWith = async (code: string, name: string) =>
  SELF.fetch(`${ORIGIN}/api/runners/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });

const paired = async (name: string) => {
  const response = await pairWith(await mint(), name);

  expect(response.status).toBe(200);

  return Option.getOrThrow(pairedOf(await response.text())).token;
};

const runners = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/runners`);

  return Option.getOrThrow(listOf(await response.text())).runners;
};

const viewOf = async (name: string) => (await runners()).find((runner) => runner.name === name);

const until = async (check: () => Promise<boolean>) => {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await check()) {
      return;
    }

    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }

  throw new Error("The condition never held.");
};

const dial = async (name: string, token: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/runner/${name}`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
  });

  expect(response.status).toBe(101);

  const socket = response.webSocket;

  if (!socket) {
    throw new Error("Home answered without a WebSocket.");
  }

  const raw: Array<string> = [];

  const frames: Array<Down> = [];

  const listeners = new Set<(frame: Down) => void>();

  socket.addEventListener("message", (event) => {
    const text = String(event.data);

    raw.push(text);

    const frame = downOf(text);

    if (Option.isSome(frame)) {
      frames.push(frame.value);

      for (const listen of listeners) {
        listen(frame.value);
      }
    }
  });

  const closed = new Promise<CloseEvent>((resolve) => {
    socket.addEventListener("close", resolve, { once: true });
  });

  socket.accept();

  const send = (frame: Up) => socket.send(JSON.stringify(frame));

  send(
    Up.cases.hello.make({
      protocol: 1,
      version: "test",
      os: "darwin",
      arch: "arm64",
      tools: ["node", "git"],
    }),
  );

  await until(async () => (await viewOf(name))?.online === true);

  return { socket, raw, frames, listeners, closed, send };
};

const text = (bytes: string) => Base64.encode(new TextEncoder().encode(bytes));

describe("runner pairing", () => {
  it("trades a code once, and keeps only the token's hash", async () => {
    const code = await mint();

    const first = await pairWith(code, "slumbers");

    expect(first.status).toBe(200);

    const token = Option.getOrThrow(pairedOf(await first.text())).token;

    const again = await pairWith(code, "macbook");

    expect(again.status).toBe(401);
    expect(await tagOf(again)).toBe("CodeRefused");

    const stored = await runInDurableObject(home(), (_, state) =>
      state.storage.sql.exec("SELECT token_hash FROM runners WHERE name = 'slumbers'").toArray(),
    );

    expect(stored).toEqual([{ token_hash: await sha256(token) }]);
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it("refuses a bad body and a made-up code", async () => {
    expect((await pairWith("nope", "slumbers")).status).toBe(400);
    expect((await pairWith("0".repeat(32), "slumbers")).status).toBe(401);
  });
});

describe("runner connection", () => {
  it("admits only the paired token, and needs a WebSocket", async () => {
    const token = await paired("auth-box");

    const wrong = await SELF.fetch(`${ORIGIN}/api/runner/auth-box`, {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${"f".repeat(64)}` },
    });

    expect(wrong.status).toBe(401);

    const none = await SELF.fetch(`${ORIGIN}/api/runner/auth-box`, {
      headers: { Upgrade: "websocket" },
    });

    expect(none.status).toBe(401);

    const plain = await SELF.fetch(`${ORIGIN}/api/runner/auth-box`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(plain.status).toBe(426);

    const stranger = await SELF.fetch(`${ORIGIN}/api/runner/nobody`, {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
    });

    expect(stranger.status).toBe(401);
  });

  it("is online after hello and offline after close", async () => {
    const token = await paired("presence");

    expect((await viewOf("presence"))?.online).toBe(false);

    const runner = await dial("presence", token);

    expect(await viewOf("presence")).toMatchObject({
      online: true,
      os: "darwin",
      arch: "arm64",
      tools: ["node", "git"],
    });

    runner.socket.close(1000, "done");
    await until(async () => (await viewOf("presence"))?.online === false);
  });

  it("revoking closes the socket and refuses the token afterwards", async () => {
    const token = await paired("revoked");

    const runner = await dial("revoked", token);

    const response = await SELF.fetch(`${ORIGIN}/api/runners/revoked`, { method: "DELETE" });

    expect(response.status).toBe(204);

    const closed = await runner.closed;

    expect(closed.code).toBe(REVOKED);
    expect(runner.frames.some((frame) => Down.guards.revoked(frame))).toBe(true);
    expect(await viewOf("revoked")).toBeUndefined();

    const later = await SELF.fetch(`${ORIGIN}/api/runner/revoked`, {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
    });

    expect(later.status).toBe(401);
  });

  it("refuses a session on a runner that is not paired", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "runner-missing" },
      body: JSON.stringify({
        id: "runner-missing",
        repo: "acme/widgets",
        text: "hi",
        runner: "ghost",
      }),
    });

    expect(response.status).toBe(404);
    expect(await tagOf(response)).toBe("NoRunner");
  });
});

describe("runner exec", () => {
  it("runs on the runner and lands its changes in the Workspace, which stays the authority", async () => {
    const githubToken = "ghp_runner_must_never_see_this";

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', ?, 'active', 0)",
        githubToken,
      );
    });

    const token = await paired("roundtrip");

    const runner = await dial("roundtrip", token);

    runner.listeners.add((frame) => {
      Down.match(frame, {
        exec: (each) => {
          runner.send(
            Up.cases.need.make({ id: each.id, paths: ["kept.txt", ".git/config", "empty.txt"] }),
          );
        },
        files: (each) => {
          if (!each.last) {
            return;
          }

          runner.send(Up.cases.output.make({ id: each.id, stream: "stdout", chunk: "built\n" }));
          runner.send(
            Up.cases.changed.make({
              id: each.id,
              files: [{ path: "made.txt", mode: 0o755, data: text("new"), done: true }],
            }),
          );
          runner.send(
            Up.cases.exit.make({
              id: each.id,
              code: 0,
              changed: ["made.txt"],
              deleted: ["gone.txt", ".git/HEAD"],
            }),
          );
        },
        kill: () => undefined,
        pong: () => undefined,
        revoked: () => undefined,
      });
    });

    await seedCheckout("runner-roundtrip");

    const result = await inCheckout(
      "runner-roundtrip",
      async ({ checkout, files, read, run: shell, write }) => {
        await write(`${ROOT}/kept.txt`, "keep me\n");
        await write(`${ROOT}/gone.txt`, "delete me\n");
        await write(`${ROOT}/empty.txt`, "");

        const box = runnerBox(files, "runner-roundtrip", "roundtrip", {
          exec: async (frame) => home().runnerExec("roundtrip", frame),
          send: async (frame) => home().runnerSend("roundtrip", frame),
        });

        const run = await box.exec("make", { cwd: ROOT });

        const events: Array<RunEvent> = [];

        for await (const event of run.events()) {
          events.push(event);
        }

        const original = await run.manifest();
        expect(await box.manifest()).toBe(original);
        const landed = await box.pull(new AbortController().signal, run.id);
        expect(await box.manifest()).not.toBe(original);

        await checkout.destroy();
        await expect(box.pull(new AbortController().signal, run.id)).rejects.toThrow(
          "command record is gone",
        );

        const names = (await shell(`ls -A ${ROOT}`)).split("\n").toSorted();

        const head = await shell(`cat ${ROOT}/.git/HEAD`);

        const made = await read("made.txt");

        const mode = (await files.list()).find(({ path }) => path === "made.txt")?.mode;

        return { events, landed, names, head, made, mode };
      },
    );

    expect(result.events).toEqual([
      { name: "stdout", value: "built\n" },
      { name: "exit", code: 0 },
    ]);
    expect(result.names).toEqual([".git", "README.md", "empty.txt", "kept.txt", "made.txt"]);
    expect(result.head).toBe("ref: refs/heads/raiden/runner-roundtrip");
    expect(result.made).toBe("new");
    expect(result.mode).toBe(0o755);
    expect(result.landed).toBe(2);

    const execs = runner.frames.flatMap((frame) => (Down.guards.exec(frame) ? [frame] : []));

    expect(execs).toHaveLength(1);
    expect(execs[0]).toMatchObject({ command: "make", cwd: "", session: "runner-roundtrip" });
    expect(execs[0]?.manifest.map((entry) => entry.path).toSorted()).toEqual([
      "README.md",
      "empty.txt",
      "gone.txt",
      "kept.txt",
    ]);

    const sent = runner.frames.flatMap((frame) => (Down.guards.files(frame) ? frame.files : []));

    expect(sent).toMatchObject([
      { path: "kept.txt", data: text("keep me\n"), done: true },
      { path: "empty.txt", data: "", done: true },
    ]);

    for (const raw of runner.raw) {
      expect(raw).not.toContain(githubToken);
      expect(raw).not.toContain(token);
    }

    runner.socket.close(1000, "done");
  });

  it("reports a lost runner instead of landing half a change", async () => {
    const token = await paired("dropper");

    const runner = await dial("dropper", token);

    runner.listeners.add((frame) => {
      if (Down.guards.exec(frame)) {
        runner.socket.close(1011, "gone");
      }
    });

    await seedCheckout("runner-dropper");

    const outcome = await inCheckout("runner-dropper", async ({ files, read, write }) => {
      await write(`${ROOT}/kept.txt`, "keep me\n");

      const box = runnerBox(files, "runner-dropper", "dropper", {
        exec: async (frame) => home().runnerExec("dropper", frame),
        send: async (frame) => home().runnerSend("dropper", frame),
      });

      const run = await box.exec("make", { cwd: ROOT });

      for await (const event of run.events()) {
        expect(event.name).not.toBe("exit");
      }

      const pulled = await box
        .pull(new AbortController().signal, run.id)
        .then(() => "landed", String);

      const kept = await read("kept.txt");

      return { pulled, kept };
    });

    expect(outcome.pulled).toContain("disconnected");
    expect(outcome.kept).toBe("keep me\n");
  });

  it("releases an interrupted command once as lost without replay or partial files", async () => {
    const name = "interrupted";

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
      );
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', 'scripted', 'active', 0)",
      );
    });

    const runner = await dial(name, await paired(name));

    const dispatched = Promise.withResolvers<string>();

    runner.listeners.add((frame) => {
      if (Down.guards.exec(frame)) {
        runner.send(
          Up.cases.changed.make({
            id: frame.id,
            files: [{ path: "partial.txt", mode: 0o644, data: text("partial"), done: true }],
          }),
        );
        dispatched.resolve(frame.id);
      }
    });

    const created = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": name },
      body: JSON.stringify({
        id: name,
        repo: `scripted/${name}`,
        runner: name,
        text: 'call container {"command":"write files"}',
        model: { provider: "anthropic", model: "claude-haiku-4-5" },
      }),
    });

    expect(created.status).toBe(202);
    await created.text();

    const debugOf = Schema.decodeUnknownSync(Schema.fromJsonString(SessionDebug));

    const debug = async () => {
      const response = await SELF.fetch(`${ORIGIN}/api/sessions/${name}/debug`);

      return debugOf(await response.text());
    };

    const exec = await dispatched.promise;

    const session = env.Session.getByName(name);

    await expect(
      runInDurableObject(session, async (_, state) => {
        await state.storage.sync();
        state.abort("interrupted runner command");
      }),
    ).rejects.toThrow("interrupted runner command");

    await vi.waitFor(debug);
    await runInDurableObject(env.Session.getByName(name), async (object) =>
      object.onJob({
        attempt: 1,
        job: {
          id: "work",
          capability: "host",
          fn: "work",
          time: Date.now(),
          payload: undefined,
          retry: undefined,
          singleflight: true,
          exclusive: false,
          recoveryLoop: false,
          createdAt: Math.floor(Date.now() / 1000),
        },
      }),
    );

    const { phase, events } = await debug();

    expect(Phase.guards.ready(phase) && Lock.guards.free(phase.lock)).toBe(true);
    expect(events.filter(({ kind }) => kind === "exec_ended")).toMatchObject([
      { data: { exec, outcome: "lost" } },
    ]);

    expect(runner.frames.filter(Down.guards.exec)).toHaveLength(1);
    expect(await inCheckout(name, async ({ run }) => run(`ls -A ${ROOT}`))).not.toContain(
      "partial.txt",
    );
    runner.socket.close(1000, "done");
  });

  it("requires the matching exit, even for a command that changes nothing", async () => {
    const runner = await dial("matching", await paired("matching"));

    runner.listeners.add((frame) => {
      if (Down.guards.exec(frame)) {
        runner.send(Up.cases.exit.make({ id: frame.id, code: 0, changed: [], deleted: [] }));
      }
    });

    await seedCheckout("runner-matching");

    const seen = await inCheckout("runner-matching", async ({ files, read }) => {
      const box = () =>
        runnerBox(files, "runner-matching", "matching", {
          exec: async (frame) => home().runnerExec("matching", frame),
          send: async (frame) => home().runnerSend("matching", frame),
        });

      const original = box();

      const run = await original.exec("true", { cwd: ROOT });

      for await (const event of run.events()) {
        expect(event).toEqual({ name: "exit", code: 0 });
      }

      const lost = await settle(box(), run.id, 1000);

      const other = await original
        .pull(new AbortController().signal, "another")
        .then(() => "landed", String);

      const done = await settle(original, run.id, 1000);

      const repeated = await settle(original, run.id, 1000);

      return { lost, other, done, repeated, readme: await read("README.md") };
    });

    expect(seen).toMatchObject({
      lost: "lost",
      other: "Error: The runner's command record is gone.",
      done: "pulled",
      repeated: "lost",
      readme: "# seeded\n",
    });
    expect(runner.frames.filter(Down.guards.exec)).toHaveLength(1);
    runner.socket.close(1000, "done");
  });

  it("discards a sandbox left with an uncommitted runner batch after a Session abort", async () => {
    const id = "runner-abort-in-apply";
    const exec = "pending-batch";

    await seedCheckout(id);
    await expect(
      inCheckout(id, async ({ checkout, run, write }, state) => {
        await write(`${ROOT}/kept.txt`, "kept");
        await checkout.land(
          exec,
          async () => {
            await run(`echo partial > ${ROOT}/partial.txt`);
            state.abort("interrupted landing");
          },
          new AbortController().signal,
        );
      }),
    ).rejects.toThrow("interrupted landing");

    const seen = await inCheckout(id, async ({ checkout, files, read, run }) => {
      const box = runnerBox(files, id, id, {
        exec: async (frame) => home().runnerExec(id, frame),
        send: async (frame) => home().runnerSend(id, frame),
      });

      const runningBeforeRecovery = checkout.sandbox.running();

      const outcome = await settle(box, exec, 1000);

      return {
        runningBeforeRecovery,
        outcome,
        running: checkout.sandbox.running(),
        names: (await run(`ls -A ${ROOT}`)).split("\n").toSorted(),
        kept: await read("kept.txt"),
      };
    });

    expect(seen).toEqual({
      outcome: "lost",
      runningBeforeRecovery: true,
      running: false,
      names: [".git", "README.md", "kept.txt"],
      kept: "kept",
    });
  });

  it("drops a runner that sends a path outside the repo", async () => {
    const token = await paired("escaper");

    const runner = await dial("escaper", token);

    runner.send(Up.cases.output.make({ id: "x", stream: "stdout", chunk: "fine" }));
    runner.socket.send('{"_tag":"need","id":"x","paths":["../../etc/passwd"]}');

    expect((await runner.closed).code).toBe(1008);
  });

  it("says the runner is offline when it is not connected", async () => {
    await paired("sleeper");

    await seedCheckout("runner-sleeper");

    const refused = await inCheckout("runner-sleeper", async ({ files }) => {
      const box = runnerBox(files, "runner-sleeper", "sleeper", {
        exec: async (frame) => home().runnerExec("sleeper", frame),
        send: async (frame) => home().runnerSend("sleeper", frame),
      });

      return box.exec("make", { cwd: ROOT }).then(() => "ran", String);
    });

    expect(refused).toContain("offline");
  });
});
