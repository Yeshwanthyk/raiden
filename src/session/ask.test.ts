import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import { DeskView } from "../protocol/desk.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";

const ORIGIN = "https://raiden.test";

const REPO = "acme/seeded";

const WAIT = { timeout: 8000 };

const QUESTION = {
  question: "Which colour?",
  why: "Both fit the page.",
  options: [{ label: "Blue" }, { label: "Green", detail: "As on the old page" }],
};

const WAITING = Ui.cases.waiting.make({
  question: QUESTION.question,
  why: QUESTION.why,
  options: QUESTION.options,
});

const ASK = `call ask_owner ${JSON.stringify(QUESTION)}`;

const ASK_BROWSER = `call ask_owner ${JSON.stringify({ ...QUESTION, browser: true })}`;

const openBrowser = async (session: string) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${session}/browser`, { method: "POST", redirect: "manual" });

const acceptedOf = Schema.decodeUnknownOption(Schema.Struct({ accepted: Schema.Literal(true) }));

const uiOf = Schema.decodeUnknownOption(Schema.Struct({ ui: Schema.fromJsonString(Ui) }));

const seed = async (session: string, parent: string | null) => {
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

    if (parent !== null) {
      state.storage.sql.exec(
        "INSERT INTO meta (slot, parent, kind) VALUES (0, ?, 'session')",
        parent,
      );
    }
  });
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, ?, 'session')",
      session,
      REPO,
      `Title ${session}`,
      JSON.stringify(Ui.cases.new.make({})),
      parent,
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

const linesOf = async (session: string) => {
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
    ? Option.match(transcript(frame.view), { onNone: () => [], onSome: ({ lines }) => lines })
    : [];
};

const shown = async (session: string) =>
  runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
    Option.getOrThrow(
      uiOf(state.storage.sql.exec("SELECT ui FROM sessions WHERE id = ?", session).one()),
    ),
  );

const asked = (ui: Ui) => {
  if (!Ui.guards.waiting(ui)) {
    return ui;
  }

  const { call, ...rest } = ui;

  expect(call).toMatch(/^tool_msg_\d+$/u);

  return rest;
};

const shows = async (session: string, ui: Ui, users: number) =>
  vi.waitFor(async () => {
    const lines = await linesOf(session);

    const { ui: seen } = await shown(session);

    expect({
      ui: asked(seen),
      users: lines.filter(({ role }) => role === "user").length,
    }).toStrictEqual({ ui, users });

    return lines;
  }, WAIT);

const post = async (session: string, key: string, text: string) => {
  const sent = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ text }),
  });

  return { status: sent.status, body: await sent.json() };
};

const say = async (session: string, key: string, text: string) => {
  const sent = await post(session, key, text);

  expect(sent).toStrictEqual({ status: 202, body: { operationId: key, accepted: true } });
};

const working = async (session: string, users: number) => {
  await shows(session, Ui.cases.running_turn.make({}), users);
};

const release = async (id: string) => {
  await runInDurableObject(env.Session.getByName("release"), async () => {
    await fetch(`https://model.raiden.test/release/${id}`, { method: "POST" });
  });
};

const answer = async (key: string, sent: string, text: string, session = "desk") => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ call: sent, text }),
  });

  return { status: response.status, body: await response.json() };
};

const SETTLED = Ui.cases.settled.make({});

beforeEach(async () => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
  });
});

