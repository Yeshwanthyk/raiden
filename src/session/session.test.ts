import { OptMemView } from "../protocol/optmem.ts";
import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import type { SessionKind } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { LiveFrame, PrAnswer, PrList } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";
import { ROOT } from "./root.ts";

const ORIGIN = "https://raiden.test";

const prRoute = (id: string) => `${ORIGIN}/api/sessions/${id}/pr`;

const changeLink = async (id: string, action: "link" | "unlink") => {
  const response = await SELF.fetch(prRoute(id), {
    method: "POST",
    headers: { "Idempotency-Key": `${action}-one` },
    body: JSON.stringify({ action, number: 1 }),
  });

  expect(response.status).toBe(200);
  await response.text();
};

const WAIT = { timeout: 4500 };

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

const uiOf = Schema.decodeUnknownOption(Schema.Struct({ ui: Schema.fromJsonString(Ui) }));

const hub = async (session: string, staged?: Schema.Json) =>
  runInDurableObject(env.Session.getByName("hub"), async () => {
    const answer = await fetch(
      `https://github.raiden.test/${repoOf(session)}`,
      staged === undefined ? {} : { method: "POST", body: JSON.stringify(staged) },
    );

    return hubOf(await answer.text());
  });

const listed = async (
  session: string,
  parent: string | null,
  kind: SessionKind,
  repo = repoOf(session),
) => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, ?, ?)",
      session,
      repo,
      `Title ${session}`,
      JSON.stringify(Ui.cases.new.make({})),
      parent,
      kind,
    );
  });
};

type Seeded = {
  readonly repo?: string;
  readonly pr?: boolean;
  readonly parent?: string;
  readonly kind?: SessionKind;
  readonly head?: string;
};

const seed = async (
  session: string,
  {
    pr = false,
    parent,
    kind = "session",
    repo = repoOf(session),
    head = "0".repeat(40),
  }: Seeded = {},
) => {
  const stub = env.Session.getByName(session);

  const opened = pr
    ? [
        Event.cases.pr_linked.make({
          key: "seeded-pr",
          pr: { number: 1, url: `https://github.com/${repo}/pull/1`, head },
        }),
      ]
    : [];

  const events = [
    Event.cases.created.make({ repo, branch: branchOf(session), key: "seed" }),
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
  await listed(session, parent ?? null, kind, repo);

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

const OPEN = Ui.cases.pr_open.make({ number: 1 });

const asked = async (session: string, text: string) => {
  await say(session, "owner-1", text);

  return settled(session, 1);
};

const connected = async () => {
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', 'scripted', 'active', 0)",
    );
  });
};

beforeEach(connected);

const MODEL = { provider: "anthropic", model: "claude-haiku-4-5" } as const;

const call = (tool: "read" | "container", input: Schema.Json) =>
  `call ${tool} ${JSON.stringify(input)}`;

const start = async (session: string, repo: string, prompt: string) => {
  await listed(session, null, "session");
  await env.Session.getByName(session).begin(repo, prompt, "start-1", undefined, MODEL);
};

const alarmOf = async (session: string) =>
  runInDurableObject(env.Session.getByName(session), async (_, state) => state.storage.getAlarm());

const kinds = async (session: string) =>
  runInDurableObject(env.Session.getByName(session), (_, state) =>
    state.storage.sql
      .exec("SELECT kind FROM events ORDER BY seq")
      .toArray()
      .map((stored) => stored.kind),
  );

describe("a new session", () => {
  beforeAll(async () => {
    await connected();
    await start(
      "fresh",
      repoOf("fresh"),
      call("container", { command: "cat README.md; echo edited >> README.md" }),
    );
    await settled("fresh", 1);
  });

  it("shows git's own reason when the repository will not clone", async () => {
    await start("missing", "elsewhere/missing", "Hello");
    await rowIs(
      "missing",
      Ui.cases.error.make({
        cause: "clone",
        detail:
          "Repository not found.\nrepository 'https://github.com/elsewhere/missing.git/' not found",
      }),
    );
  });

  it("clones and edits", async () => {
    const [edit] = await settled("fresh", 1);

    expect(edit).toMatchObject({ failed: false });
    expect(edit?.output).toContain("# seeded");
  });

  it("clones again when the object dies while it clones", async () => {
    await start("dies-cloning", repoOf("dies"), call("read", { path: "README.md" }));
    await expect(
      runInDurableObject(env.Session.getByName("dies-cloning"), async (_, state) => {
        await state.storage.sync();
        state.abort("died");
      }),
    ).rejects.toThrow("died");
    expect(await kinds("dies-cloning")).not.toContain("cloned");

    const [read] = await settled("dies-cloning", 1);

    expect(read?.output).toContain("# seeded");
    expect(await kinds("dies-cloning")).toContain("woke");
  });
});

