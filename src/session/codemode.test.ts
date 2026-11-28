import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_HOST } from "../../tools/model/mcp.ts";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import { Listing } from "../protocol/home.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";

const ORIGIN = "https://raiden.test";

const REPO = "acme/seeded";

const WAIT = { timeout: 8000 };

const callsOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ a: Schema.Number, b: Schema.Number }))),
);

const fixtureCalls = async () =>
  runInDurableObject(env.Session.getByName("fixture"), async () =>
    callsOf(await (await fetch(`https://${MCP_HOST}/calls?suite=codemode`)).text()),
  );

const addServer = async (name: string) => {
  const added = await SELF.fetch(`${ORIGIN}/api/mcp/servers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, url: `https://${MCP_HOST}/mcp?suite=codemode` }),
  });

  expect(added.status).toBe(200);
  await added.text();
};

const seed = async (session: string) => {
  const stub = env.Session.getByName(session);

  await runInDurableObject(stub, (_, state) => {
    for (const event of [
      Event.cases.created.make({ repo: REPO, branch: `raiden/${session}`, key: "seed" }),
      Event.cases.cloned.make({ head: "0".repeat(40), defaultBranch: "main" }),
    ]) {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
        Date.now(),
        event._tag,
        JSON.stringify(event),
      );
    }
  });
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, NULL, 'session')",
      session,
      REPO,
      `Title ${session}`,
      JSON.stringify(Ui.cases.new.make({})),
    );
  });
  await evictDurableObject(stub);

  const chosen = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/model`, {
    method: "PUT",
    body: JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5" }),
  });

  expect(chosen.status).toBe(200);
  await chosen.text();
};

const look = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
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

  return LiveFrame.guards.snapshot(frame)
    ? Option.getOrUndefined(transcript(frame.view))
    : undefined;
};

const asked = async (session: string, text: string) => {
  const sent = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `${session}-1` },
    body: JSON.stringify({ text }),
  });

  expect(sent.status).toBe(202);
  await sent.text();

  return vi.waitFor(async () => {
    const model = await look(session);

    expect(model?.busy).toBe(false);
    expect(model?.lines.filter(({ role }) => role === "user")).toHaveLength(1);

    return (model?.lines ?? []).flatMap(({ tool }) =>
      tool === undefined ? [] : [{ failed: tool.failed, output: tool.output }],
    );
  }, WAIT);
};

const script = (code: string) => `call codemode ${JSON.stringify({ code })}`;

beforeEach(async () => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
  });
});

describe("MCP code mode", () => {
  it("runs one script that calls an MCP server's tool in parallel", async () => {
    await addServer("fan");
    await seed("fan-out");

    const before = (await fixtureCalls()).length;

    const tools = await asked(
      "fan-out",
      script(
        "const sums = await Promise.all([1, 2, 3].map((n) => tools.mcp__fan__add({ a: n, b: n }))); return sums.map((text) => JSON.parse(text).sum);",
      ),
    );

    expect(tools).toHaveLength(1);
    expect(tools[0]?.failed).toBe(false);
    expect(tools[0]?.output).toMatch(/\[\s*2,\s*4,\s*6\s*\]/u);
    expect((await fixtureCalls()).slice(before)).toStrictEqual(
      expect.arrayContaining([
        { a: 1, b: 1 },
        { a: 2, b: 2 },
        { a: 3, b: 3 },
      ]),
    );
  });

  it("does not offer an MCP tool to the model directly", async () => {
    await addServer("hidden");
    await seed("direct");

    const before = (await fixtureCalls()).length;

    const tools = await asked("direct", 'call mcp__hidden__add {"a":1,"b":2}');

    expect(tools.map(({ failed }) => failed)).toStrictEqual([true]);
    expect((await fixtureCalls()).length).toBe(before);

    await vi.waitFor(async () => {
      const response = await SELF.fetch(`${ORIGIN}/api/sessions`);

      const listing = Schema.decodeUnknownSync(Listing)(await response.json());

      const spend = listing.sessions.find((row) => row.id === "direct")?.spend;

      expect(spend?.tokens).toBeGreaterThan(0);
      expect(spend?.estimated).toBe(true);
    }, WAIT);
  });

  it("ends a script that computes forever without stalling the Session", async () => {
    await seed("spin");

    const tools = await asked("spin", script("while (true) {}"));

    expect(tools.map(({ failed }) => failed)).toStrictEqual([true]);
    expect(tools[0]?.output).toContain("Script timed out: Execution exceeded its interrupt budget");
  });
});
