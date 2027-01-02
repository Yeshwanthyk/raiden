import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import { reportsIn } from "../protocol/report.ts";
import { LiveFrame } from "../protocol/session.ts";
import type { SessionKind } from "../protocol/home.ts";
import { openReports } from "./report.ts";
import { openWorkspace, ROOT } from "./workspace.ts";
import { Event, Ui } from "./state.ts";

const ORIGIN = "https://raiden.test";

const REPO = "acme/seeded";

const HEAD = "0".repeat(40);

const retry = "RAIDEN_REPORT_RETRY" in env && env.RAIDEN_REPORT_RETRY === "1";
const supervise = "RAIDEN_SUPERVISE" in env && env.RAIDEN_SUPERVISE === "1";

const WAIT = { timeout: 8000 };

const record = async (session: string, events: ReadonlyArray<Event>) => {
  await runInDurableObject(env.Session.getByName(session), (_, state) => {
    for (const event of events) {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
        Date.now(),
        event._tag,
        JSON.stringify(event),
      );
    }
  });
};

const pick = async (session: string) => {
  const chosen = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/model`, {
    method: "PUT",
    body: JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5" }),
  });

  expect(chosen.status).toBe(200);
  await chosen.text();
};

const birth = (session: string, head = HEAD) => [
  Event.cases.created.make({
    repo: REPO,
    branch: `raiden/${session}`,
    key: "seed",
    prompt: undefined,
  }),
  Event.cases.cloned.make({ head, defaultBranch: "main" }),
];

const listed = async (session: string, parent: string | null) => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, ?, ?)",
      session,
      REPO,
      `Title ${session}`,
      JSON.stringify(Ui.cases.new.make({})),
      parent,
      parent === null ? "captain" : "session",
    );
  });
};

const seed = async (session: string, parent: string | null, ready = true) => {
  await record(session, ready ? birth(session) : []);
  await runInDurableObject(env.Session.getByName(session), (_, state) => {
    if (parent !== null) {
      state.storage.sql.exec(
        "INSERT INTO meta (slot, parent, kind) VALUES (0, ?, 'session')",
        parent,
      );
    }
  });
  await listed(session, parent);
  await evictDurableObject(env.Session.getByName(session));
  await pick(session);
};

const family = async (name: string) => {
  const parent = `${name}-parent`;

  const child = `${name}-child`;

  await seed(parent, null);
  await seed(child, parent);

  return { parent, child };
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

  return {
    busy: model?.busy ?? true,
    lines: model?.lines ?? [],
    users: (model?.lines ?? []).filter((line) => line.role === "user"),
  };
};

const systemOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literal("pi.system"),
      model: Schema.Array(Schema.Struct({ sections: Schema.Struct({ preamble: Schema.String }) })),
    }),
  ),
);

const preambleOf = async (session: string) =>
  runInDurableObject(env.Session.getByName(session), (_, state) =>
    state.storage.sql
      .exec("SELECT record FROM pi_entries ORDER BY id")
      .toArray()
      .flatMap(({ record }) => Option.toArray(systemOf(record)))
      .flatMap(({ model }) => model.map(({ sections }) => sections.preamble))
      .join("\n"),
  );

const settled = async (session: string, users: number) =>
  vi.waitFor(async () => {
    const now = await look(session);

    expect({ busy: now.busy, users: now.users.length }).toStrictEqual({ busy: false, users });

    return now.users;
  }, WAIT);

const told = async (session: string, reports: number) =>
  vi.waitFor(async () => {
    const { busy, users } = await look(session);

    const found = users.flatMap(({ text }) => reportsIn(text));

    expect({ busy, reports: found.length }).toStrictEqual({ busy: false, reports });
    expect(new Set(users.map(({ origin }) => origin))).toStrictEqual(new Set(["child"]));

    return found;
  }, WAIT);

const states = async (session: string, reports: number) =>
  (await told(session, reports)).map(({ state }) => state);

const bodies = async (session: string, messages: number) =>
  (await settled(session, messages)).map((line) => line.text);

const send = async (
  child: string,
  key: string,
  text: string,
  delivery: "steer" | "queue" = "steer",
) => {
  const sent = await env.Session.getByName(child).deliver(text, `send:${key}`, delivery);

  expect(sent).toMatchObject({ ok: true });
};

const working = async (session: string, users: number) =>
  vi.waitFor(async () => {
    const now = await look(session);

    expect({ busy: now.busy, users: now.users.length }).toStrictEqual({ busy: true, users });
  }, WAIT);

const release = async (id: string) => {
  await runInDurableObject(env.Session.getByName("release"), async () => {
    await fetch(`https://model.raiden.test/release/${id}`, { method: "POST" });
  });
};

const quiet = async (session: string) =>
  vi.waitFor(async () => {
    const left = await runInDurableObject(env.Session.getByName(session), (_, state) =>
      state.storage.sql.exec("SELECT count(*) AS n FROM reports WHERE acked = 0").one(),
    );

    expect(left.n).toBe(0);
  }, WAIT);

const done = (summary: string, file?: string) =>
  JSON.stringify({
    status: "done",
    summary,
    proof: [
      file === undefined
        ? { what: "npm test", result: "passed" }
        : { what: "a picture", result: "passed", file },
    ],
  });

beforeEach(async () => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
  });
});