describe("a command that ends", () => {
  it("leaves no alarm to wake its Session later", async () => {
    await seed("quiet", { head: await seedCheckout("quiet") });

    const [ran] = await asked("quiet", call("container", { command: "echo done" }));

    expect(ran).toMatchObject({ failed: false });
    await vi.waitFor(async () => {
      expect(await alarmOf("quiet")).toBeNull();
    }, WAIT);
  });
});

describe("a command whose sandbox dies", () => {
  it("fails and says so, and the next command has the last save", async () => {
    await seed("killed", { head: await seedCheckout("killed") });
    await inCheckout("killed", async ({ write }) => write(`${ROOT}/kept.txt`, "kept\n"));
    await say("killed", "owner-1", call("container", { command: "echo > lost.txt; sleep 60" }));
    await vi.waitFor(async () => {
      expect(await inCheckout("killed", async ({ run }) => run(`ls ${ROOT}`))).toContain(
        "lost.txt",
      );
    }, WAIT);
    await inCheckout("killed", async ({ checkout }) => checkout.destroy());

    const [killed] = await settled("killed", 1);

    expect(killed).toMatchObject({ failed: true });
    expect(killed?.output).toContain("the sandbox restarted from the last save");
    await say("killed", "owner-2", call("container", { command: "ls" }));

    const [, after] = await settled("killed", 2);

    expect(after).toMatchObject({ failed: false });
    expect(after?.output).toContain("[changes made since that save are gone too]");
    expect(after?.output).toContain("kept.txt");
    expect(after?.output).not.toContain("lost.txt");
  });
});

describe("a paired session going to sleep", () => {
  it.each(["shrink", "expire", "unsettle"])(
    "keeps an oversized checkout until %s",
    async (finish) => {
      const id = `paired-rest-${finish}`;

      await seed(id, { head: await seedCheckout(id) });
      const session = env.Session.getByName(id);

      await inCheckout(id, async ({ checkout, run, write }, state) => {
        state.storage.sql.exec("UPDATE meta SET runner = 'offline-paired' WHERE slot = 0");
        await write(`${ROOT}/prior.txt`, "prior");
        await run(`cd ${ROOT} && echo ready > saved-later && truncate -s 300M oversized`);
        checkout.touch();
      });
      await evictDurableObject(session);
      await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
        state.storage.sql.exec("UPDATE sessions SET settled = 1 WHERE id = ?", id);
      });

      const retry = async (age: number) =>
        runInDurableObject(session, async (object) =>
          object.onJob({
            attempt: 1,
            job: {
              id: "rest",
              capability: "host",
              fn: "rest",
              time: Date.now(),
              payload: undefined,
              retry: undefined,
              singleflight: true,
              exclusive: false,
              recoveryLoop: false,
              createdAt: Math.floor((Date.now() - age) / 1000),
            },
          }),
        );

      expect(await retry(0)).toHaveProperty("rescheduleAt");
      expect(
        await inCheckout(id, async ({ checkout, read }) => ({
          running: checkout.sandbox.running(),
          note: Option.getOrNull(checkout.unsaved()),
          live: await read("saved-later"),
        })),
      ).toEqual({ running: true, note: expect.stringContaining("300 MB"), live: "ready\n" });

      if (finish === "shrink") {
        await inCheckout(id, async ({ run }) => run(`rm ${ROOT}/oversized`));
      } else if (finish === "unsettle") {
        await env.Home.getByName(OWNER).wake(id);
      }

      expect(await retry(finish === "shrink" ? 0 : 120_000)).toBeUndefined();
      expect(
        await inCheckout(id, async ({ checkout, read }) => {
          const running = checkout.sandbox.running();

          return {
            running,
            prior: await read("prior.txt"),
            later: await read("saved-later").catch(() => "gone"),
          };
        }),
      ).toEqual({
        running: finish === "unsettle",
        prior: "prior",
        later: finish === "expire" ? "gone" : "ready\n",
      });
    },
  );
});

