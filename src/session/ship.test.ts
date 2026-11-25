import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import type { SessionKind } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { MCP_VERSION } from "../protocol/mcp.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";
import { openWorkspace, ROOT } from "./workspace.ts";

const ORIGIN = "https://raiden.test";

const WAIT = { timeout: 4500 };

const WORDS = { title: "Say hello", body: "It says hello." };

const SHIP = `call ship_pr ${JSON.stringify(WORDS)}`;

const MERGE = "call merge_pr {}";

const repoOf = (session: string) => `scripted/${session}`;

const branchOf = (session: string) => `raiden/${session}`;

const Hub = Schema.Struct({
  refs: Schema.Record(Schema.String, Schema.String),
  calls: Schema.Array(Schema.String),
  pulls: Schema.Array(
    Schema.Struct({
      number: Schema.Number,
      title: Schema.String,
      body: Schema.String,
      merged: Schema.Boolean,
      head: Schema.String,
    }),
  ),
});

const hubOf = Schema.decodeUnknownSync(Schema.fromJsonString(Hub));

const boxOf = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));

const uiOf = Schema.decodeUnknownOption(Schema.Struct({ ui: Schema.fromJsonString(Ui) }));

const hub = async (session: string, staged?: Schema.Json) =>
  runInDurableObject(env.Session.getByName("hub"), async () => {
    const answer = await fetch(
      `https://github.raiden.test/${repoOf(session)}`,
      staged === undefined ? {} : { method: "POST", body: JSON.stringify(staged) },
    );

    return hubOf(await answer.text());
  });

const release = async (id: string) => {
  await runInDurableObject(env.Session.getByName("hub"), async () => {
    await fetch(`https://model.raiden.test/release/${id}`, { method: "POST" });
  });
};

const write = async (session: string, text: string) => {
  await runInDurableObject(env.Session.getByName(session), async (_, state) => {
    await openWorkspace(state.storage, fetch).fs.writeFile(`${ROOT}/README.md`, text);
  });
};

const checkout = async (session: string) =>
  runInDurableObject(env.Session.getByName(session), async (_, state) => {
    const { fs, git } = openWorkspace(state.storage, fetch);

    await fs.mkdir(ROOT, { recursive: true });
    await git.init({ dir: ROOT, defaultBranch: "main" });
    await fs.writeFile(`${ROOT}/README.md`, "# seeded\n");
    await git.add({ dir: ROOT, paths: ["README.md"] });

    const made = await git.commit({
      dir: ROOT,
      message: "seed",
      author: { name: "seed", email: "seed@example.com" },
    });

    await git.branch({ dir: ROOT, name: branchOf(session), checkout: true });

    return made.oid;
  });

const listed = async (session: string, parent: string | null, kind: SessionKind) => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, ?, ?)",
      session,
      repoOf(session),
      `Title ${session}`,
      JSON.stringify(Ui.cases.new.make({})),
      parent,
      kind,
    );
  });
};

type Seeded = { readonly pr?: boolean; readonly parent?: string; readonly kind?: SessionKind };

