import fc from "fast-check";
import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import type { QueueChange } from "../protocol/session.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";

const ORIGIN = "https://raiden.test";

const REPO = "acme/seeded";

const WAIT = { timeout: 8000 };

const uiOf = Schema.decodeUnknownOption(Schema.Struct({ ui: Schema.fromJsonString(Ui) }));

const seed = async (session: string) => {
  const stub = env.Session.getByName(session);

  await runInDurableObject(stub, (_, state) => {
    for (const event of [
      Event.cases.created.make({
        repo: REPO,
        branch: `raiden/${session}`,
        key: "seed",
        prompt: undefined,
      }),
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

const shown = async (session: string) => {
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

  const model = LiveFrame.guards.snapshot(frame) ? transcript(frame.view) : Option.none();

  return Option.getOrElse(model, () => ({ lines: [], queued: [] }));
};

const asked = async (session: string) =>
  (await shown(session)).lines.filter(({ role }) => role === "user").map(({ text }) => text);

const queuedIn = async (session: string) => (await shown(session)).queued;

const say = async (session: string, key: string, text: string) => {
  const sent = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ text }),
  });

  expect({ status: sent.status, body: await sent.json() }).toStrictEqual({
    status: 202,
    body: { operationId: key, accepted: true },
  });
};

const change = async (session: string, body: QueueChange) => {
  const answer = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/queue`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  return { status: answer.status, body: await answer.json() };
};

const OK = { status: 200, body: { ok: true } };

const idOf = async (session: string, text: string) => {
  const found = (await queuedIn(session)).find((each) => each.text === text);

  return Option.getOrThrow(Option.fromUndefinedOr(found)).id;
};

const release = async (id: string) => {
  await runInDurableObject(env.Session.getByName("release"), async () => {
    await fetch(`https://model.raiden.test/release/${id}`, { method: "POST" });
  });
};

const uiIs = async (session: string, ui: Ui) =>
  vi.waitFor(async () => {
    const row = await runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
      Option.getOrThrow(
        uiOf(state.storage.sql.exec("SELECT ui FROM sessions WHERE id = ?", session).one()),
      ),
    );

    expect(row.ui).toStrictEqual(ui);
  }, WAIT);

const held = async (session: string, first: string, ...queued: ReadonlyArray<string>) => {
  await seed(session);
  await say(session, `${session}-0`, first);
  await uiIs(session, Ui.cases.running_turn.make({}));
  await vi.waitFor(async () => expect(await asked(session)).toStrictEqual([first]), WAIT);

  for (const [index, text] of queued.entries()) {
    await say(session, `${session}-${index + 1}`, text);
  }
};

const texts = async (session: string) => (await queuedIn(session)).map(({ text }) => text);

beforeEach(async () => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
  });
});