describe("each run's answer reaches the parent once", () => {
  it("publishes acceptance of the current assignment to Home before notifying Desk", async () => {
    const { parent, child } = await family("crew-follow");
    const home = env.Home.getByName(OWNER);
    const operation = "send:current";
    await runInDurableObject(home, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO creates (id,key,body) VALUES (?, 'spawn:first', 'assignment')",
        child,
      );
    });

    const sent = await env.Session.getByName(child).deliver(
      `hold crew-report\ncall report ${done("Checked.")}`,
      operation,
      "queue",
      [],
      { objective: "Check the release", originals: [] },
    );

    expect(sent.ok).toBe(true);
    await working(child, 1);

    const evidence = () =>
      runInDurableObject(
        home,
        (_, state) =>
          state.storage.sql
            .exec("SELECT operation,accepted FROM crew_evidence WHERE child=?", child)
            .toArray()[0],
      );

    await vi.waitFor(
      async () => expect(await evidence()).toEqual({ operation, accepted: 0 }),
      WAIT,
    );

    const saved = await home.automation(
      parent,
      {
        action: "create",
        target: parent,
        name: "Review report",
        prompt: "Review the receipt",
        when: { crew: [child], reports: true },
        then: "notify",
      },
      "notify-report",
    );

    expect(saved).not.toHaveProperty("error");
    await runInDurableObject(home, (instance) => instance.alarm());

    const count = () =>
      runInDurableObject(
        home,
        (_, state) =>
          state.storage.sql
            .exec(
              "SELECT count(*) AS n FROM feed_cards WHERE json_extract(data,'$.target')=? AND json_extract(data,'$.kind')='reminder'",
              parent,
            )
            .one().n,
      );

    expect(await count()).toBe(0);
    await release("crew-report");
    expect(await states(parent, 1)).toEqual(["done"]);
    await vi.waitFor(
      async () => expect(Number((await evidence())?.accepted)).toBeGreaterThan(0),
      WAIT,
    );
    await runInDurableObject(home, (instance) => instance.alarm());
    await vi.waitFor(async () => expect(await count()).toBe(1), WAIT);
    await runInDurableObject(home, (instance) => instance.alarm());
    expect(await count()).toBe(1);
  });

  it("reports the answer of a run that ends normally, and its queued successor's", async () => {
    const { parent, child } = await family("queued");

    await send(child, "1", "hold queued-1\nfirst");
    await working(child, 1);
    await send(child, "2", "second", "queue");
    await release("queued-1");

    const reports = await told(parent, 2);

    expect(reports.map(({ state, body }) => [state, body.split("\n")[0]])).toStrictEqual([
      ["ended without a report", "Answer: first"],
      ["ended without a report", "Answer: second"],
    ]);
  });

  it("reports two messages that joined one run once", async () => {
    const { parent, child } = await family("joined");

    await send(child, "1", 'hold joined-1\ncall read {"path":"nothing"}');
    await working(child, 1);
    await send(child, "2", "second");
    await release("joined-1");
    await settled(child, 2);
    await quiet(child);

    expect(await bodies(parent, 1)).toStrictEqual([expect.stringContaining("Answer: second")]);
  });

  it("reports a run that fails once, and an owner's own turn never", async () => {
    const { parent, child } = await family("failing");

    await send(child, "1", "fail");

    expect(await bodies(parent, 1)).toStrictEqual([expect.stringContaining("The model said no.")]);

    const asked = await SELF.fetch(`${ORIGIN}/api/sessions/${child}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "owner-1" },
      body: JSON.stringify({ text: "hello" }),
    });

    expect(asked.status).toBe(202);
    await settled(child, 2);
    await quiet(child);
    await settled(parent, 1);
  });

  it("reports after the child is evicted before its parent could take it", async () => {
    await seed("evicted-parent", null, false);
    await seed("evicted-child", "evicted-parent");
    await send("evicted-child", "1", "first");
    await settled("evicted-child", 1);
    await send("evicted-child", "2", "second");
    await settled("evicted-child", 2);
    await send("evicted-child", "3", "third");
    await settled("evicted-child", 3);
    await evictDurableObject(env.Session.getByName("evicted-child"));
    await record("evicted-parent", birth("evicted-parent"));
    await evictDurableObject(env.Session.getByName("evicted-parent"));
    await look("evicted-child");
    await quiet("evicted-child");

    const said = await vi.waitFor(async () => {
      const { users } = await look("evicted-parent");

      const answers = users.flatMap(({ text }) => text.match(/^Answer: .+$/gmu) ?? []);

      expect(answers).toStrictEqual(["Answer: first", "Answer: second", "Answer: third"]);

      return users;
    }, WAIT);

    expect(said.length).toBeLessThan(3);
  });

  it("sends a report that was filed and not yet scheduled when the child died", async () => {
    const { parent, child } = await family("unscheduled");

    await runInDurableObject(env.Session.getByName(child), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO reports (id, data) VALUES ('filed', ?)",
        JSON.stringify({ status: "ended", text: "It is in." }),
      );
    });
    await evictDurableObject(env.Session.getByName(child));
    await look(child);
    expect(await states(parent, 1)).toStrictEqual(["ended without a report"]);
    await quiet(child);
  });

  it("passes a row this build cannot read, and the reports behind it", async () => {
    const { parent, child } = await family("unreadable");

    await runInDurableObject(env.Session.getByName(child), (_, state) => {
      for (const [id, report] of [
        ["paused", { status: "paused", summary: "Later." }],
        ["real", { status: "ended", text: "It is in." }],
      ] as const) {
        state.storage.sql.exec(
          "INSERT INTO reports (id, data) VALUES (?, ?)",
          id,
          JSON.stringify(report),
        );
      }
    });
    await evictDurableObject(env.Session.getByName(child));
    await look(child);

    const [text] = await bodies(parent, 1);

    expect(text?.match(/^(It .+|Later.*)$/gmu)).toStrictEqual([
      "It filed a report this build cannot read.",
      "It is in.",
    ]);
    await quiet(child);
  });

  it("takes a batch handed over twice as one message", async () => {
    const { parent, child } = await family("twice");

    const hand = async () =>
      env.Session.getByName(parent).childReports(
        child,
        1,
        [{ status: "ended", text: "It is in." }],
        [],
      );

    expect(await hand()).toStrictEqual({ settled: true });
    await settled(parent, 1);
    await evictDurableObject(env.Session.getByName(parent));

    expect(await hand()).toStrictEqual({ settled: true });
    await settled(parent, 1);
    expect(
      await env.Session.getByName(parent).childReports(
        "stranger",
        1,
        [{ status: "ended", text: "x" }],
        [],
      ),
    ).toStrictEqual({ settled: true });
    await settled(parent, 1);
  });
});

describe("a stated report", () => {
  it("ends the turn and is the only report of it", async () => {
    const { parent, child } = await family("stated");

    await send(child, "1", `call report ${done("The list is in.")}`);

    const [text] = await bodies(parent, 1);

    expect(text).toBe(
      `[Report from thread "Title ${child}" · ${child} · done]\nThe list is in.\nProof:\n- passed: npm test`,
    );
    await settled(child, 1);
    await quiet(child);
    await settled(parent, 1);
  });

  it("leaves a message that came in after the call with a report of its own", async () => {
    const { parent, child } = await family("after");

    await send(child, "1", `hold after-1\ncall report ${done("One.")}`);
    await working(child, 1);
    await send(child, "2", "second", "queue");
    await release("after-1");

    expect(await states(parent, 2)).toStrictEqual(["done", "ended without a report"]);
  });

  it("brings the proof's files to the parent and refuses one it does not have", async () => {
    const { parent, child } = await family("proof");

    const file = "a".repeat(32);

    await env.FILES.put(`sessions/${child}/${file}`, "a video", {
      httpMetadata: { contentType: "video/mp4" },
      customMetadata: { name: "a.mp4" },
    });
    await send(child, "1", `call report ${done("Seen.", file)}`);

    const [line] = await settled(parent, 1);

    expect(line?.files.map((each) => each.file)).toStrictEqual([file]);
    expect(await env.FILES.head(`sessions/${parent}/${file}`)).not.toBeNull();
    await settled(child, 1);
    await send(child, "2", `call report ${done("Unseen.", "b".repeat(32))}`);

    expect(await states(parent, 2)).toStrictEqual(["done", "ended without a report"]);
  });
});

const excerpt = async (session: string) =>
  (await env.Session.getByName(session).summary("Title")).excerpt;

describe("a child's status", () => {
  it("shows the Captain its grandchild's effective configuration and clone error", async () => {
    const captain = "inspect-captain";
    const thread = "inspect-thread";
    const child = "inspect-grandchild";

    await seed(captain, null);
    await seed(thread, captain);
    await seed(child, thread, false);
    await record(child, [
      Event.cases.created.make({
        repo: REPO,
        branch: "raiden/test",
        key: "seed",
        prompt: undefined,
      }),
      Event.cases.clone_failed.make({ reason: "repository unavailable", retryable: true }),
    ]);
    await runInDurableObject(env.Session.getByName(child), (_, state) => {
      state.storage.sql.exec("UPDATE meta SET runner = 'studio' WHERE slot = 0");
    });
    await evictDurableObject(env.Session.getByName(child));
    await send(captain, "1", `call subagent_status {"id":"${child}"}`);
    await settled(captain, 1);
    const output = (await look(captain)).lines.find((line) => line.role === "tool")?.tool?.output;

    expect(output).toContain("Model: anthropic/claude-haiku-4-5, effort ");
    expect(output).toContain("Command backend: paired runner studio");
    expect(output).toContain("Failure (clone): repository unavailable");
  });

  it("keeps an old report apart from the work after it", async () => {
    const { child } = await family("status");

    await send(child, "1", `call report ${done("The list is in.")}`);
    await settled(child, 1);
    await quiet(child);

    const report = "done\nThe list is in.\nProof:\n- passed: npm test";

    expect(await excerpt(child)).toBe(report);

    await send(child, "2", "hold status-2\nsecond");
    await working(child, 2);

    expect(await excerpt(child)).toBe(
      `It has a newer message and has not answered it yet.\n\nLast report: ${report}`,
    );

    await release("status-2");
    await settled(child, 2);
    await quiet(child);

    expect(await excerpt(child)).toBe(
      "ended without a report\nAnswer: second\nRead its transcript before relying on this.",
    );

    const asked = await SELF.fetch(`${ORIGIN}/api/sessions/${child}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "owner-status" },
      body: JSON.stringify({ text: "the owner's" }),
    });

    expect(asked.status).toBe(202);
    await asked.text();
    await settled(child, 3);

    expect(await excerpt(child)).toBe(
      "Since its last report: Answer: the owner's\n\nLast report: ended without a report\nAnswer: second\nRead its transcript before relying on this.",
    );
  });
});