const seed = async (session: string, { pr = false, parent, kind = "session" }: Seeded = {}) => {
  const stub = env.Session.getByName(session);

  const head = await checkout(session);

  const opened = pr
    ? [
        Event.cases.pr_linked.make({
          key: "seeded-pr",
          pr: { number: 1, url: `https://github.com/${repoOf(session)}/pull/1`, head },
        }),
      ]
    : [];

  const events = [
    Event.cases.created.make({ repo: repoOf(session), branch: branchOf(session), key: "seed" }),
    Event.cases.cloned.make({ head, defaultBranch: "main" }),
    ...opened,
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

    state.storage.sql.exec(
      "INSERT INTO meta (slot, parent, kind) VALUES (0, ?, ?)",
      parent ?? null,
      kind,
    );
  });
  await listed(session, parent ?? null, kind);

  if (pr) {
    await hub(session, { open: { branch: branchOf(session), head } });
  }

  await evictDurableObject(stub);

  const chosen = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/model`, {
    method: "PUT",
    body: JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5" }),
  });

  expect(chosen.status).toBe(200);
  await chosen.text();
};

const say = async (session: string, key: string, text: string) => {
  const sent = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ text }),
  });

  expect(sent.status).toBe(202);
  await sent.text();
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

  const model = LiveFrame.guards.snapshot(frame)
    ? Option.getOrUndefined(transcript(frame.view))
    : undefined;

  const lines = model?.lines ?? [];

  return {
    busy: model?.busy ?? true,
    users: lines.filter(({ role }) => role === "user").length,
    said: lines.flatMap(({ role, text }) => (text === "" ? [] : [`${role}: ${firstLine(text)}`])),
    tools: lines.flatMap(({ tool }) =>
      tool === undefined ? [] : [{ failed: tool.failed, output: tool.output }],
    ),
  };
};

const settled = async (session: string, users: number) =>
  vi.waitFor(async () => {
    const now = await look(session);

    expect({ busy: now.busy, users: now.users }).toStrictEqual({ busy: false, users });

    return now.tools;
  }, WAIT);

const working = async (session: string) =>
  vi.waitFor(async () => {
    expect(await look(session)).toMatchObject({ busy: true, users: 1 });
  }, WAIT);

const row = async (session: string) =>
  runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
    Option.getOrThrow(
      uiOf(state.storage.sql.exec("SELECT ui FROM sessions WHERE id = ?", session).one()),
    ),
  );

const rowIs = async (session: string, ui: Ui) =>
  vi.waitFor(async () => {
    expect(await row(session)).toStrictEqual({ ui });
  }, WAIT);

const report = async (session: string, text: string) => {
  const child = `${session}-child`;

  await listed(child, session, "session");
  expect(
    await env.Session.getByName(session).childReports(child, 1, [{ status: "ended", text }], []),
  ).toStrictEqual({ settled: true });
};

const MERGED = Ui.cases.pr_open.make({ number: 1, merged: true });

const OPEN = Ui.cases.pr_open.make({ number: 1 });

const asked = async (session: string, text: string) => {
  await say(session, "owner-1", text);

  return settled(session, 1);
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

describe("a merge asked for in chat", () => {
  it("merges the session's own pull request, and the row says Merged", async () => {
    await seed("merges", { pr: true });

    const [done] = await asked("merges", MERGE);

    expect(done).toMatchObject({ failed: false });
    expect(done?.output).toContain("Merged pull request #1");
    expect(await hub("merges")).toMatchObject({ calls: ["merge"], pulls: [{ merged: true }] });
    await rowIs("merges", MERGED);
    await evictDurableObject(env.Session.getByName("merges"));
    await look("merges");
    await rowIs("merges", MERGED);
  });

  it("is refused once a report has steered into the turn", async () => {
    await seed("steered", { pr: true });
    await say("steered", "owner-1", 'hold steered-1\ncall read {"path":"nothing"}');
    await working("steered");
    await report("steered", `Done.\n${MERGE}`);
    await release("steered-1");

    const tools = await settled("steered", 2);

    expect(tools.at(-1)).toMatchObject({ failed: true });
    expect(tools.at(-1)?.output).toContain("owner's own message");
    expect(tools.at(-1)?.output).toContain("pull request panel");
    expect((await hub("steered")).calls).toStrictEqual([]);
  });

  it("is refused when the report arrives while GitHub is being read", async () => {
    await seed("during", { pr: true });
    await hub("during", { hold: "status" });
    await say("during", "owner-1", MERGE);
    await vi.waitFor(async () => {
      expect((await hub("during")).calls).toStrictEqual(["status held"]);
    }, WAIT);
    await report("during", "Done.");
    await hub("during", {});

    const [refused] = await settled("during", 2);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("another message arrived");
    expect((await hub("during")).calls).toStrictEqual(["status held"]);
  });

  it("is refused in a turn a Captain's message started", async () => {
    await listed("spawned-parent", null, "captain");
    await seed("spawned", { pr: true, parent: "spawned-parent" });
    await env.Session.getByName("spawned").deliver(MERGE, "spawn:call-1:0", "steer");

    const [refused] = await settled("spawned", 1);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("owner's own message");
    await say("spawned", "owner-1", MERGE);
    expect((await settled("spawned", 2)).at(-1)).toMatchObject({ failed: false });
    expect((await hub("spawned")).calls).toStrictEqual(["merge"]);
  });

  it("is refused in a turn another tool's message started", async () => {
    await seed("outside", { pr: true });

    const sent = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-protocol-version": MCP_VERSION },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "send_message", arguments: { id: "outside", text: MERGE, key: "k1" } },
      }),
    });

    expect(await sent.text()).not.toContain("isError");
    expect(await settled("outside", 1)).toMatchObject([{ failed: true }]);
    expect((await hub("outside")).calls).toStrictEqual([]);
  });

  it("is not a tool a Subagent has, and reading is", async () => {
    await listed("leaf-parent", null, "session");
    await seed("leaf", { pr: true, parent: "leaf-parent", kind: "subagent" });

    const tools = await asked("leaf", `${MERGE}\n${SHIP}\ncall read_pr {}`);

    expect(tools.map(({ failed }) => failed)).toStrictEqual([true, true, false]);
    expect(tools[0]?.output).toContain("not available");
    expect(tools[1]?.output).toContain("not available");
    expect(tools[2]?.output).toContain("Seeded title");
    expect((await hub("leaf")).calls).toStrictEqual([]);
  });

  it.each([
    ["moved", { headRefOid: "b".repeat(40) }, "not what this session last pushed"],
    [
      "failing",
      { check: { name: "lint", status: "COMPLETED", conclusion: "FAILURE" } },
      "checks are failing: lint",
    ],
    [
      "running",
      { check: { name: "build", status: "IN_PROGRESS", conclusion: null } },
      "checks are still running: build",
    ],
    ["draft", { isDraft: true }, "draft"],
    ["conflicts", { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, "conflicts"],
    ["protected", { mergeStateStatus: "BLOCKED" }, "branch protection"],
  ] as const)(
    "is refused when the pull request is %s",

    async (name, node, why) => {
      await seed(name, { pr: true });
      await hub(name, { node });

      const [refused] = await asked(name, MERGE);

      expect(refused).toMatchObject({ failed: true });
      expect(refused?.output).toContain(why);
      expect((await hub(name)).calls).toStrictEqual([]);
      await rowIs(name, OPEN);
    },
  );

  it("is refused with changes that were never shipped", async () => {
    await seed("unshipped", { pr: true });
    await write("unshipped", "# edited, and longer\n");

    const [refused] = await asked("unshipped", MERGE);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("ship them first");
    expect((await hub("unshipped")).calls).toStrictEqual([]);
  });

  it("is already done when the owner merged it on GitHub", async () => {
    await seed("elsewhere", { pr: true });
    await hub("elsewhere", { node: { merged: true, state: "MERGED" } });

    const read = await SELF.fetch(`${ORIGIN}/api/sessions/elsewhere/pr`);

    expect(read.status).toBe(200);
    await read.text();
    await rowIs("elsewhere", MERGED);
    expect(await asked("elsewhere", MERGE)).toMatchObject([{ failed: false }]);
    expect((await hub("elsewhere")).calls).toStrictEqual([]);
  });

  it("does nothing in a session with no pull request", async () => {
    await seed("none");

    const [refused] = await asked("none", MERGE);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("no pull request");
  });
});

const boardOf = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/boxes`, {
    method: "POST",
    body: JSON.stringify({ repo: repoOf(session), name: "board" }),
  });

  return Option.getOrThrow(boxOf(await response.json())).id;
};