describe("a pull request the agent opened", () => {
  it("retains linked pull requests across eviction without moving duplicate links", async () => {
    const session = "pr-history";
    const route = `${ORIGIN}/api/sessions/${session}/pr`;
    const listOf = Schema.decodeUnknownSync(Schema.fromJsonString(PrList));
    const answerOf = Schema.decodeUnknownSync(Schema.fromJsonString(PrAnswer));
    const read = async () => listOf(await (await SELF.fetch(`${route}?all=1`)).text());

    const post = (key: string, action: Schema.Json) =>
      SELF.fetch(route, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(action),
      });

    const link = async (key: string, number: number) => {
      const response = await post(key, { action: "link", number });

      await response.text();

      return response.status;
    };

    await seed(session, { pr: true, kind: "captain" });
    expect(await read()).toMatchObject({
      latest: 1,
      entries: [{ number: 1, pr: { state: "open" } }],
    });
    await hub(session, { node: { merged: true, state: "MERGED" } });
    await hub(session, { open: { branch: branchOf(session), head: "2".repeat(40) } });
    expect(await link("second", 2)).toBe(200);
    expect(await link("duplicate", 1)).toBe(200);
    expect(await link("seeded-pr", 1)).toBe(200);
    await hub(session, {
      open: { branch: "raiden/other", head: "3".repeat(40) },
      node: { headRepository: { nameWithOwner: "other/fork" } },
    });
    expect(await link("foreign", 3)).toBe(403);
    expect(await row(session)).toStrictEqual({ ui: Ui.cases.pr_open.make({ number: 2 }) });

    await evictDurableObject(env.Session.getByName(session));
    expect(await read()).toMatchObject({
      latest: 2,
      entries: [
        { number: 2, pr: { state: "open", checksRollup: "success" } },
        { number: 1, pr: { state: "merged" } },
      ],
    });
    expect(answerOf(await (await SELF.fetch(route)).text()).pr?.number).toBe(2);
  });

  it("leaves the same pull request linked to another session in the repository", async () => {
    const captain = "pr-isolation";
    const thread = "pr-isolation-thread";
    const listOf = Schema.decodeUnknownSync(Schema.fromJsonString(PrList));

    const read = async (id: string) =>
      listOf(await (await SELF.fetch(`${prRoute(id)}?all=1`)).text());

    await seed(captain, { pr: true, kind: "captain" });
    await seed(thread, { repo: repoOf(captain), parent: captain, kind: "session" });
    await changeLink(thread, "link");
    const shared = await read(thread);
    expect(shared.latest).toBe(1);
    expect(await read(captain)).toStrictEqual(shared);
    const before = await hub(captain);
    await changeLink(thread, "unlink");
    expect(await hub(captain)).toStrictEqual(before);
    await evictDurableObject(env.Session.getByName(thread));
    expect(await read(thread)).toStrictEqual({ latest: null, entries: [] });
    expect(await read(captain)).toStrictEqual(shared);
  });

  it("keeps the other statuses readable when one link fails its GitHub guard, without retargeting attachments", async () => {
    const session = "pr-unavailable";
    const route = `${ORIGIN}/api/sessions/${session}/pr`;

    const post = (key: string, action: Schema.Json) =>
      SELF.fetch(route, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(action),
      });

    await seed(session, { pr: true });
    await hub(session, { open: { branch: branchOf(session), head: "2".repeat(40) } });
    expect((await post("second", { action: "link", number: 2 })).status).toBe(200);
    await hub(session, { node: { headRepository: { nameWithOwner: "other/fork" } } });

    const response = await SELF.fetch(`${route}?all=1`);
    expect(response.status).toBe(200);
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(PrList))(await response.text()),
    ).toMatchObject({
      latest: 2,
      entries: [{ number: 2, detail: expect.any(String) }, { number: 1 }],
    });
    expect((await post("attach", { action: "attach", files: ["0".repeat(32)] })).status).toBe(403);
    expect((await SELF.fetch(route)).status).toBe(403);

    const unlinked = await post("remove-unavailable", { action: "unlink", number: 2 });

    expect(unlinked.status).toBe(200);
    expect(await unlinked.json()).toMatchObject({ pr: null });
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(PrList))(
        await (await SELF.fetch(`${route}?all=1`)).text(),
      ),
    ).toMatchObject({ latest: 1, entries: [{ number: 1 }] });
    const attachment = await post("remaining", { action: "attach", files: ["0".repeat(32)] });
    expect(attachment.status).toBe(404);
    expect(await attachment.text()).toContain("is not a file in this session");
  });

  it("unlinks a PR by number through the agent tool", async () => {
    const session = "tool-unlink";
    await seed(session, { pr: true });
    await say(session, "owner-1", 'call unlink_pr {"number":1}');
    const [removed] = await settled(session, 1);
    expect(removed).toMatchObject({
      failed: false,
      output: expect.stringContaining("Unlinked #1"),
    });
    const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/pr`);
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(PrAnswer))(await response.text()).pr,
    ).toBeNull();
  });

  it("is linked by number, and the row shows it", async () => {
    await seed("linked");
    await hub("linked", { open: { branch: branchOf("linked"), head: "0".repeat(40) } });
    await say("linked", "owner-1", 'call link_pr {"number":1}');

    const [linked] = await settled("linked", 1);

    expect(linked).toMatchObject({ failed: false });
    expect(linked?.output).toContain("Linked #1");
    await rowIs("linked", OPEN);
  });

  it("is not linked when the number names no pull request", async () => {
    await seed("unlinked");
    await say("unlinked", "owner-1", 'call link_pr {"number":9}');

    const [refused] = await settled("unlinked", 1);

    expect(refused).toMatchObject({ failed: true });
    expect(refused?.output).toContain("Not linked");
  });
});

const home = () => env.Home.getByName(OWNER);

describe("OptMem", () => {
  beforeEach(async () => {
    await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
      state.storage.sql.exec("DELETE FROM optmem");
    });
  });
  const route = `${ORIGIN}/api/optmem`;

  const change = async (
    scope: string,
    revision: number,
    action: string,
    id?: string,
    text?: string,
  ) => {
    const response = await SELF.fetch(route, {
      method: "POST",
      body: JSON.stringify({ scope, revision, action, id, text }),
    });

    await response.text();

    return response;
  };

  const view = async () =>
    Schema.decodeUnknownSync(Schema.fromJsonString(OptMemView))(
      await (await SELF.fetch(route)).text(),
    );

  const wake = { scope: "personal", action: "wake" } as const;
  it("denies unregistered, delegated and nested callers, and defaults off", async () => {
    await listed("root", null, "captain");
    await listed("direct", "root", "session");
    await listed("orphan", "gone", "session");
    await listed("nested", "direct", "subagent");
    expect(await home().optmem("root", wake)).toContain("disabled");

    expect((await change("personal", 0, "enable")).status).toBe(200);

    for (const id of ["unknown", "direct", "orphan", "nested"]) {
      expect(await home().optmemScopes(id)).toEqual([]);
      expect(
        await home().optmem(id, {
          scope: "personal",
          action: "note",
          entryId: 1,
          text: "no",
          revision: 1,
        }),
      ).toContain("unavailable");
    }

    expect((await change("personal", 0, "disable")).status).toBe(409);
    expect(await home().optmem("root", { ...wake, part: 2 })).toContain("changed");
    expect(await home().optmem("root", { ...wake, part: 2, revision: 0 })).toContain("changed");
    expect((await change("personal", 1, "disable")).status).toBe(200);
  });

  if ("RAIDEN_OPTMEM_TEST" in env && env.RAIDEN_OPTMEM_TEST === "1") {
    it("shares pinned CLI notes across independent sessions", async () => {
      await seed("author");
      await seed("reader", { kind: "captain" });
      expect((await change("personal", 0, "enable")).status).toBe(200);

      const note = {
        scope: "personal",
        action: "note",
        text: "Synthetic tea",
        revision: 1,
      } as const;

      const [saved] = await asked(
        "author",
        `Remember Synthetic tea\ncall optmem ${JSON.stringify(note)}`,
      );

      expect(saved?.output).toContain("Saved as #0");
      const [read] = await asked("reader", `call optmem ${JSON.stringify(wake)}`);
      expect(read?.output).toContain("Synthetic tea");
      expect(await home().optmem("author", { ...note, entryId: 1 })).toContain("changed");
      const [first] = (await view()).scopes.flatMap((each) => each.notes);

      if (!first) {
        throw new Error("Missing source");
      }

      const dispatch = await env.Session.getByName("reader").enclose(
        "child",
        "work",
        0,
        [],
        undefined,
        { memories: [first.id] },
      );

      expect(dispatch.ok && dispatch.text).toContain("Synthetic tea");
    });
    it("keeps projects separate and resolves repository case", async () => {
      await listed("alpha", null, "session", "Acme/One");
      await listed("same", null, "captain", "acme/one");
      await listed("beta", null, "session", "acme/two");
      await runInDurableObject(home(), (_, state) => {
        state.storage.sql.exec("INSERT INTO projects VALUES ('Acme/One'),('acme/two')");
      });

      for (const repo of ["Acme/One", "acme/two"]) {
        expect((await change(repo, 0, "enable")).status).toBe(200);
      }

      const project = { scope: "project", action: "wake" } as const;
      expect(
        await home().optmem("alpha", {
          ...project,
          action: "note",
          entryId: 1,
          text: "private to one",
          revision: 1,
        }),
      ).toContain("Saved as #0");
      expect(await home().optmem("same", project)).toContain("private to one");
      expect(await home().optmem("beta", project)).not.toContain("private to one");
    });
    it("fences retries, restarts and rebuilds after owner edits", async () => {
      const trace: Array<string> = [];

      const record = async (action?: string) => {
        const snapshot = await runInDurableObject(
          home(),
          (_, state) =>
            state.storage.sql
              .exec<{ revision: number; enabled: number; notes: number; tree: number }>(
                "SELECT json_extract(data,'$.revision') revision,json_extract(data,'$.enabled') enabled,json_array_length(data,'$.notes') notes,json_extract(data,'$.tree') != '{}' tree FROM optmem WHERE scope='personal'",
              )
              .toArray()[0],
        );

        trace.push(
          JSON.stringify({
            action,
            state: {
              revision: snapshot?.revision ?? 0,
              enabled: snapshot?.enabled === 1,
              notes: snapshot?.notes ?? 0,
              tree: snapshot?.tree === 1,
            },
          }),
        );
      };

      await record();
      await listed("writer", null, "session");
      await listed("captain", null, "captain");
      expect((await change("personal", 0, "enable")).status).toBe(200);

      await record("Toggle");

      const note = {
        scope: "personal",
        action: "note",
        entryId: 1,
        text: "Synthetic tea",
        revision: 1,
      } as const;

      expect(await home().optmem("writer", note)).toContain("Saved as #0");
      await record("Note");
      const other = { ...note, entryId: 2, text: "coffee", revision: 2 };

      const race = await Promise.all([
        home().optmem("writer", other),
        home().optmem("captain", other),
      ]);

      expect(race.filter((value) => value.includes("Saved as #1"))).toHaveLength(1);

      await record("Note");
      expect(await home().optmem("writer", other)).toContain("changed");
      await record("Retry");
      expect(await home().optmem("captain", { ...wake, action: "nap" })).toContain(
        "Compress memories",
      );
      const before = (await view()).scopes.flatMap((each) => each.notes);
      await record("Prepare");

      const nap = {
        ...wake,
        action: "nap",
        block: "0-1",
        text: "Synthetic beverages",
        revision: 3,
      } as const;

      expect(await home().optmem("captain", nap)).toContain("0-1 saved");
      expect((await view()).scopes.flatMap((each) => each.notes)).toEqual(before);
      await record("Nap");
      await evictDurableObject(home());
      await record("Restart");
      expect(await home().optmem("captain", { ...wake, action: "nap" })).toContain("Nothing left");
      expect(await home().optmem("captain", { ...wake, action: "zoom", block: "0-1" })).toContain(
        "coffee",
      );

      const first = (await view()).scopes.find((s) => s.scope === "personal")?.notes[0];

      if (!first) {
        throw new Error("Missing note");
      }

      expect(await home().optmemSelection("captain", [first.id])).toEqual([first]);
      expect(await home().optmemSelection("writer", [first.id])).toBeNull();
      expect((await change("personal", 4, "correct", first.id, "Synthetic water")).status).toBe(
        200,
      );
      await record("Correct");
      expect((await change("personal", 4, "correct", first.id, "stale")).status).toBe(409);
      await evictDurableObject(home());
      expect(
        await home().optmem("captain", { ...wake, action: "recall", text: "water" }),
      ).toContain("Synthetic water");
      expect(await home().optmem("captain", { ...wake, action: "recall", text: "tea" })).toContain(
        "No match",
      );
      expect(await home().optmemSelection("captain", [first.id])).toBeNull();
      expect(await home().optmem("captain", nap)).toContain("changed");
      await record("Nap");
      const rebuilt = await home().optmem("captain", wake);
      expect(rebuilt).toContain("Synthetic water");
      expect(rebuilt).not.toContain("tea");
      expect(rebuilt).toContain("Compress memories");
      const corrected = (await view()).scopes.find((s) => s.scope === "personal")?.notes[0];

      if (!corrected) {
        throw new Error("Missing correction");
      }

      expect(await home().optmemSelection("captain", [corrected.id])).toMatchObject([
        {
          text: "Synthetic water",
          corrected: true,
          entryId: first.entryId,
          session: first.session,
        },
      ]);
      expect((await change("personal", 5, "forget", corrected.id)).status).toBe(200);
      await record("Forget");
      await evictDurableObject(home());
      await record("Restart");
      expect(await home().optmem("captain", nap)).toContain("changed");
      await record("Nap");

      for (const text of ["water", "tea", ".*"]) {
        expect(await home().optmem("captain", { ...wake, action: "recall", text })).toContain(
          "No match",
        );
      }

      for (const args of [wake, { ...wake, action: "zoom", block: "0-1" } as const]) {
        const output = await home().optmem("writer", args);
        expect(output).toContain("coffee");
        expect(output).toContain(before[1]?.id);
        expect(output).toContain('"index":0');
        expect(output).not.toMatch(/Synthetic|tea|water|beverages/u);
      }

      await runInDurableObject(home(), async () => {
        const response = await fetch("http://memo/trace", {
          method: "POST",
          body: trace.join("\n") + "\n",
        });

        expect(response.ok).toBe(true);
      });
    });
  }
});

describe("published excerpt and choice prompts", () => {
  it("sends the final assistant excerpt to Home on settle and publishes choice prompts through answer", async () => {
    const id = "excerpt-and-choice";

    await seed(id, { kind: "captain" });
    await say(id, "turn-1", "Final settle text");
    await settled(id, 1);

    await vi.waitFor(async () => {
      const homeRow = await runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
        state.storage.sql.exec("SELECT ui, summary FROM sessions WHERE id = ?", id).one(),
      );

      expect(Option.getOrThrow(uiOf(homeRow))).toStrictEqual({ ui: Ui.cases.settled.make({}) });
      expect(homeRow.summary).toBe("Answer: Final settle text");
    }, WAIT);

    await say(
      id,
      "turn-2",
      'call ask_owner {"question":"Ship it?","options":[{"label":"Yes"},{"label":"No"}]}',
    );

    const waiting = await vi.waitFor(async () => {
      const current = await row(id);

      expect(Ui.guards.waiting(current.ui)).toBe(true);

      return current.ui;
    }, WAIT);

    if (!Ui.guards.waiting(waiting)) {
      throw new Error("Expected waiting UI.");
    }

    expect(waiting.question).toBe("Ship it?");
    expect(waiting.options?.map((option) => option.label)).toStrictEqual(["Yes", "No"]);
  });
});