describe("stopping a child", () => {
  it("reports an owner's stop, and nothing when the parent stopped it", async () => {
    const { parent, child } = await family("stopped");

    await send(child, "1", "hold stopped-1\nfirst");
    await working(child, 1);
    await env.Session.getByName(child).cancelChild(parent);
    await settled(child, 1);
    await send(child, "2", "hold stopped-2\nsecond");
    await working(child, 2);

    const stop = await SELF.fetch(`${ORIGIN}/api/sessions/${child}/interrupt`, { method: "POST" });

    expect(stop.ok).toBe(true);
    await release("stopped-1");
    await release("stopped-2");

    expect(await states(parent, 1)).toStrictEqual(["stopped by the owner or the Captain"]);
    await quiet(child);
    await settled(parent, 1);
  });
});

describe("stopping a Thread's Subagent from above it", () => {
  it("tells the Thread, which would wait for the report otherwise", async () => {
    const { parent, child } = await family("stopped-above");

    await send(child, "1", "hold stopped-above-1\nfirst");
    await working(child, 1);
    await env.Session.getByName(child).cancelChild("its-captain");
    await release("stopped-above-1");

    expect(await states(parent, 1)).toStrictEqual(["stopped by the owner or the Captain"]);
    await quiet(child);
    await settled(parent, 1);
  });
});

const begun = async (child: string, parent: string, kind: SessionKind) => {
  await seed(parent, null);
  await record(child, birth(child));
  await listed(child, parent);
  await evictDurableObject(env.Session.getByName(child));
  await pick(child);
  await env.Session.getByName(child).begin(
    REPO,
    "Start.",
    "seed",
    parent,
    undefined,
    undefined,
    kind,
  );
};

const tool = async (session: string) => {
  const { lines } = await look(session);

  return lines.find(({ role }) => role === "tool");
};

const start = async (
  id: string,
  text: string,
  kind: SessionKind = "session",
  repo?: string | null,
) =>
  SELF.fetch(`${ORIGIN}/api/sessions`, {
    method: "POST",
    headers: { "idempotency-key": id },
    body: JSON.stringify({
      id,
      text,
      repo,
      kind,
      model: { provider: "anthropic", model: "claude-haiku-4-5" },
    }),
  });

const read = async (id: string) =>
  runInDurableObject(env.Session.getByName(id), async (_, state) =>
    openWorkspace(state.storage).fs.readFile(`${ROOT}/notes/plan.txt`, "utf8"),
  );