describe("messages queued behind a running turn", () => {
  it("shows them, and goes through them in the order the owner left", async () => {
    await held("reorders", "hold reorders", "one", "two", "three");
    expect(await queuedIn("reorders")).toMatchObject([
      { text: "one", mode: "followUp", origin: "user" },
      { text: "two", mode: "followUp", origin: "user" },
      { text: "three", mode: "followUp", origin: "user" },
    ]);

    const one = await idOf("reorders", "one");

    const three = await idOf("reorders", "three");

    expect(await change("reorders", { action: "move", id: three, before: one })).toStrictEqual(OK);
    expect(await texts("reorders")).toStrictEqual(["three", "one", "two"]);
    expect(await change("reorders", { action: "move", id: one, before: null })).toStrictEqual(OK);
    expect(await texts("reorders")).toStrictEqual(["three", "two", "one"]);
    await release("reorders");
    await vi.waitFor(
      async () =>
        expect(await asked("reorders")).toStrictEqual(["hold reorders", "three", "two", "one"]),
      WAIT,
    );
    await uiIs("reorders", Ui.cases.settled.make({}));
  });

  it("puts a steered message into the running turn, ahead of the rest", async () => {
    const first = `hold steers\ncall ls ${JSON.stringify({ path: "/workspace" })}`;

    await held("steers", first, "later", "now");

    const now = await idOf("steers", "now");

    expect(await change("steers", { action: "mode", id: now, mode: "steer" })).toStrictEqual(OK);
    expect(await queuedIn("steers")).toMatchObject([
      { text: "now", mode: "steer" },
      { text: "later", mode: "followUp" },
    ]);
    await release("steers");
    await uiIs("steers", Ui.cases.settled.make({}));

    const { lines } = await shown("steers");

    expect(lines.map(({ role, text }) => (role === "user" ? text : role))).toStrictEqual([
      first,
      "tool",
      "now",
      "assistant",
      "later",
      "assistant",
    ]);
  });

  it("takes a steer back", async () => {
    await held("unsteers", "hold unsteers", "one", "two");

    const two = await idOf("unsteers", "two");

    await change("unsteers", { action: "mode", id: two, mode: "steer" });
    expect(await change("unsteers", { action: "mode", id: two, mode: "followUp" })).toStrictEqual(
      OK,
    );
    expect(await queuedIn("unsteers")).toMatchObject([
      { text: "two", mode: "followUp" },
      { text: "one", mode: "followUp" },
    ]);
    await release("unsteers");
    await uiIs("unsteers", Ui.cases.settled.make({}));
  });

  it("never runs a removed message, and ends its turn", async () => {
    await held("removes", "hold removes", "one", "two");

    const one = await idOf("removes", "one");

    expect(await change("removes", { action: "remove", id: one })).toStrictEqual(OK);
    expect(await texts("removes")).toStrictEqual(["two"]);
    expect(await change("removes", { action: "remove", id: one })).toMatchObject({ status: 409 });
    await release("removes");
    await uiIs("removes", Ui.cases.settled.make({}));
    expect(await asked("removes")).toStrictEqual(["hold removes", "two"]);
  });

  it("settles once every queued message is removed", async () => {
    await held("empties", "hold empties", "one");
    await change("empties", { action: "remove", id: await idOf("empties", "one") });
    await release("empties");
    await uiIs("empties", Ui.cases.settled.make({}));
    expect(await asked("empties")).toStrictEqual(["hold empties"]);
  });

  it("leaves alone what another agent sent", async () => {
    await held("foreign", "hold foreign", "mine");
    await env.Session.getByName("foreign").deliver("Do this next.", "send:parent:1", "queue");

    const items = await queuedIn("foreign");

    expect(items).toMatchObject([
      { text: "mine", origin: "user" },
      { text: "Do this next.", origin: "parent" },
    ]);

    const [mine, theirs] = items;

    for (const body of [
      { action: "mode", id: theirs?.id ?? 0, mode: "steer" },
      { action: "move", id: theirs?.id ?? 0, before: mine?.id ?? null },
      { action: "remove", id: theirs?.id ?? 0 },
    ] as const) {
      expect(await change("foreign", body)).toMatchObject({ status: 403 });
    }

    expect(await queuedIn("foreign")).toStrictEqual(items);
    await release("foreign");
    await uiIs("foreign", Ui.cases.settled.make({}));
  });

  it("refuses a message that already went in, and a place that is gone", async () => {
    await held("late", "hold late", "one", "two");

    const one = await idOf("late", "one");

    const two = await idOf("late", "two");

    await change("late", { action: "mode", id: one, mode: "steer" });
    expect(await change("late", { action: "move", id: two, before: one })).toMatchObject({
      status: 409,
    });
    await release("late");
    await uiIs("late", Ui.cases.settled.make({}));
    expect(await change("late", { action: "mode", id: two, mode: "steer" })).toMatchObject({
      status: 409,
    });
    expect(
      await SELF.fetch(`${ORIGIN}/api/sessions/late/queue`, { method: "POST", body: "{}" }),
    ).toMatchObject({ status: 400 });
  });

  it("keeps the order the owner left when the object dies", async () => {
    await held("dies", "hold dies", "one", "two");

    const one = await idOf("dies", "one");

    await change("dies", { action: "move", id: await idOf("dies", "two"), before: one });
    await expect(
      runInDurableObject(env.Session.getByName("dies"), async (_, state) => {
        state.storage.sql.exec("UPDATE cf_agents_jobs SET execution_started_at = 0");
        await state.storage.sync();
        state.abort("died");
      }),
    ).rejects.toThrow("died");
    expect(await texts("dies")).toStrictEqual(["two", "one"]);
    await release("dies");
    await vi.waitFor(
      async () => expect(await asked("dies")).toStrictEqual(["hold dies", "two", "one"]),
      WAIT,
    );
  });
});

