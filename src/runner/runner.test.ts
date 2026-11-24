import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { describe, expect, it } from "vitest";
import { OWNER } from "../home/object.ts";
import { sha256 } from "../home/runners.ts";
import { runnerBox } from "../session/runner.ts";
import { ROOT } from "../session/root.ts";
import { openWorkspace } from "../session/workspace.ts";
import type { RunEvent } from "../session/exec.ts";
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
          runner.send(Up.cases.need.make({ id: each.id, paths: ["kept.txt", ".git/config"] }));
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

    const result = await runInDurableObject(
      env.Session.getByName("runner-roundtrip"),
      async (_, state) => {
        const workspace = openWorkspace(state.storage, fetch);

        await workspace.fs.mkdir(ROOT, { recursive: true });
        await workspace.fs.writeFile(`${ROOT}/kept.txt`, "keep me\n");
        await workspace.fs.writeFile(`${ROOT}/gone.txt`, "delete me\n");
        await workspace.fs.mkdir(`${ROOT}/.git`, { recursive: true });
        await workspace.fs.writeFile(`${ROOT}/.git/config`, "[core]\n");
        await workspace.fs.writeFile(`${ROOT}/.git/HEAD`, "ref: refs/heads/main\n");

        const box = runnerBox(workspace, "runner-roundtrip", "roundtrip", {
          exec: async (frame) => home().runnerExec("roundtrip", frame),
          send: async (frame) => home().runnerSend("roundtrip", frame),
        });

        const run = await box.exec("make", { cwd: ROOT });

        const events: Array<RunEvent> = [];

        for await (const event of run.events()) {
          events.push(event);
        }

        const landed = await box.pull(new AbortController().signal);

        const names = (await workspace.fs.readdir(ROOT)).map((entry) => entry.name).toSorted();

        const made = await new Response(await workspace.fs.readFile(`${ROOT}/made.txt`)).text();

        const mode = (await workspace.fs.stat(`${ROOT}/made.txt`)).mode & 0o777;

        return { events, landed, names, made, mode };
      },
    );

    expect(result.events).toEqual([
      { name: "stdout", value: "built\n" },
      { name: "exit", code: 0 },
    ]);
    expect(result.names).toEqual([".git", "kept.txt", "made.txt"]);
    expect(result.made).toBe("new");
    expect(result.mode).toBe(0o755);
    expect(result.landed).toBe(2);

    const execs = runner.frames.flatMap((frame) => (Down.guards.exec(frame) ? [frame] : []));

    expect(execs).toHaveLength(1);
    expect(execs[0]).toMatchObject({ command: "make", cwd: "", session: "runner-roundtrip" });
    expect(execs[0]?.manifest.map((entry) => entry.path).toSorted()).toEqual([
      "gone.txt",
      "kept.txt",
    ]);

    const sent = runner.frames.flatMap((frame) => (Down.guards.files(frame) ? frame.files : []));

    expect(sent.map((part) => part.path)).toEqual(["kept.txt"]);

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

    const outcome = await runInDurableObject(
      env.Session.getByName("runner-dropper"),
      async (_, state) => {
        const workspace = openWorkspace(state.storage, fetch);

        await workspace.fs.mkdir(ROOT, { recursive: true });
        await workspace.fs.writeFile(`${ROOT}/kept.txt`, "keep me\n");

        const box = runnerBox(workspace, "runner-dropper", "dropper", {
          exec: async (frame) => home().runnerExec("dropper", frame),
          send: async (frame) => home().runnerSend("dropper", frame),
        });

        const run = await box.exec("make", { cwd: ROOT });

        for await (const event of run.events()) {
          expect(event.name).not.toBe("exit");
        }

        const pulled = await box.pull(new AbortController().signal).then(() => "landed", String);

        const kept = await new Response(await workspace.fs.readFile(`${ROOT}/kept.txt`)).text();

        return { pulled, kept };
      },
    );

    expect(outcome.pulled).toContain("disconnected");
    expect(outcome.kept).toBe("keep me\n");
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

    const refused = await runInDurableObject(
      env.Session.getByName("runner-sleeper"),
      async (_, state) => {
        const workspace = openWorkspace(state.storage, fetch);

        await workspace.fs.mkdir(ROOT, { recursive: true });

        const box = runnerBox(workspace, "runner-sleeper", "sleeper", {
          exec: async (frame) => home().runnerExec("sleeper", frame),
          send: async (frame) => home().runnerSend("sleeper", frame),
        });

        return box.exec("make", { cwd: ROOT }).then(() => "ran", String);
      },
    );

    expect(refused).toContain("offline");
  });
});