describe("project-free crews", () => {
  it("refuses malformed repositories, paired runners and repository-only endpoints", async () => {
    expect((await start("bad-repo", "hello", "session", "")).status).toBe(400);
    const id = "without-project";

    const runner = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": id },
      body: JSON.stringify({ id, text: "hello", runner: "laptop" }),
    });

    expect(runner.status).toBe(400);
    expect((await start(id, "hello")).status).toBe(202);
    await settled(id, 1);

    for (const path of ["changes", "pr", "sandbox", "preview-start"]) {
      const response = await SELF.fetch(`${ORIGIN}/api/sessions/${id}/${path}`, {
        method: path === "preview-start" ? "POST" : "GET",
      });

      expect(response.status, path).toBe(409);
    }
  });

  it("drains the first prompt once, persists files across eviction and copies them into an independent fork", async () => {
    const id = "local-root";
    const text = 'call write {"path":"notes/plan.txt","content":"first"}';
    const created = await start(id, text);
    expect(await created.json()).toMatchObject({ accepted: true });
    await settled(id, 1);
    expect((await tool(id))?.tool).toMatchObject({ failed: false });
    await evictDurableObject(env.Session.getByName(id));
    expect(await read(id)).toBe("first");
    expect(await (await start(id, text, "session", null)).json()).toMatchObject({
      accepted: false,
    });
    expect((await start(id, text, "session", REPO)).status).toBe(409);
    await settled(id, 1);
    await runInDurableObject(env.Session.getByName(id), async (_, state) => {
      const { fs } = openWorkspace(state.storage);
      await fs.mkdir(`${ROOT}/empty`);

      for (let i = 0; i < 130; i += 1) {
        await fs.writeFile(`${ROOT}/notes/${i}.txt`, String(i), { mode: 0o755 });
      }

      await fs.writeFile(`${ROOT}/notes/large`, new Uint8Array(1024 * 1024 + 1).fill(42));
    });
    const fork = "local-fork";

    const response = await SELF.fetch(`${ORIGIN}/api/sessions/fork`, {
      method: "POST",
      headers: { "idempotency-key": "copy" },
      body: JSON.stringify({ id: fork, from: id }),
    });

    expect(await response.json()).toMatchObject({ accepted: true });
    expect(await read(fork)).toBe("first");
    await runInDurableObject(env.Session.getByName(fork), async (_, state) => {
      const { fs } = openWorkspace(state.storage);
      expect((await fs.stat(`${ROOT}/empty`)).isDirectory).toBe(true);
      expect(await fs.find(`${ROOT}/notes`)).toHaveLength(132);
      expect((await fs.stat(`${ROOT}/notes/129.txt`)).mode & 0o777).toBe(0o755);
      expect((await fs.stat(`${ROOT}/notes/large`)).size).toBe(1024 * 1024 + 1);
    });
    await pick(fork);
    await send(fork, "next", 'call write {"path":"notes/plan.txt","content":"second"}');
    await settled(fork, 2);
    expect(await read(fork)).toBe("second");
    expect(await read(id)).toBe("first");
  });

  it("runs a Captain, Thread and Subagent without creating a project or sharing the Captain's workspace", async () => {
    const id = "local-captain";
    const home = env.Home.getByName(OWNER);
    const task = { title: "Plan", kind: "thread", prompt: "Make a plan", words: 0 };
    const started = await start(id, `call subagent_spawn ${JSON.stringify(task)}`, "captain", null);
    expect(started.status).toBe(202);

    const mixed = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "mixed" },
      body: JSON.stringify({ id: "mixed", parent: id, repo: REPO, text: "hello" }),
    });

    expect(mixed.status).toBe(400);

    const thread = await vi.waitFor(async () => {
      const crew = await home.crew(id);
      expect(crew).toMatchObject([{ repo: null, kind: "session", parent: id }]);

      return crew[0]?.id ?? "";
    }, WAIT);

    await settled(thread, retry ? 2 : 1);
    await settled(id, 2);
    await evictDurableObject(env.Session.getByName(thread));
    await send(thread, "spawn", 'call subagent_spawn {"title":"Notes","prompt":"Summarize"}');
    await vi.waitFor(async () => {
      expect(await home.crew(thread)).toMatchObject([
        { repo: null, parent: thread, kind: "subagent" },
      ]);
    }, WAIT);
    await settled(thread, retry ? 4 : 3);
    const file = "c".repeat(32);
    await env.FILES.put(`sessions/${thread}/${file}`, "proof", {
      httpMetadata: { contentType: "video/mp4" },
      customMetadata: { name: "proof.mp4" },
    });
    await send(thread, "proof", `call report ${done("Ready.", file)}`);
    await vi.waitFor(async () => {
      expect(await env.FILES.head(`sessions/${id}/${file}`)).not.toBeNull();
    }, WAIT);
    await settled(thread, retry ? 5 : 4);
    const listing = await SELF.fetch(`${ORIGIN}/api/sessions`);
    expect(await listing.json()).toMatchObject({
      projects: [],
      sessions: expect.arrayContaining([
        expect.objectContaining({ id, title: "Captain", repo: null }),
      ]),
    });
    await runInDurableObject(env.Session.getByName(id), async (_, state) => {
      await openWorkspace(state.storage).fs.writeFile(`${ROOT}/private.txt`, "captain");
    });

    for (const child of await home.crew(id)) {
      const found = await runInDurableObject(env.Session.getByName(child.id), async (_, state) =>
        openWorkspace(state.storage).fs.find(ROOT, "private.txt"),
      );

      expect(found).toEqual([]);
    }

    expect(await home.settleCrew(id, thread, true)).toMatchObject({ ok: true });
  });

  it("lets a crew discover and share a delegated watch while refusing subagent task scheduling", async () => {
    const captain = "guide-captain";
    const guide = 'call skill {"name":"automations"}';
    const home = env.Home.getByName(OWNER);
    expect((await start(captain, guide, "captain", null)).status).toBe(202);
    await settled(captain, 1);

    const spawn = async (parent: string, kind: string) => {
      await send(
        parent,
        "spawn",
        "call subagent_spawn " + JSON.stringify({ kind, title: "Guide", prompt: guide, words: 0 }),
      );

      return vi.waitFor(async () => {
        const [child] = await home.crew(parent);
        expect.assert(child);
        await settled(child.id, retry ? 2 : 1);

        return child.id;
      }, WAIT);
    };

    const thread = await spawn(captain, "thread");
    const worker = await spawn(thread, "subagent");

    for (const id of [captain, thread, worker]) {
      const lines = (await look(id)).lines;
      expect(lines.some((line) => line.tool?.output?.includes("wakeAgent"))).toBe(true);
    }

    const connected = await SELF.fetch(ORIGIN + "/api/mcp/servers", {
      method: "POST",
      body: JSON.stringify({ name: "guide", url: "https://mcp.raiden.test/mcp?suite=feed-guide" }),
    });

    expect(connected.status, await connected.text()).toBe(200);

    const read = (await home.watchSources(worker, "guide")).find(
      (tool) => tool.readable && tool.name === "read",
    );

    expect.assert(read);

    await send(worker, "sources", 'call watch_sources {"server":"guide"}');
    await settled(worker, retry ? 3 : 2);
    expect(
      (await look(worker)).lines.some((line) => line.tool?.output?.includes(read.revision)),
    ).toBe(true);

    const settings = {
      action: "create",
      name: "Check for changes",
      prompt: "Summarize changes",
      time: "10:30",
      zone: "UTC",
      model: "anthropic/claude-haiku-4-5",
    };

    await send(
      worker,
      "watch",
      "call automation " +
        JSON.stringify({
          ...settings,
          mode: "feed",
          feed: { server: "guide", read: "read", revision: read.revision, args: "{}" },
        }),
    );
    await settled(worker, retry ? 4 : 3);

    for (const actor of [captain, thread, worker]) {
      expect(await home.automation(actor, { action: "list" }, null)).toMatchObject({
        entries: [
          {
            rule: { creator: worker, target: thread, mode: "feed", feed: { audience: "subagent" } },
          },
        ],
      });
    }

    await send(
      worker,
      "attempt",
      "call automation " + JSON.stringify({ ...settings, mode: "task" }),
    );
    await settled(worker, retry ? 5 : 4);
    expect(
      (await look(worker)).lines.some((line) =>
        line.tool?.output?.includes("No such automation in this scope"),
      ),
    ).toBe(true);
  });

  it.each(["link_pr", "container", "serve", "box_list", "subagent_diff", "skill"])(
    "gates %s on the first turn and after reopening",
    async (name) => {
      const id = `local-${name}`;
      const call = `call ${name} {"name":"repo-setup"}`;
      expect((await start(id, call)).status).toBe(202);
      await settled(id, 1);
      await evictDurableObject(env.Session.getByName(id));
      await send(id, "again", call);
      await settled(id, 2);

      const results = (await look(id)).lines
        .filter((line) => line.role === "tool")
        .map((line) => line.tool?.output);

      const blocked = expect.stringContaining(
        name === "skill" ? "requires a project" : "not available",
      );

      expect(results).toEqual([blocked, blocked]);
    },
  );
});