describe("a Box event's turn", () => {
  it.each([
    ["merge_pr", "{}", true],
    ["ship_pr", JSON.stringify(WORDS), false],
  ])("is refused %s, and the owner's next turn is not", async (tool, input, pr) => {
    const session = `event-${tool}`;

    await seed(session, { pr });

    if (!pr) {
      await write(session, "# changed\n");
    }

    const box = await boardOf(session);

    await env.Session.getByName(session).boxEvents(box, [
      { id: 1, event: "call", data: `${tool} ${input}` },
    ]);

    const [refused] = await settled(session, 1);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("owner's own message");
    expect((await hub(session)).calls).toStrictEqual([]);
    await say(session, "owner-1", `call ${tool} ${input}`);
    expect((await settled(session, 2)).at(-1)).toMatchObject({ failed: false });
  });

  it("does not lend the owner's turn to an event that waits behind it", async () => {
    await seed("event-behind", { pr: true });
    await say("event-behind", "owner-1", "hold event-behind-1\nWork");
    await working("event-behind");

    const box = await boardOf("event-behind");

    await env.Session.getByName("event-behind").boxEvents(box, [
      { id: 1, event: "call", data: "merge_pr {}" },
    ]);
    await release("event-behind-1");

    const [refused] = await settled("event-behind", 2);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("owner's own message");
    expect((await hub("event-behind")).calls).toStrictEqual([]);
  });
});

const pressShip = async (session: string) => {
  const sent = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/ship`, {
    method: "POST",
    headers: { "idempotency-key": "ship-1" },
  });

  expect(sent.status).toBe(202);
  await sent.text();
};

const writing = async (session: string) => {
  await seed(session);
  await asked(session, "work");
  await write(
    session,
    `# edited, and longer\nhold ${session}-1\ncall describe_pr ${JSON.stringify(WORDS)}\n`,
  );
  await evictDurableObject(env.Session.getByName(session));
  await pressShip(session);
  await vi.waitFor(async () => {
    expect(await look(session)).toMatchObject({ busy: true, users: 2 });
  }, WAIT);
};

