import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import { reportsIn } from "../protocol/report.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Ui } from "./state.ts";
import { SPAWN } from "./words.ts";

const ORIGIN = "https://raiden.test";

const WAIT = { timeout: 8000 };

const MODEL = { provider: "anthropic", model: "claude-haiku-4-5" } as const;

const PARENT = "start-captain";

const READ = 'call read {"path":"README.md"}';

const HELD = ["clone held", "clone held"];

const callsOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ calls: Schema.Array(Schema.String) })),
);

const hub = async (id: string, hold?: "clone") =>
  runInDurableObject(env.Session.getByName("hub"), async () => {
    const answer = await fetch(`https://github.raiden.test/scripted/${id}`, {
      method: "POST",
      body: JSON.stringify(hold === undefined ? {} : { hold }),
    });

    return callsOf(await answer.text()).calls;
  });

const holding = async (id: string) =>
  vi.waitFor(async () => {
    const calls = await runInDurableObject(env.Session.getByName("hub"), async () => {
      const answer = await fetch(`https://github.raiden.test/scripted/${id}`);

      return callsOf(await answer.text()).calls;
    });

    expect(calls).toStrictEqual(HELD);
  }, WAIT);

const die = async (id: string) => {
  await expect(
    runInDurableObject(env.Session.getByName(id), async (_, state) => {
      await state.storage.sync();
      state.abort("died");
    }),
  ).rejects.toThrow("died");
};

beforeEach(async () => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', 'scripted', 'active', 0)",
    );
  });
});

const spawn = async (id: string, prompt: string, parent = PARENT) => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, ?, 'session')",
      id,
      `scripted/${id}`,
      `Title ${id}`,
      JSON.stringify(Ui.cases.new.make({})),
      parent,
    );
  });
  await env.Session.getByName(id).begin(
    `scripted/${id}`,
    prompt,
    `${SPAWN}${id}:0`,
    parent,
    MODEL,
    undefined,
    "session",
  );
};

const look = async (id: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${id}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  if (!socket) {
    throw new Error("The Session answered without a WebSocket.");
  }

  const first = new Promise<string>((resolve) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
  });

  socket.accept();

  const frame = Option.getOrThrow(decodeFrame(await first));

  socket.close();

  const model = LiveFrame.guards.snapshot(frame)
    ? Option.getOrUndefined(transcript(frame.view))
    : undefined;

  const lines = model?.lines ?? [];

  return {
    busy: model?.busy ?? true,
    users: lines.filter(({ role }) => role === "user").length,
    reports: lines.flatMap(({ role, text }) => (role === "user" ? reportsIn(text) : [])),
    tools: lines.flatMap(({ tool }) => (tool === undefined ? [] : [tool])),
  };
};

const settled = async (id: string, users = 1) =>
  vi.waitFor(async () => {
    const now = await look(id);

    expect({ busy: now.busy, users: now.users }).toStrictEqual({ busy: false, users });

    return now;
  }, WAIT);

const stored = async (id: string) =>
  runInDurableObject(env.Session.getByName(id), (_, state) => ({
    kinds: state.storage.sql
      .exec("SELECT kind FROM events ORDER BY seq")
      .toArray()
      .map(({ kind }) => String(kind)),
    checkout: state.storage.sql.exec("SELECT agents, revision, stale FROM checkout").toArray()[0],
    running: state.storage.kv.get("test-sandbox") === true,
  }));

const say = async (id: string, text: string) => {
  const sent = await SELF.fetch(`${ORIGIN}/api/sessions/${id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "say-1" },
    body: JSON.stringify({ text }),
  });

  expect(sent.status).toBe(202);
  await sent.text();
};

describe("a child that starts while its repository clones", () => {
  it("answers with the repository's instructions before the clone ends", async () => {
    const id = "answers-early";

    await hub(id, "clone");
    await spawn(id, "Hello");
    await settled(id);

    await holding(id);

    const early = await stored(id);

    expect(early.kinds).toContain("cloned");
    expect(early.checkout).toMatchObject({ agents: `Instructions of scripted/${id}\n` });
    expect(early.checkout?.["revision"]).toBeNull();
    expect(await hub(id)).toStrictEqual(HELD);
    await vi.waitFor(async () => {
      const late = await stored(id);

      expect(late.checkout?.["revision"]).toEqual(expect.any(String));
      expect(late.checkout?.["stale"]).toBe(0);
    }, WAIT);
  });

  it("lets its first tool wait for the clone already running", async () => {
    const id = "joins-early";

    await hub(id, "clone");
    await spawn(id, READ);
    await vi.waitFor(async () => {
      expect((await look(id)).tools).toHaveLength(1);
    }, WAIT);
    await holding(id);
    expect((await look(id)).busy).toBe(true);
    expect(await hub(id)).toStrictEqual(HELD);

    const { tools } = await settled(id);

    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ failed: false });
    expect(tools[0]?.output).toContain("# seeded");
    expect(tools[0]?.output).not.toContain("restarted");
  });

  it("clones first when the repository's instructions cannot be read", async () => {
    const id = "agents-down";

    await hub(id, "clone");
    await spawn(id, READ);
    await vi.waitFor(async () => {
      expect((await stored(id)).running).toBe(true);
    }, WAIT);
    expect((await stored(id)).kinds).not.toContain("cloned");
    await hub(id);

    const { tools } = await settled(id);

    expect(tools[0]?.output).toContain("# seeded");
  });

  it("clones again for the first tool when the object dies during the early clone", async () => {
    const id = "dies-early";

    await hub(id, "clone");
    await spawn(id, "Hello");
    await settled(id);
    await holding(id);
    await die(id);
    await hub(id);
    await say(id, READ);

    const { tools } = await settled(id, 2);

    expect(tools[0]).toMatchObject({ failed: false });
    expect(tools[0]?.output).toContain("# seeded");
  });
});

describe("a child stopped before it started", () => {
  it("never runs its prompt, keeps its sandbox off and takes a later message", async () => {
    const id = "stopped-early";

    await hub(id, "clone");
    await spawn(id, READ);
    await env.Session.getByName(id).cancelChild(PARENT);
    await hub(id);
    await vi.waitFor(async () => {
      expect((await stored(id)).kinds).toContain("turn_ended");
    }, WAIT);

    const after = await look(id);

    expect(after.users).toBe(0);
    expect((await stored(id)).running).toBe(false);
    await say(id, READ);

    const { tools } = await settled(id);

    expect(tools[0]?.output).toContain("# seeded");
  });

  it("still tells the Thread that waits for it when someone above stopped it", async () => {
    const parent = "stopped-early-thread";

    const id = "stopped-early-above";

    await spawn(parent, "Hello");
    await settled(parent);
    await hub(id, "clone");
    await spawn(id, READ, parent);
    await env.Session.getByName(id).cancelChild(PARENT);
    await hub(id);

    const { reports } = await settled(parent, 2);

    expect(reports.map(({ state }) => state)).toStrictEqual([
      "stopped by the owner or the Captain",
    ]);
    expect((await look(id)).tools).toStrictEqual([]);
  });
});