describe("a Captain with a Thread's Subagent", () => {
  it("lists, refuses to settle while it works, and settles it when it is done", async () => {
    const captain = "run-captain";

    const thread = "run-thread";

    const worker = "run-worker";

    await seed(captain, null);
    await seed(thread, captain);
    await listed(worker, thread);

    const asked = async (turn: string, call: string) => {
      const before = (await look(captain)).lines.filter(({ role }) => role === "tool").length;

      await send(captain, turn, call);
      await settled(captain, Number(turn));

      const { lines } = await look(captain);

      return lines.filter(({ role }) => role === "tool").slice(before);
    };

    const home = env.Home.getByName(OWNER);

    expect(await asked("1", "call subagent_status {}")).toMatchObject([
      { tool: { failed: false, output: expect.stringContaining(`  - ${worker} · `) } },
    ]);

    const settle = `call subagent_settle {"id":"${worker}"}`;

    await home.publish(worker, { rev: 900, ui: Ui.cases.running_turn.make({}) });
    expect(await asked("2", settle)).toMatchObject([{ tool: { failed: true } }]);
    expect(await home.resting(worker)).toBe(false);

    await home.publish(worker, { rev: 901, ui: Ui.cases.settled.make({}) });
    expect(await asked("3", settle)).toMatchObject([{ tool: { failed: false } }]);
    expect(await home.resting(worker)).toBe(true);

    const batch = `call subagent_settle {"ids":["${thread}","${worker}","${thread}"]}`;
    await home.publish(thread, { rev: 902, ui: Ui.cases.settled.make({}) });
    expect(await asked("4", batch)).toMatchObject([
      {
        tool: {
          failed: false,
          output: expect.stringContaining(`Settled ${thread}.\nSettled ${worker}.`),
        },
      },
    ]);
    expect(await home.resting(thread)).toBe(true);
    expect(
      await asked("5", `call subagent_settle {"ids":["${worker}"],"settled":false}`),
    ).toMatchObject([{ tool: { failed: false } }]);
    expect(await home.resting(thread)).toBe(false);
    expect(await home.resting(worker)).toBe(false);
  });
});

describe("a child that has just begun", () => {
  it("has the tools of its tier without being put to sleep first", async () => {
    const parent = "fresh-parent";

    const child = "fresh-child";

    await begun(child, parent, "session");
    await send(child, "1", `call report ${done("The list is in.")}`);

    expect(await states(parent, 1)).toStrictEqual(["done"]);
  });

  const tools = {
    subagent_status: {},
    subagent_diff: { id: "missing" },
    subagent_read: { id: "missing" },
    subagent_decide: { id: "missing", call: "q", action: "escalate" },
  };

  it.each(Object.entries(tools))(
    "exposes %s only to Threads before and after eviction",
    async (name, args) => {
      for (const n of [0, 1, 2, 3]) {
        const leaf = n % 2 === 1;
        const child = `reach-${name}-${n}`;
        await begun(child, `${child}-parent`, leaf ? "subagent" : "session");

        if (n >= 2) {
          await evictDurableObject(env.Session.getByName(child));
        }

        await send(child, "1", `call ${name} ${JSON.stringify(args)}`);
        await settled(child, 1);
        const result = (await tool(child))?.tool;
        expect(result?.failed).toBe(leaf || name !== "subagent_status");
        expect(result?.output.includes("not available")).toBe(leaf);
      }
    },
  );
});

const ENDINGS = {
  done: {
    script: (index: number) => `call report ${done(`Child ${index} is in.`)}`,
    state: "done",
  },
  blocked: {
    script: () =>
      `call report ${JSON.stringify({ status: "blocked", summary: "Stuck.", needs: "parent", question: "Which?" })}`,
    state: "blocked, needs you",
  },
  failed: {
    script: () =>
      `call report ${JSON.stringify({ status: "failed", summary: "It broke.", reason: "broken" })}`,
    state: "failed",
  },
  ended: { script: (index: number) => `Child ${index} answered.`, state: "ended without a report" },
} as const;

const CHILDREN = ["done", "blocked", "failed", "ended"] as const;

const FANS = [
  { run: "in order", order: [0, 1, 2, 3], evicted: ["blocked", "ended"] },
  { run: "reversed", order: [3, 2, 1, 0], evicted: ["done", "failed"] },
];

const byName = (a: string, b: string) => a.localeCompare(b);

describe("a fan-out", () => {
  it.each(FANS)(
    "brings the parent one report per child, finished $run",
    async ({ run, order, evicted }) => {
      const fan = `fan-${run.replace(" ", "-")}`;

      const parent = `${fan}-parent`;

      const children = CHILDREN.map((ending, index) => ({ ending, name: `${fan}-child-${index}` }));

      await seed(parent, null);

      for (const [index, { ending, name }] of children.entries()) {
        await seed(name, parent);
        await send(name, "1", `hold ${name}\n${ENDINGS[ending].script(index)}`);
        await working(name, 1);
      }

      for (const { ending, name } of order.flatMap((index) => children.slice(index, index + 1))) {
        await release(name);

        if (evicted.includes(ending)) {
          await evictDurableObject(env.Session.getByName(name));
        }
      }

      const reports = await told(parent, children.length);

      expect(reports.map(({ child, state }) => `${child} ${state}`).toSorted(byName)).toStrictEqual(
        children.map(({ ending, name }) => `${name} ${ENDINGS[ending].state}`).toSorted(byName),
      );

      for (const { name } of children) {
        await quiet(name);
      }
    },
  );
});