const stop = async (session: string) => {
  const answer = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/interrupt`, {
    method: "POST",
    body: "{}",
  });

  return { status: answer.status, body: await answer.json() };
};

const backOf = (...back: ReadonlyArray<string>) => ({
  status: 200,
  body: { ok: true, back: back.map((text) => ({ text, files: [] })) },
});

const STILL = Ui.cases.ready.make({});

describe("stopping a turn", () => {
  it("hands back the owner's queued messages, steers first, and runs none of them", async () => {
    await held("stops", "hold stops", "one", "two", "now");
    await change("stops", { action: "mode", id: await idOf("stops", "now"), mode: "steer" });
    expect(await stop("stops")).toStrictEqual(backOf("now", "one", "two"));
    await release("stops");
    await uiIs("stops", STILL);
    expect(await queuedIn("stops")).toStrictEqual([]);
    await say("stops", "stops-after", "after");
    await uiIs("stops", Ui.cases.settled.make({}));
    expect(await asked("stops")).toStrictEqual(["hold stops", "after"]);
  });

  it("hands back nothing the second time", async () => {
    await held("twice", "hold twice", "one");
    expect(await stop("twice")).toStrictEqual(backOf("one"));
    expect(await stop("twice")).toStrictEqual(backOf());
    await release("twice");
    await uiIs("twice", STILL);
  });

  it("does nothing to a chat that is not running", async () => {
    await held("rests", "first");
    await uiIs("rests", Ui.cases.settled.make({}));
    expect(await stop("rests")).toStrictEqual(backOf());
    await uiIs("rests", Ui.cases.settled.make({}));
  });

  it("keeps the messages out of the queue when the object dies after a Stop", async () => {
    await held("stopdies", "hold stopdies", "one");
    expect(await stop("stopdies")).toStrictEqual(backOf("one"));
    await evictDurableObject(env.Session.getByName("stopdies"));
    await release("stopdies");
    expect(await queuedIn("stopdies")).toStrictEqual([]);
    await say("stopdies", "stopdies-after", "after");
    await uiIs("stopdies", Ui.cases.settled.make({}));
    expect(await asked("stopdies")).toStrictEqual(["hold stopdies", "after"]);
  });

  it("puts a waiting Thread report in the chat without starting a turn", async () => {
    await held("captain", "hold captain", "mine");
    await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES ('captain-child', ?, 'Seeded', 'Child', 0, ?, 0, 'captain', 'subagent')",
        REPO,
        JSON.stringify(Ui.cases.new.make({})),
      );
    });
    await env.Session.getByName("captain").childReports(
      "captain-child",
      1,
      [{ status: "done", summary: "The list is in.", proof: [] }],
      [],
    );
    expect(await queuedIn("captain")).toMatchObject([{ origin: "child" }, { text: "mine" }]);
    expect(await stop("captain")).toStrictEqual(backOf("mine"));
    await release("captain");
    await uiIs("captain", STILL);
    expect(await queuedIn("captain")).toStrictEqual([]);
    expect(await asked("captain")).toMatchObject([
      "hold captain",
      expect.stringContaining("The list is in."),
    ]);

    const before = (await shown("captain")).lines.length;

    await say("captain", "captain-after", "after");
    await uiIs("captain", Ui.cases.settled.make({}));
    expect((await shown("captain")).lines.length).toBeGreaterThan(before + 1);
  });

  it("takes back what a Captain queued, as before", async () => {
    await held("told", "hold told", "mine");
    await env.Session.getByName("told").deliver("Do this next.", "send:parent:1", "queue");
    expect(await stop("told")).toStrictEqual(backOf("mine"));
    await release("told");
    await uiIs("told", STILL);
    expect(await queuedIn("told")).toStrictEqual([]);
    expect(await asked("told")).toStrictEqual(["hold told"]);
  });
});

const stopCases = fc.sample(
  fc.array(fc.constantFrom("steer", "followUp", "remove"), { minLength: 2, maxLength: 5 }),
  { numRuns: 6, seed: 68 },
);

it.each(stopCases.map((ops, index) => ({ ops, index })))(
  "returns only surviving queued inputs once across stop and restart $index",
  async ({ ops, index }) => {
    const session = `order-${index}`;
    const inputs = ops.map((_, i) => `message-${i}`);
    await held(session, `hold ${session}`, ...inputs);

    for (const [i, text] of inputs.entries()) {
      const id = await idOf(session, text);

      if (ops[i] === "remove") {
        expect(await change(session, { action: "remove", id })).toEqual(OK);
      }

      if (ops[i] === "steer") {
        expect(await change(session, { action: "mode", id, mode: "steer" })).toEqual(OK);
      }
    }

    const expected = ["steer", "followUp"].flatMap((mode) =>
      inputs.filter((_, i) => ops[i] === mode),
    );

    expect(await stop(session)).toStrictEqual(backOf(...expected));
    await release(session);
    await evictDurableObject(env.Session.getByName(session));
    expect(await stop(session)).toStrictEqual(backOf());
    expect(await texts(session)).toEqual([]);
    expect(await asked(session)).toEqual([`hold ${session}`]);
  },
);