describe("asking the owner", () => {
  it("resumes a project-free Captain with the explicit Desk answer after eviction", async () => {
    const id = "local-desk";

    const response = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": id },
      body: JSON.stringify({
        id,
        kind: "captain",
        text: ASK,
        model: { provider: "anthropic", model: "claude-haiku-4-5" },
      }),
    });

    expect(response.status).toBe(202);
    await shows(id, WAITING, 1);
    const { ui } = await shown(id);
    const call = Ui.guards.waiting(ui) ? (ui.call ?? "") : "";
    await evictDurableObject(env.Session.getByName(id));
    expect(await answer("old", "tool_msg_0", "Green", id)).toMatchObject({ status: 409 });
    expect(await answer("now", call, "Blue", id)).toMatchObject({
      status: 202,
      body: { accepted: true },
    });
    await shows(id, SETTLED, 2);
  });

  it("ends the turn, shows as waiting, and stays asked after an eviction", async () => {
    await seed("asks", null);
    await say("asks", "m1", ASK);

    const lines = await shows("asks", WAITING, 1);

    expect(lines.map(({ role }) => role)).toStrictEqual(["user", "tool"]);
    expect(lines.at(-1)?.tool?.output).toContain(
      "Which colour?\nBoth fit the page.\n- Blue\n- Green: As on the old page\n",
    );
    await evictDurableObject(env.Session.getByName("asks"));
    await say("asks", "m2", "hold asks-2\nBlue");
    await working("asks", 2);
    await release("asks-2");
    await shows("asks", WAITING, 2);
  });

  it("replies to a brief once without answering an intervening question", async () => {
    const session = "brief-reply";

    await seed(session, null);

    const reply = async (key: string) => {
      const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages?from=desk`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ text: "Please check the phone layout." }),
      });

      return { status: response.status, body: await response.json() };
    };

    await say(session, "original", ASK);
    await shows(session, WAITING, 1);

    const { ui } = await shown(session);

    const call = Ui.guards.waiting(ui) ? (ui.call ?? "") : "";

    expect(await answer("other-tab", call, "Blue", session)).toMatchObject({
      status: 202,
      body: { accepted: true },
    });
    await shows(session, SETTLED, 2);
    expect(await reply("first")).toMatchObject({ status: 202, body: { accepted: true } });
    await shows(session, SETTLED, 3);
    expect(await reply("first")).toMatchObject({ status: 202, body: { accepted: false } });
    await say(session, "ask", ASK);
    await shows(session, WAITING, 4);

    const next = await shown(session);

    expect(await reply("late")).toMatchObject({ status: 409 });
    await shows(session, WAITING, 4);
    expect(await shown(session)).toEqual(next);
  });

  it("won't offer a browser page when none is open", async () => {
    await seed("unseated", null);
    await say("unseated", "m1", ASK_BROWSER);

    const lines = await shows("unseated", SETTLED, 1);

    expect(JSON.stringify(lines)).toContain("No page is open in browse.");
    expect((await openBrowser("unseated")).status).toBe(409);
  });

  it("offers the open page after an eviction, until the owner answers", async () => {
    await seed("seated", null);
    await runInDurableObject(env.Session.getByName("seated"), (_, state) => {
      state.storage.kv.put("browse-seat", {
        session: "gone",
        target: "gone",
        viewport: { width: 1280, height: 800 },
      });
    });
    await evictDurableObject(env.Session.getByName("seated"));
    await say("seated", "m1", ASK_BROWSER);
    await shows("seated", { ...WAITING, browser: true }, 1);
    await evictDurableObject(env.Session.getByName("seated"));

    const gone = await openBrowser("seated");

    expect(gone.status).toBe(502);
    expect(await gone.text()).toContain("That page has closed.");

    const { ui } = await shown("seated");

    expect(
      await answer("done", Ui.guards.waiting(ui) ? (ui.call ?? "") : "", "Blue", "seated"),
    ).toMatchObject({ status: 202 });
    await vi.waitFor(async () => {
      expect((await openBrowser("seated")).status).toBe(409);
    }, WAIT);
  });

  it("waits through a child's report", async () => {
    await seed("waits", null);
    await seed("waits-child", "waits");
    await say("waits", "m1", ASK);
    await shows("waits", WAITING, 1);

    const handed = await env.Session.getByName("waits").childReports(
      "waits-child",
      1,
      [{ status: "ended", text: "It is in." }],
      [],
    );

    expect(handed).toStrictEqual({ settled: true });

    const lines = await shows("waits", WAITING, 2);

    expect(lines.at(-1)?.text).toContain("Answer:");
  });

  it("keeps the question when a message is refused, or sent again", async () => {
    await seed("refused", null);
    await say("refused", "m1", ASK);
    await shows("refused", WAITING, 1);
    expect((await post("refused", "m2", " ")).status).toBe(400);
    expect(await post("refused", "m1", ASK)).toStrictEqual({
      status: 202,
      body: { operationId: "m1", accepted: false },
    });
    await evictDurableObject(env.Session.getByName("refused"));
    await shows("refused", WAITING, 1);
  });

  it("does not wait for a message the owner has already sent", async () => {
    await seed("overtaken", null);
    await say("overtaken", "m1", `hold overtaken-1\n${ASK}`);
    await working("overtaken", 1);
    await say("overtaken", "m2", "Make it blue.");
    await release("overtaken-1");

    const lines = await shows("overtaken", SETTLED, 2);

    expect(lines.map(({ text }) => text).at(-1)).toBe("Answer: Make it blue.");
    expect(JSON.stringify(lines)).toContain("has already sent another message");
  });

  it.each([
    ["one", [{ label: "Blue" }]],
    ["same", [{ label: "Blue" }, { label: "Blue ", detail: "Again" }]],
  ])("refuses a question it cannot show (%s)", async (session, options) => {
    await seed(session, null);
    await say(session, "m1", `call ask_owner ${JSON.stringify({ question: "Blue?", options })}`);

    const lines = await shows(session, SETTLED, 1);

    expect(lines.find(({ role }) => role === "tool")?.tool?.failed).toBe(true);
  });

  it("is not a child's to ask", async () => {
    await seed("chief", null);
    await seed("chief-child", "chief");
    await say("chief-child", "m1", ASK);

    const lines = await shows("chief-child", SETTLED, 1);

    expect(lines.find(({ role }) => role === "tool")?.tool?.failed).toBe(true);
  });

  it("takes a Desk answer only for the question on screen, once", async () => {
    await seed("desk", null);
    await say("desk", "m1", ASK);
    await shows("desk", WAITING, 1);

    const { ui } = await shown("desk");

    const call = Ui.guards.waiting(ui) ? (ui.call ?? "") : "";

    expect(await answer("d0", "tool_msg_0", "Green")).toMatchObject({
      status: 409,
      body: { moved: "newer" },
    });
    expect(await answer("d1", call, "Blue")).toStrictEqual({
      status: 202,
      body: { operationId: `desk:${call}`, accepted: true },
    });
    await shows("desk", SETTLED, 2);
    expect(await answer("d2", call, "Blue")).toStrictEqual({
      status: 202,
      body: { operationId: `desk:${call}`, accepted: false },
    });

    const kinds = await runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
      state.storage.sql
        .exec("SELECT kind, by FROM desk_events WHERE session = 'desk' ORDER BY seq")
        .toArray(),
    );

    expect(kinds).toStrictEqual([
      { kind: "asked", by: null },
      { kind: "stale", by: null },
      { kind: "answered", by: "desk" },
    ]);
  });

  it("refuses a Chat option for a replaced question without posting it as a message", async () => {
    const session = "chat-option-replaced";

    await seed(session, null);
    await say(session, "m1", ASK);
    await shows(session, WAITING, 1);

    const first = (await shown(session)).ui;
    const call = Ui.guards.waiting(first) ? first.call : undefined;

    expect(call).toBeDefined();
    await say(session, "m2", ASK);
    await shows(session, WAITING, 2);

    const current = (await shown(session)).ui;
    const nextCall = Ui.guards.waiting(current) ? current.call : undefined;

    expect(nextCall).toBeDefined();
    expect(nextCall).not.toBe(call);

    const choose = async (question: string | undefined, text: string) => {
      const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `chat-${text}` },
        body: JSON.stringify({ call: question, text, by: "chat" }),
      });

      return { status: response.status, body: await response.json() };
    };

    expect(await choose(call, "Green")).toMatchObject({ status: 409, body: { moved: "newer" } });
    expect((await shown(session)).ui).toEqual(current);
    const lines = await shows(session, WAITING, 2);
    expect(lines.filter(({ role }) => role === "user").map(({ text }) => text)).toEqual([ASK, ASK]);

    expect(await choose(nextCall, "Blue")).toMatchObject({ status: 202, body: { accepted: true } });
    await shows(session, SETTLED, 3);

    const events = await runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
      state.storage.sql
        .exec("SELECT kind, call, by FROM desk_events WHERE session = ? ORDER BY seq", session)
        .toArray(),
    );

    expect(events).toContainEqual({ kind: "stale", call, by: null });
    expect(events).toContainEqual({ kind: "answered", call: nextCall, by: "chat" });
  });

  it("recovers an accepted answer if the session restarted before appending answered", async () => {
    const session = "recover-answer";
    await seed(session, null);
    await say(session, "question", ASK);
    await shows(session, WAITING, 1);
    const { ui } = await shown(session);
    const call = Ui.guards.waiting(ui) ? (ui.call ?? "") : "";
    expect(await answer("owner", call, "Blue", session)).toMatchObject({
      body: { accepted: true },
    });
    await shows(session, SETTLED, 2);
    const stub = env.Session.getByName(session);
    await runInDurableObject(stub, (_, state) => {
      expect(state.storage.sql.exec("DELETE FROM events WHERE kind = 'answered'").rowsWritten).toBe(
        1,
      );
    });
    await evictDurableObject(stub);
    await linesOf(session);
    await shows(session, SETTLED, 2);

    const closed = await runInDurableObject(stub, (_, state) =>
      state.storage.sql.exec("SELECT op FROM events WHERE kind = 'answered'").toArray(),
    );

    expect(closed).toEqual([{ op: `desk:${call}` }]);
    expect(await answer("retry", call, "Red", session)).toMatchObject({
      body: { accepted: false },
    });
    await shows(session, SETTLED, 2);
  });

  it.each(["answer", "escalate", "race"])(
    "screens an owner request before %s and survives restart",
    async (action) => {
      const parent = `boss-${action}`;
      const child = `${parent}-child`;
      await seed(parent, null);
      await seed(child, parent);

      const blocked = {
        status: "blocked",
        needs: "owner",
        summary: QUESTION.why,
        question: QUESTION.question,
      };

      await say(child, "m1", `call report ${JSON.stringify(blocked)}`);

      const call = await vi.waitFor(async () => {
        const { ui } = await shown(child);
        const pending = Ui.guards.ready(ui) ? ui.screening : undefined;
        expect(pending).toMatch(/^tool_msg_\d+$/u);

        return pending ?? "";
      }, WAIT);

      const stub = env.Session.getByName(child);
      const home = env.Home.getByName(OWNER);
      expect(await home.settleCrew(parent, child, true)).toMatchObject({ ok: false });

      const audit = async () =>
        runInDurableObject(home, (_, state) =>
          state.storage.sql
            .exec("SELECT kind FROM desk_events WHERE session = ? ORDER BY seq", child)
            .toArray()
            .map((row) => row.kind),
        );

      expect(await audit()).toEqual([]);
      await vi.waitFor(async () => {
        const reports = (await linesOf(parent)).filter((line) => line.origin === "child");
        expect(reports).toHaveLength(1);
        expect(reports[0]?.text).toContain(`subagent_decide with call ${call}`);
      }, WAIT);

      await evictDurableObject(stub);
      expect(await stub.reviewQuestion("other", call)).toMatchObject({ ok: false });
      expect(await stub.reviewQuestion(parent, call + "x")).toMatchObject({ ok: false });

      const direct = async () => {
        const response = await SELF.fetch(`${ORIGIN}/api/sessions/${child}/answer`, {
          method: "POST",
          headers: { "idempotency-key": "reply" },
          body: JSON.stringify({ call, text: "Green" }),
        });

        return { status: response.status, body: await response.json() };
      };

      expect(await direct()).toMatchObject({ status: 409 });

      expect(await audit()).toEqual([]);

      for (const key of [`desk:${call}`, `send:desk:${call}`, `send:review:${call}`]) {
        expect(await post(child, key, "Not an answer")).toMatchObject({ status: 400 });
      }

      if (action === "race") {
        const [answered, promoted] = await Promise.all([
          stub.reviewQuestion(parent, call, "Blue"),
          stub.reviewQuestion(parent, call),
        ]);

        expect(answered.ok).not.toBe(promoted.ok);

        if (promoted.ok) {
          const attempts = await Promise.all([direct(), direct()]);
          expect(attempts.filter(({ body }) => Option.isSome(acceptedOf(body)))).toHaveLength(1);
        }

        await shows(child, SETTLED, 2);
        await evictDurableObject(stub);
        expect(await stub.reviewQuestion(parent, call)).toMatchObject({ ok: false });
        expect(await audit()).toEqual(promoted.ok ? ["asked", "answered"] : []);

        return;
      }

      const review =
        action === "answer"
          ? { id: child, call, action, answer: "Blue" }
          : { id: child, call, action };

      await say(parent, "screen", `call subagent_decide ${JSON.stringify(review)}`);

      if (action === "answer") {
        const lines = await shows(child, SETTLED, 2);
        expect(lines.at(-2)).toMatchObject({ origin: "parent", text: "Blue" });
        await evictDurableObject(stub);
        expect(await stub.reviewQuestion(parent, call, "Blue")).toMatchObject({ ok: true });
        expect(await stub.reviewQuestion("other", call, "Blue")).toMatchObject({ ok: false });
        await shows(child, SETTLED, 2);
        expect(await stub.reviewQuestion(parent, call)).toMatchObject({ ok: false });
        expect(await audit()).toEqual([]);
        const enclosed = await stub.enclose("grandchild", "Continue", 1, []);
        expect(enclosed).toMatchObject({ ok: true, text: expect.not.stringContaining("Blue") });

        return;
      }

      const waiting = Ui.cases.waiting.make({ question: QUESTION.question, why: QUESTION.why });
      await shows(child, waiting, 1);
      expect(await stub.reviewQuestion(parent, call)).toMatchObject({ ok: true });
      expect(await stub.reviewQuestion(parent, call, "Blue")).toMatchObject({ ok: false });
      await stub.deliver("Check the layout", "send:layout");
      await shows(child, waiting, 2);
      await say(child, "note", "Also check the sidebar.");
      await shows(child, waiting, 3);
      await evictDurableObject(stub);
      const attempts = await Promise.all([direct(), direct()]);
      expect(attempts.filter(({ body }) => Option.isSome(acceptedOf(body)))).toEqual([
        {
          status: 202,
          body: { accepted: true, operationId: `send:desk:${call}` },
        },
      ]);
      expect(await direct()).toMatchObject({ status: 202, body: { accepted: false } });
      await shows(child, SETTLED, 4);
      expect(await stub.enclose("grandchild", "Continue", 1, [])).toMatchObject({
        ok: true,
        text: expect.stringContaining("\nGreen"),
      });
      expect((await audit()).filter((kind) => kind !== "stale")).toEqual(["asked", "answered"]);
      await vi.waitFor(async () => {
        const reports = (await linesOf(parent)).filter((line) => line.origin === "child");
        expect(reports.at(-1)?.text).toContain("Green");
      }, WAIT);
    },
  );
});

const deskOf = Schema.decodeUnknownOption(DeskView);

const chartOf = async (session: string, rev: number) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/visuals/${rev}`);

  return {
    status: response.status,
    type: response.headers.get("content-type"),
    body: response.status === 200 ? await response.text() : (await response.body?.cancel(), ""),
  };
};

describe("charts on the Desk", () => {
  const TRACK_CHART = "== board Migration, by table\ncolumns: queued | done\n+users: users";

  const ASK_CHART = "== hist Latency\nunit: ms\n50 120 | 100 400";

  const tracked = {
    key: "migrate",
    title: "Migrate the tables",
    steps: [
      { label: "Copy users", state: "done" },
      { label: "Copy orders", state: "now" },
    ],
    visual: TRACK_CHART,
  };

  it("keeps each chart in the Session that drew it and points the card and the ask at it", async () => {
    await seed("charted", null);
    await say(
      "charted",
      "m1",
      `call track_work ${JSON.stringify(tracked)}\ncall ask_owner ${JSON.stringify({ ...QUESTION, visual: ASK_CHART })}`,
    );

    await shows("charted", Ui.cases.waiting.make({ ...WAITING, visual: 2 }), 1);

    const desk = await SELF.fetch(`${ORIGIN}/api/desk`);

    const view = Option.getOrThrow(deskOf(await desk.json()));

    expect(view.tracks.find((each) => each.session === "charted")).toMatchObject({
      key: "migrate",
      status: "working",
      steps: tracked.steps,
      visual: 1,
    });

    expect(await chartOf("charted", 1)).toStrictEqual({
      status: 200,
      type: "text/plain; charset=utf-8",
      body: TRACK_CHART,
    });
    expect((await chartOf("charted", 2)).body).toBe(ASK_CHART);
    expect((await chartOf("charted", 9)).status).toBe(404);
  });
});

it.each([
  `call codemode ${JSON.stringify({ code: `await tools.ask_owner(${JSON.stringify(QUESTION)}); return "continued";` })}`,
  `with-status\n${ASK}`,
])("leaves Desk clear when rejecting %s", async (message) => {
  const id = message.startsWith("with-status") ? "mixed-ask" : "nested-ask";
  await seed(id, null);
  await say(id, "m1", message);
  const lines = await shows(id, SETTLED, 1);
  expect(lines.find((line) => line.tool)?.tool?.failed).toBe(true);
  await say(id, "m2", ASK);
  await shows(id, WAITING, 2);
});