const batch = async (id: string, titles: ReadonlyArray<string>) => {
  const tasks = titles.map((title) => ({ title, kind: "thread", prompt: title, words: 0 }));
  const text = `call subagent_spawn ${JSON.stringify({ tasks })}`;

  expect((await start(id, text, "captain", null)).status).toBe(202);
};

const crewTitles = async (id: string) =>
  (await env.Home.getByName(OWNER).crew(id)).map((row) => row.title ?? "").toSorted(byName);

const inHome = async (statement: string) =>
  runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(statement);
  });

describe("a batch spawn", () => {
  it("keeps the children that started when another start throws", async () => {
    const id = "batch-throws";

    await inHome(
      "CREATE TRIGGER broken_start BEFORE INSERT ON sessions WHEN NEW.title = 'Broken' BEGIN SELECT RAISE(ABORT, 'broken start'); END",
    );
    await batch(id, ["One", "Broken", "Three"]);
    await vi.waitFor(async () => {
      const read = await env.Session.getByName(id).readTranscript({});
      const text = read.ok ? read.text : read.detail;

      expect(text).toContain("Spawned 2 threads");
      expect(text).toContain("Broken: Its start could not be confirmed.");
    }, WAIT);
    await inHome("DROP TRIGGER broken_start");

    expect(await crewTitles(id)).toStrictEqual(["One", "Three"]);
  });

  it("makes one Thread of two tasks with the same title", async () => {
    const id = "batch-twins";

    await batch(id, ["Same", "Same", "Other"]);
    await vi.waitFor(async () => {
      expect(await crewTitles(id)).toStrictEqual(["Other", "Same"]);
    }, WAIT);
  });
});

describe("Captain handoff efficiency", () => {
  it("only retries prose when enabled and never repeats work", async () => {
    const { parent, child } = await family("recover-answer");
    const prompt = `retry call report ${done("Recovered")}\nPlain answer`;
    await env.Session.getByName(child).deliver(prompt, "send:recover", "steer", [], {
      objective: "Check",
      originals: [],
    });
    expect(await states(parent, 1)).toStrictEqual([retry ? "done" : "ended without a report"]);
    expect((await look(child)).users).toHaveLength(retry ? 2 : 1);
  });

  it.each(["plain answer", "retry call subagent_status {}\nplain answer"])(
    "falls back once after %s",
    async (prompt) => {
      const { parent, child } = await family("retry-" + prompt.length);
      await env.Session.getByName(child).deliver(prompt, "send:recover", "steer", [], {
        objective: "Check",
        originals: [],
      });
      const [report] = await told(parent, 1);
      expect(report?.state).toBe("ended without a report");
      expect(report?.body).toContain("Answer: plain answer");
      const view = await look(child);
      expect(view.users).toHaveLength(retry ? 2 : 1);

      if (retry && prompt.startsWith("retry")) {
        expect(view.lines.find((line) => line.tool)?.tool?.failed).toBe(true);
      }
    },
  );

  it("can retrieve an abridged report after eviction", async () => {
    const { parent, child } = await family("abridged");
    await runInDurableObject(env.Session.getByName(parent), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO meta (slot, parent, kind) VALUES (0, NULL, 'captain')",
      );
    });
    await evictDurableObject(env.Session.getByName(parent));
    const full = "Summary." + "x".repeat(750) + "MIDDLE" + "x".repeat(750) + "ENDDETAIL";
    await send(child, "1", `call report ${done(full)}`);
    const [report] = await told(parent, 1);
    expect(report?.body).toContain("report 1");
    expect(report?.body).not.toContain("MIDDLE");
    expect(report?.body).toContain("ENDDETAIL");
    await evictDurableObject(env.Session.getByName(child));
    const host = env.Session.getByName(parent);
    expect(await host.childRead(child, { report: 1 })).toMatchObject({
      ok: true,
      text: expect.stringContaining(full),
    });
    expect(await host.childRead(child, { report: 2 })).toMatchObject({ ok: false });
  });
});

describe("terminal tool admission", () => {
  const nested = `call codemode ${JSON.stringify({ code: `await tools.report(${done("First")}); await tools.report(${done("Second")}); return "continued";` })}`;

  it.each([nested, `with-status\ncall report ${done("Mixed")}`])(
    "rejects the premature report in %s",
    async (message) => {
      const { parent, child } = await family(
        message.startsWith("with-status") ? "premature-mixed" : "premature-nested",
      );

      await send(child, "start", message);
      await settled(child, 1);
      await quiet(child);
      expect(await states(parent, 1)).toStrictEqual(["ended without a report"]);
      expect((await look(child)).lines.find((line) => line.tool)?.tool?.failed).toBe(true);
    },
  );

  it("accepts a direct retry after refusing nested reports", async () => {
    const { parent, child } = await family("retry-report");
    await send(child, "start", `${nested}\ncall report ${done("Final")}`);
    await settled(child, 1);
    await quiet(child);
    expect((await told(parent, 1)).map((report) => report.body.split("\n")[0])).toStrictEqual([
      "Final",
    ]);
    expect(
      (await look(child)).lines.some((line) => line.text.includes("Answer: after the call")),
    ).toBe(false);
  });
});

const withCheckout = async (name: string) => {
  const parent = `${name}-parent`;
  const child = `${name}-child`;
  await seed(parent, null);
  await seed(child, parent, false);
  const head = await seedCheckout(child);
  await record(child, birth(child, head));

  return { parent, child };
};