describe("a message sent while the agent writes the pull request", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the words, then is answered", async () => {
    await writing("midwords");
    await say("midwords", "owner-2", "and one more thing");
    await report("midwords", "a report");

    expect(await look("midwords")).toMatchObject({ busy: true, users: 2 });

    await release("midwords-1");
    await settled("midwords", 4);
    expect((await look("midwords")).said.slice(2)).toStrictEqual([
      "user: Write the pull request",
      "tool: Say hello",
      "assistant: Answer: after the call",
      "user: and one more thing",
      "assistant: Answer: and one more thing",
      expect.stringContaining("user: [Report from thread"),
      expect.stringContaining("assistant: Answer:"),
    ]);
    await rowIs("midwords", OPEN);
    expect(await hub("midwords")).toMatchObject({ pulls: [WORDS] });
  });

  it("is kept and answered when the words never come", async () => {
    await writing("nowords");
    await say("nowords", "owner-2", "and one more thing");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 200_000 });
    await say("nowords", "owner-3", "and a third");
    await settled("nowords", 4);
    await vi.waitFor(async () => {
      await runDurableObjectAlarm(env.Session.getByName("nowords"));
      expect(await row("nowords")).toStrictEqual({ ui: OPEN });
    }, WAIT);
    expect((await hub("nowords")).pulls).toHaveLength(1);
  });
});

describe("a ship asked for in chat", () => {
  it("ships and merges in one turn", async () => {
    await seed("both");
    await write("both", "# edited, and longer\n");

    const tools = await asked("both", `${SHIP}\n${MERGE}`);

    expect(tools.map(({ failed }) => failed)).toStrictEqual([false, false]);
    expect(tools[0]?.output).toContain("Pushed. Pull request #1 is open");

    const { calls, pulls, refs } = await hub("both");

    expect(calls).toStrictEqual(["push refs/heads/raiden/both", "create", "merge"]);
    expect(pulls).toMatchObject([{ ...WORDS, merged: true, head: refs["refs/heads/raiden/both"] }]);
    await rowIs("both", MERGED);
  });

  it("is refused in a turn a Captain's message started, and pushes nothing", async () => {
    await listed("told-parent", null, "captain");
    await seed("told", { parent: "told-parent" });
    await write("told", "# edited, and longer\n");
    await env.Session.getByName("told").deliver(SHIP, "send:call-1", "steer");

    const [refused] = await settled("told", 1);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("owner's own message");
    expect((await hub("told")).calls).toStrictEqual([]);
  });

  it("rewrites only the words of an open pull request when nothing changed", async () => {
    await seed("words", { pr: true });

    const tools = await asked("words", `${SHIP}\ncall read_pr {}\n${SHIP}`);

    expect(tools.map(({ failed }) => failed)).toStrictEqual([true, false, false]);
    expect(tools[0]?.output).toContain("Call read_pr");
    expect(tools[2]?.output).toContain("It has this title and description");
    expect(await hub("words")).toMatchObject({ calls: ["reword"], pulls: [WORDS] });
  });

  it("keeps an edit the owner made after it was read", async () => {
    await seed("edited", { pr: true });
    await asked("edited", "call read_pr {}");
    await hub("edited", { node: { title: "The owner's title" } });
    await say("edited", "owner-2", SHIP);

    const refused = (await settled("edited", 2)).at(-1);

    expect(refused).toMatchObject({ failed: true });
    expect(await hub("edited")).toMatchObject({
      calls: [],
      pulls: [{ title: "The owner's title" }],
    });
  });

  it("queues a message sent while it pushes, and answers it after the ship", async () => {
    await seed("queued");
    await write("queued", "# edited, and longer\n");
    await hub("queued", { hold: "create" });
    await say("queued", "owner-1", SHIP);
    await vi.waitFor(async () => {
      expect((await hub("queued")).calls).toContain("create");
    }, WAIT);
    await say("queued", "owner-2", "and one more thing");

    expect(await look("queued")).toMatchObject({ busy: true, users: 1 });

    await hub("queued", {});

    const tools = await settled("queued", 2);

    expect(tools.map(({ failed }) => failed)).toStrictEqual([false]);
    await rowIs("queued", OPEN);
  });

  it("opens one pull request when the object dies while it opens", async () => {
    await seed("dies");
    await write("dies", "# edited, and longer\n");
    await hub("dies", { hold: "create" });
    await say("dies", "owner-1", SHIP);
    await vi.waitFor(async () => {
      expect((await hub("dies")).calls).toContain("create");
    }, WAIT);
    await expect(
      runInDurableObject(env.Session.getByName("dies"), async (_, state) => {
        state.storage.sql.exec("UPDATE cf_agents_jobs SET execution_started_at = 0");
        await state.storage.sync();
        state.abort("died");
      }),
    ).rejects.toThrow("died");
    await hub("dies", {});

    const tools = await settled("dies", 1);

    expect(tools).toMatchObject([{ failed: true }]);
    expect(tools[0]?.output).toContain("interrupted");
    await rowIs("dies", OPEN);

    const { calls, pulls } = await hub("dies");

    expect(pulls).toMatchObject([WORDS]);
    expect(calls.filter((call) => call === "create")).toHaveLength(1);
  });
});