describe("handoffs under the running harness", () => {
  it("forwards only the selected original owner excerpt through a second hop", async () => {
    const { child } = await family("grant");
    const parent = env.Session.getByName(child);

    const text = 'call subagent_spawn {"prompt":"Review","inherit":1}';

    const originals = ["Excluded", "Granted"].map((value, i) => ({
      source: `owner:${i}`,
      text: value,
      at: i,

      files: [],
    }));

    await parent.deliver(text, "send:review-task", "steer", [], {
      objective: "Parent instruction",
      originals,
    });
    const home = env.Home.getByName(OWNER);

    await vi.waitFor(async () => {
      const [row] = await home.crew(child);
      expect(row).toBeDefined();

      if (row) {
        const saved = await runInDurableObject(env.Session.getByName(row.id), (_, state) =>
          Array.from(state.storage.kv.list({ prefix: "assignment:" }), ([, value]) => value),
        );

        expect(saved).toMatchObject([{ originals: [originals[1]] }]);
      }
    }, WAIT);
  });

  it("keeps the Captain available with bounded structured reads and refuses script writes", async () => {
    const captain = "supervisor";

    const response = await start(captain, "Coordinate", "captain", null);
    expect(response.status).toBe(202);

    await settled(captain, 1);

    await listed("below", captain);
    await listed("elsewhere", null);

    const ask = async (i: number, code: string) => {
      await send(captain, String(i), `call codemode ${JSON.stringify({ code })}`);
      await settled(captain, i);

      return (await look(captain)).lines.findLast((line) => line.tool)?.tool;
    };

    expect(
      await ask(2, 'return await tools.subagent_snapshot({ids:["below","elsewhere"]});'),
    ).toMatchObject({ failed: false, output: expect.stringContaining("unavailable") });
    expect(await ask(3, "return typeof await tools.subagent_status({});")).toMatchObject({
      failed: false,
      output: expect.stringContaining("string"),
    });

    if (!supervise) {
      expect(await ask(4, "return typeof tools.subagent_spawn;")).toMatchObject({
        failed: false,
        output: expect.stringContaining("function"),
      });

      return;
    }

    expect(await ask(4, 'return await tools.subagent_spawn({prompt:"bypass"});')).toMatchObject({
      failed: true,
    });
    expect((await env.Home.getByName(OWNER).crew(captain)).map((row) => row.id)).toStrictEqual([
      "below",
    ]);
    await evictDurableObject(env.Session.getByName(captain));
    await send(captain, "5", 'call container {"command":"sleep 10"}');
    await settled(captain, 5);
    expect((await look(captain)).lines.findLast((line) => line.tool)?.tool?.failed).toBe(true);
  });

  it("tells a Captain with a project to work alone by default, unless it is supervised", async () => {
    const captain = "repo-prompt";
    await seed(captain, null, false);
    const head = await seedCheckout(captain);
    await record(captain, birth(captain, head));
    await runInDurableObject(env.Session.getByName(captain), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO meta (slot, parent, kind) VALUES (0, NULL, 'captain')",
      );
    });
    await evictDurableObject(env.Session.getByName(captain));
    await send(captain, "1", "Fix the heading");
    await settled(captain, 1);
    const prompt = await preambleOf(captain);
    const orders = "Give each workstream to a Thread and focused tasks to Subagents";
    const alone = "Do the work yourself by default, on your own branch";
    const asked = "If the owner asks for Threads or parallel work, delegate as asked.";

    expect(prompt).toContain("You are this project's Captain.");
    expect(prompt).toContain("pecify scope, exclusions, examples and proof. Add context");
    expect(prompt).toContain("subagent_diff to review saved changes before calling work ready");
    expect(prompt.includes(orders)).toBe(supervise);
    expect(prompt.includes("Delegate repository work")).toBe(supervise);
    expect(prompt.includes(alone)).toBe(!supervise);
    expect(prompt.includes(asked)).toBe(!supervise);
    expect(prompt.includes("Commit on this branch or a new one.")).toBe(!supervise);
  });

  it("has a Captain without a project work alone by default", async () => {
    expect((await start("local-prompt", "Plan", "captain", null)).status).toBe(202);
    await settled("local-prompt", 1);
    const prompt = await preambleOf("local-prompt");

    expect(prompt).toContain(
      "You are a Captain. Do the work yourself by default. Delegate with subagent_spawn only for",
    );
    expect(prompt).toContain("If the owner asks for Threads or parallel work, delegate as asked.");
    expect(prompt.includes("Delegate repository work")).toBe(supervise);
  });

  it("applies the configured Captain policy before and after restart", async () => {
    const captain = "repo-supervisor";
    await seed(captain, null, false);
    const head = await seedCheckout(captain);
    await record(captain, birth(captain, head));
    await runInDurableObject(env.Session.getByName(captain), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO meta (slot, parent, kind) VALUES (0, NULL, 'captain')",
      );
    });
    await evictDurableObject(env.Session.getByName(captain));
    await send(captain, "1", "Coordinate");
    await settled(captain, 1);
    const code = 'for(let i=0;i<9;i++) await tools.subagent_status({}); return "all nine";';
    await send(captain, "2", `call codemode ${JSON.stringify({ code })}`);
    await settled(captain, 2);
    expect((await look(captain)).lines.findLast((line) => line.tool)?.tool).toMatchObject({
      failed: supervise,
      output: expect.stringContaining(supervise ? "eight" : "all nine"),
    });
    await evictDurableObject(env.Session.getByName(captain));
    await send(captain, "3", 'call container {"command":"true"}');
    await settled(captain, 3);
    expect((await look(captain)).lines.findLast((line) => line.tool)?.tool?.failed).toBe(supervise);
  });

  it("includes failed direct checks and saved paths when a child ends without reporting", async () => {
    const { parent, child } = await withCheckout("failed-check");
    await inCheckout(child, async ({ write }) =>
      write("/workspace/Makefile", "check:\n\t@false\n"),
    );
    await evictDurableObject(env.Session.getByName(child));
    await env.Session.getByName(child).deliver(
      'call container {"command":"make check"}',
      "send:failed",
      "steer",
      [],
      {
        objective: "Run checks",
        check: "make check",
        originals: [],
      },
    );
    const [report] = await told(parent, 1);
    expect(report?.state).toBe("ended without a report");
    expect(report?.body).toContain("Host check: failed · make check");
    expect(report?.body).toContain("Makefile");
  });

  it("captures a real nested check, returns it automatically and invalidates it on a later edit", async () => {
    const { parent, child } = await withCheckout("observed");
    await inCheckout(child, async ({ write }) => {
      await write("/workspace/Makefile", "check:\n\t@true\n");
    });
    await evictDurableObject(env.Session.getByName(child));
    const text = `call codemode ${JSON.stringify({ code: 'return await tools.container({command:"make check"});' })}\ncall report ${done("Ready")}`;
    await env.Session.getByName(child).deliver(text, "send:check", "steer", [], {
      objective: "Check the files",
      check: "make check",
      success: "Exit zero",
      originals: [],
    });
    const [report] = await told(parent, 1);
    expect(report?.body).toContain("Host check: passed · make check");
    expect(report?.body).toContain("/c1");
    expect(report?.body).toContain("Success: Exit zero");
    await evictDurableObject(env.Session.getByName(child));
    await inCheckout(child, async ({ write }) => write("/workspace/file.bin", "\0new"));
    expect(await excerpt(child)).toMatch(/^Host check: stale/u);
  });
});

const CHECKED = 'call container {"command":"make check"}';

const EDITED = 'call container {"command":"echo later > later.txt"}';

const assign = async (child: string, key: string, calls: ReadonlyArray<string>) => {
  const sent = await env.Session.getByName(child).deliver(
    calls.join("\n"),
    `send:${key}`,
    "steer",
    [],
    { objective: "Make the check pass", check: "make check", originals: [] },
  );

  expect(sent.ok).toBe(true);
};

const making = async (name: string, recipe: string) => {
  const { parent, child } = await withCheckout(name);
  await inCheckout(child, async ({ write }) =>
    write("/workspace/Makefile", `check:\n\t@${recipe}\n`),
  );
  await evictDurableObject(env.Session.getByName(child));

  return { parent, child };
};

const refusals = async (child: string) =>
  (await look(child)).lines.flatMap(({ tool }) =>
    tool?.output?.includes("Not reported as done") === true ? [tool.output] : [],
  );

const claim = (summary: string) => `call report ${done(summary)}`;

const checked = (operation: string, state: "failed" | "passed") => ({
  operation,
  objective: "Check",
  paths: [],
  state,
  receipt: {
    version: 1 as const,
    operation,
    call: "exec",
    command: "make check" as const,
    backend: "cloud",
    input: "a",
    output: "a",
    exit: state === "failed" ? 2 : 0,
  },
});

describe("a done report without a passing check", () => {
  it("is refused once when the check failed, then accepted as it is", async () => {
    const { parent, child } = await making("refuse-failed", "false");
    await assign(child, "1", [CHECKED, claim("First."), claim("It cannot pass.")]);
    const [report] = await told(parent, 1);

    expect(report?.state).toBe("done");
    expect(report?.body).toContain("It cannot pass.");
    expect(report?.body).toContain("Host check: failed · make check");
    expect(await refusals(child)).toStrictEqual([
      expect.stringContaining("make check exited 2. Fix what is wrong and rerun make check"),
    ]);
  });

  it("is refused once when files changed after the check passed", async () => {
    const { parent, child } = await making("refuse-stale", "true");
    await assign(child, "1", [CHECKED, EDITED, claim("First."), claim("Second.")]);
    const [report] = await told(parent, 1);

    expect(report?.body).toContain("Second.");
    expect(report?.body).toContain("Host check: stale · make check");
    expect(await refusals(child)).toStrictEqual([
      expect.stringContaining("make check exited 0, but files changed after it ran"),
    ]);
  });

  it("reaches the parent as passing once the child fixes it and reruns the check", async () => {
    const { parent, child } = await making("refuse-fixed", "test -f later.txt");
    await assign(child, "1", [CHECKED, claim("First."), EDITED, CHECKED, claim("Fixed.")]);
    const [report] = await told(parent, 1);

    expect(report?.body).toContain("Fixed.");
    expect(report?.body).toContain("Host check: passed · make check");
    expect(await refusals(child)).toHaveLength(1);
  });

  it.each([
    ["unverified", [claim("No check.")], "done"],
    [
      "failing",
      [
        CHECKED,
        `call report ${JSON.stringify({ status: "failed", summary: "No.", reason: "Broken." })}`,
      ],
      "failed",
    ],
    [
      "asking",
      [
        CHECKED,
        `call report ${JSON.stringify({ status: "blocked", summary: "Stuck.", needs: "parent", question: "Which?" })}`,
      ],
      "blocked, needs you",
    ],
  ])("does not refuse the report of a child that is %s", async (name, calls, state) => {
    const { parent, child } = await making(`accept-${name}`, "false");
    await assign(child, "1", calls);

    expect(await states(parent, 1)).toStrictEqual([state]);
    expect(await refusals(child)).toStrictEqual([]);
  });

  it("is not refused again when the child restarts before its second report", async () => {
    const { parent, child } = await making("refuse-restart", "false");

    const steer = async (key: string, text: string) => {
      const steered = await env.Session.getByName(child).deliver(text, `steer:${key}`, "steer");

      expect(steered.ok).toBe(true);
    };

    await assign(child, "1", ["hold restart-check", CHECKED]);
    await working(child, 1);
    await steer("first", `hold restart-first\n${claim("First.")}`);
    await release("restart-check");
    await working(child, 2);
    await steer("second", `hold restart-second\n${claim("Second.")}`);
    await release("restart-first");
    await working(child, 3);
    expect(await refusals(child)).toHaveLength(1);
    await expect(
      runInDurableObject(env.Session.getByName(child), (_, state) => state.abort("restart")),
    ).rejects.toThrow("restart");
    await working(child, 3);
    await release("restart-second");
    const [report] = await told(parent, 1);

    expect(report?.body).toContain("Second.");
    expect(report?.body).toContain("Host check: failed");
    expect(await refusals(child)).toHaveLength(1);
  });

  it("gives a replayed call the answer it had", async () => {
    const { child } = await family("refuse-replay");

    const ask = async (id: string, operation: string, state: "failed" | "passed") => {
      const detail = await runInDurableObject(env.Session.getByName(child), (_, { storage }) =>
        openReports(storage.sql).refuse(id, checked(operation, state)),
      );

      await evictDurableObject(env.Session.getByName(child));

      return detail;
    };

    const first = await ask("one", "send:1", "failed");

    expect(first).toContain("make check exited 2");
    expect(await ask("one", "send:1", "passed")).toBe(first);
    expect(await ask("two", "send:1", "failed")).toBeUndefined();
    expect(await ask("two", "send:1", "failed")).toBeUndefined();

    await runInDurableObject(env.Session.getByName(child), (_, { storage }) =>
      openReports(storage.sql).state(
        "three",
        { status: "done", summary: "In.", proof: [{ what: "make check", result: "passed" }] },
        ["send:2"],
        0,
      ),
    );
    expect(await ask("three", "send:2", "failed")).toBeUndefined();
  });

  it("still reaches the parent when the child stops after the refusal", async () => {
    const { parent, child } = await making("refuse-stop", "false");
    await assign(child, "1", [CHECKED, claim("First.")]);
    const [report] = await told(parent, 1);

    expect(report?.state).toBe("ended without a report");
    expect(report?.body).toContain("Answer: after the call");
    expect(report?.body).toContain("Host check: failed · make check");
    expect(await refusals(child)).toHaveLength(1);
    await quiet(child);
  });

  it("can be refused again for the next assignment", async () => {
    const { parent, child } = await making("refuse-next", "false");
    await assign(child, "1", [CHECKED, claim("First."), claim("Second.")]);
    await told(parent, 1);
    await assign(child, "2", [CHECKED, claim("Third."), claim("Fourth.")]);
    const reports = await told(parent, 2);

    expect(reports.map(({ body }) => body.split("\n")[0])).toStrictEqual(["Second.", "Fourth."]);
    expect(await refusals(child)).toHaveLength(2);
  });
});
