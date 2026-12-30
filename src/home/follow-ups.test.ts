import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Automation, AutomationArgs, AutomationView, Run } from "../protocol/automation.ts";
import type { HistoryPage } from "../protocol/conversation.ts";
import type { FeedCard, FeedView } from "../protocol/feed.ts";
import { feedOf, pending } from "../protocol/desk.ts";
import type { AnswerBody, DeskView } from "../protocol/desk.ts";
import type { CreateSession, Listing, Row } from "../protocol/home.ts";
import { Login } from "../providers/contract.ts";
import type { ModelsStatus } from "../providers/contract.ts";
import { DAY_TOKENS, openAutomations } from "./automations.ts";
import type { AutomationHost } from "./automations.ts";
import type { Finding } from "./check.ts";
import { openFeed } from "./feed.ts";
import { openLog } from "../session/log.ts";
import { Ui } from "../session/state.ts";
import { AUTOMATION_FOLLOW } from "../session/words.ts";
import { OWNER } from "./object.ts";

const ORIGIN = "https://raiden.test";
const MINUTE = 60_000;
const MODEL = { provider: "bedrock", model: "global.anthropic.claude-sonnet-5" } as const;
const home = () => env.Home.getByName(OWNER);
const alarm = () => runInDurableObject(home(), async (_, state) => state.storage.getAlarm());
const tick = () => runInDurableObject(home(), (instance) => instance.alarm());

const restartHome = async () => {
  await expect(
    runInDurableObject(home(), async (_, state) => {
      await state.storage.sync();
      state.abort("Home restarted");
    }),
  ).rejects.toThrow("Home restarted");
};

const fetchApi = (path: string, init?: RequestInit) => SELF.fetch(ORIGIN + "/api" + path, init);

type PostBody =
  | AutomationArgs
  | typeof CreateSession.Type
  | AnswerBody
  | { id: string; until: number };

const post = (path: string, body: PostBody, key: string = crypto.randomUUID()) =>
  fetchApi(path, {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body: JSON.stringify(body),
  });

const json = async <T>(response: Response, status = 200) => {
  expect(response.status, response.status === status ? undefined : await response.text()).toBe(
    status,
  );

  return response.json<T>();
};

const command = async (args: AutomationArgs, key?: string) =>
  json<AutomationView>(await post("/automations", args, key));

const inspect = (id: string) => command({ action: "inspect", id });
const desk = async () => json<DeskView>(await fetchApi("/desk"));
const feed = async () => json<FeedView>(await fetchApi("/desk/feed"));
const feedCards = async () => (await feed()).cards;

const listing = async () => json<Listing>(await fetchApi("/sessions"));

const history = async (id: string) =>
  json<typeof HistoryPage.Type>(await fetchApi(`/sessions/${id}/history?order=ascending&limit=50`));

const atTime = async <T>(at: number, run: () => Promise<T>) => {
  vi.setSystemTime(at);

  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};

const ruleOf = (view: AutomationView) => {
  const rule = view.entries[0]?.rule;
  expect.assert(rule);

  return rule;
};

const notice = (target: string, when: NonNullable<AutomationArgs["when"]>) =>
  ({
    action: "create",
    target,
    name: "Rollout follow-up",
    prompt: "Check the rollout status.",
    when,
    then: "notify",
  }) satisfies AutomationArgs;

const reaches = (id: string, status: Run["status"]) =>
  vi.waitFor(
    async () => {
      const view = await inspect(id);

      expect(view.runs[0]?.status, JSON.stringify(view.runs[0])).toBe(status);

      return view;
    },
    { timeout: 3500 },
  );

const attention = async () => {
  const view = await desk();
  const { sessions } = await listing();
  const snoozed = new Set(view.snoozed?.map(({ id }) => id));

  return feedOf(new Map(sessions.map((row) => [row.id, row])), view)
    .filter((item) => pending(item) && !snoozed.has(item.id))
    .map(({ id }) => id);
};

const seedCrew = () =>
  runInDurableObject(home(), (_, state) => {
    for (const [id, kind, parent, ui] of [
      ["release", "captain", null, Ui.cases.ready.make({})],
      ["build", "session", "release", Ui.cases.running_turn.make({})],
      ["test", "subagent", "release", Ui.cases.running_turn.make({})],
    ] as const) {
      state.storage.sql.exec(
        "INSERT INTO sessions(id,repo,prompt,rev,ui,updated,kind,parent) VALUES(?,'','Check release',1,?,0,?,?)",
        id,
        JSON.stringify(ui),
        kind,
        parent,
      );
    }
  });

const seedModel = async () => {
  const response = await fetchApi("/models/keys/bedrock", {
    method: "PUT",
    body: JSON.stringify({ key: "bedrock-fixture-only", region: "us-west-2" }),
  });

  expect(response.status, await response.text()).toBe(200);
};

const chat = async (id: string, text: string) => {
  await json(await post("/sessions", { id, kind: "captain", text, model: MODEL }, id), 202);
};

const QUESTION = "Which branch?";
const ASK = `call ask_owner {"question":"${QUESTION}","why":"Two are active.","options":[{"label":"Main"},{"label":"Dev"}]}`;

const currentAsk = (session: string) =>
  vi.waitUntil(
    async () =>
      (await desk()).events.find((event) => event.session === session && event.kind === "asked"),
    { timeout: 3500, message: `Waiting for ${session} to ask the owner` },
  );

const snooze = async (id: string, until: number) => {
  await json(await post("/desk/snooze", { id, until }));
};

const ownerKeys = (session: string) =>
  runInDurableObject(env.Session.getByName(session), (_, state) =>
    openLog(state.storage.sql).ownerKeys(),
  );

const calls = () =>
  runInDurableObject(
    home(),
    (_, state) => state.storage.sql.exec("SELECT count(*) AS n FROM automation_calls").one().n,
  );

describe("follow-ups through Worker, Home and Session", () => {
  beforeEach(async () => {
    await runInDurableObject(home(), async (_, { storage }) => {
      await storage.deleteAlarm();
      storage.sql.exec(`
        DELETE FROM sessions;
        DELETE FROM creates;
        DELETE FROM desk_events;
        DELETE FROM desk_briefs;
        DELETE FROM desk_attention;
        DELETE FROM feed_cards;
        DELETE FROM feed_intents;
        DELETE FROM automation_calls;
        DELETE FROM automation_requests;
        DELETE FROM automation_runs;
        DELETE FROM automations;
      `);
    });
  });

  it("resolves a relative deadline once and posts exactly one model-free timer receipt", async () => {
    await seedCrew();
    const now = Date.now();
    const request = notice("release", { afterMinutes: 5 });
    const key = "same-timer";

    const saved = await atTime(now, async () => {
      const rule = ruleOf(await command(request, key));
      const due = now + 5 * MINUTE;
      expect(rule).toMatchObject({ next: due, when: { at: new Date(due).toISOString() } });
      expect(await alarm()).toBe(due);
      await tick();
      expect((await inspect(rule.id)).runs).toEqual([]);

      return rule;
    });

    await evictDurableObject(home());
    await atTime(now + 7 * MINUTE, async () => {
      const rule = ruleOf(await command(request, key));
      expect(rule).toEqual(saved);
      expect(await runDurableObjectAlarm(home())).toBe(true);
      const first = await reaches(rule.id, "posted");
      expect(first.runs).toHaveLength(1);
      const run = first.runs[0];
      expect.assert(run);
      expect(run).toMatchObject({ trigger: "scheduled", actual: null, spend: null, brief: null });
      expect(ruleOf(first)).toMatchObject({ ended: true, next: null });
      expect((await desk()).briefs).toEqual([]);
      expect((await desk()).resurfaced).toEqual([]);
      expect((await feedCards()).filter((card) => card.rule === rule.id)).toMatchObject([
        {
          id: run.id,
          kind: "reminder",
          app: "raiden",
          title: request.name,
          blocks: [{ kind: "summary", text: request.prompt }],
          draft: "",
          args: "",
          session: "release",
          cta: "Mark done",
        },
      ]);
      await tick();
      expect((await inspect(rule.id)).runs).toEqual(first.runs);
      expect(await attention()).toEqual([]);
      expect(await alarm()).toBeNull();
      expect(await calls()).toBe(0);
    });
  });

  it("resurfaces only the original current ask, without creating a brief or a chat turn", async () => {
    await seedModel();
    const target = "current-ask";
    await chat(target, ASK);
    const { call } = await currentAsk(target);
    const id = `${target}:${call}`;
    const before = await history(target);
    const due = Date.now() + MINUTE;
    const invalid = await post("/automations", notice(target, { afterMinutes: 1, call: "stale" }));
    expect(invalid.status, await invalid.text()).toBe(409);
    const rule = ruleOf(await command(notice(target, { at: new Date(due).toISOString(), call })));
    await snooze(id, due + MINUTE);
    expect(await attention()).toEqual([]);

    await atTime(due, async () => {
      expect(await runDurableObjectAlarm(home())).toBe(true);
      const view = await reaches(rule.id, "posted");
      expect(view.runs).toMatchObject([{ brief: id }]);
      expect(await attention()).toEqual([id]);
      expect(await desk()).toMatchObject({ briefs: [], snoozed: [], resurfaced: [id] });
      expect((await desk()).events.filter((each) => each.kind === "asked")).toHaveLength(1);
      expect(await history(target)).toEqual(before);
    });
  });

  it("ends the deadline quietly when the owner answers the current call in Chat", async () => {
    await seedModel();
    const target = "answered-ask";
    await chat(target, ASK);
    const { call } = await currentAsk(target);
    const id = `${target}:${call}`;
    const due = Date.now() + MINUTE;
    const rule = ruleOf(await command(notice(target, { at: new Date(due).toISOString(), call })));
    await snooze(id, due + MINUTE);

    const answer = await json<{ accepted: boolean }>(
      await post(`/sessions/${target}/answer`, { call, text: "Main", by: "chat" }),
      202,
    );

    expect(answer.accepted).toBe(true);

    await atTime(due, async () => {
      await tick();
      const view = await reaches(rule.id, "quiet");

      expect(ruleOf(view)).toMatchObject({ ended: true, next: null });
      expect(view.runs).toMatchObject([{ brief: null }]);
      expect(await attention()).toEqual([]);
      expect(await desk()).toMatchObject({ briefs: [], snoozed: [], resurfaced: [] });
      expect((await desk()).events).toContainEqual(
        expect.objectContaining({ kind: "answered", session: target, call, by: "chat" }),
      );
    });
  });

  it("links a scheduled task's needs_input receipt to the one live question, not a review", async () => {
    await seedCrew();
    await seedModel();

    const task = ruleOf(
      await command({
        action: "create",
        mode: "task",
        target: "release",
        name: "Ask which branch",
        prompt: ASK,
        days: "daily",
        time: "12:00",
        zone: "UTC",
        model: `${MODEL.provider}/${MODEL.model}`,
      }),
    );

    await runInDurableObject(home(), async (instance, { storage }) => {
      const due = Date.now() - 250;
      storage.sql.exec(
        "UPDATE automations SET due=?,data=json_set(data,'$.next',?) WHERE id=?",
        due,
        due,
        task.id,
      );
      await instance.alarm();
    });

    const result = await reaches(task.id, "needs_input");
    const run = result.runs[0];

    expect.assert(run?.source);

    const { call } = await currentAsk(run.source);
    const id = `${run.source}:${call}`;

    expect(run).toMatchObject({ detail: QUESTION, brief: id });
    expect(ruleOf(result).next).toBeNull();
    expect(await attention()).toEqual([id]);
    expect((await listing()).reviews).toBe(0);
    expect((await desk()).briefs).toEqual([]);
  });

  it("preserves the snooze and re-arms the shared alarm after Home restarts", async () => {
    await seedModel();
    const target = "snoozed-ask";
    await chat(target, ASK);
    const { call } = await currentAsk(target);
    const id = `${target}:${call}`;
    const wake = Date.now() + MINUTE;
    const due = wake + MINUTE;
    const rule = ruleOf(await command(notice(target, { at: new Date(due).toISOString() })));
    await snooze(id, wake);
    expect(await alarm()).toBe(wake);
    await restartHome();
    expect(await alarm()).toBe(wake);
    expect((await desk()).snoozed).toEqual([{ id, until: wake }]);
    expect(await attention()).toEqual([]);

    await atTime(wake, async () => {
      expect(await runDurableObjectAlarm(home())).toBe(true);
      expect(await attention()).toEqual([id]);
      expect((await desk()).resurfaced).toEqual([id]);
      expect((await inspect(rule.id)).runs).toEqual([]);
      expect(await alarm()).toBe(due);
    });

    await atTime(due, async () => {
      expect(await runDurableObjectAlarm(home())).toBe(true);
      const run = (await reaches(rule.id, "posted")).runs[0];
      expect.assert(run);
      expect(run.brief).toBeNull();
      expect(await attention()).toEqual([id]);
      expect(
        (await feedCards()).some((card) => card.id === run.id && card.kind === "reminder"),
      ).toBe(true);
      expect(await alarm()).toBeNull();
    });
  });

  it("does not deliver paused or cancelled timers; only the paused timer can be rearmed", async () => {
    await seedCrew();
    const due = Date.now() + MINUTE;
    const when = { at: new Date(due).toISOString() };
    const a = ruleOf(await command(notice("release", when)));
    const b = ruleOf(await command({ ...notice("release", when), name: "Cancelled timer" }));
    const paused = ruleOf(await command({ action: "pause", id: a.id, revision: a.revision }));
    const cancelled = ruleOf(await command({ action: "cancel", id: b.id, revision: b.revision }));
    expect(paused).toMatchObject({ next: null, coverage: "Paused" });
    expect(cancelled).toMatchObject({ next: null, coverage: "Cancelled", ended: true });
    expect(await alarm()).toBeNull();

    await atTime(due, async () => {
      await tick();
      expect((await inspect(a.id)).runs).toEqual([]);
      expect((await inspect(b.id)).runs).toEqual([]);
      expect(await attention()).toEqual([]);

      const rejected = await post("/automations", {
        action: "resume",
        id: b.id,
        revision: cancelled.revision,
      });

      expect(rejected.status, await rejected.text()).toBe(409);
      await command({ action: "resume", id: a.id, revision: paused.revision });
      await tick();
      const result = await reaches(a.id, "posted");

      expect(result.runs).toHaveLength(1);
      expect((await desk()).briefs).toEqual([]);
      expect((await feedCards()).filter((card) => card.rule === a.id)).toMatchObject([
        { kind: "reminder", title: a.name, cta: "Mark done" },
      ]);
      expect((await inspect(b.id)).runs).toEqual([]);
    });
  });

  it("waits for every frozen direct crew member and delivers once on completion", async () => {
    await seedCrew();
    const rule = ruleOf(await command(notice("release", { crew: ["build", "test"] })));
    await tick();
    expect(ruleOf(await reaches(rule.id, "quiet")).next).not.toBeNull();
    await home().publish("build", { rev: 2, ui: Ui.cases.settled.make({}) });
    await tick();
    expect(await attention()).toEqual([]);
    expect(ruleOf(await inspect(rule.id)).ended).not.toBe(true);

    await restartHome();
    await home().publish("test", { rev: 2, ui: Ui.cases.settled.make({}) });
    await tick();
    const result = await reaches(rule.id, "posted");
    expect(ruleOf(result)).toMatchObject({ ended: true, next: null });
    await home().publish("test", { rev: 2, ui: Ui.cases.settled.make({}) });
    await tick();
    const posted = (await inspect(rule.id)).runs.filter((run) => run.status === "posted");
    expect(posted).toHaveLength(1);
    expect(await attention()).toEqual([]);
    expect((await feedCards()).filter((card) => card.rule === rule.id)).toMatchObject([
      { kind: "reminder", title: rule.name, cta: "Mark done" },
    ]);
  });

  it("requires owner approval for an agent's continuation and records one real non-owner turn", async () => {
    await seedModel();
    const target = "resumed-chat";
    const prompt = "Follow-up completion marker";
    const due = Date.now() + MINUTE;

    const args = {
      ...notice(target, { at: new Date(due).toISOString() }),
      prompt,
      then: "resume",
    } satisfies AutomationArgs;

    await chat(target, `call automation ${JSON.stringify(args)}`);

    const rule = await vi.waitUntil(
      async () => (await command({ action: "list" })).entries[0]?.rule,
    );

    expect(rule).toMatchObject({
      creator: target,
      coverage: "Awaiting owner approval",
      next: null,
    });
    await vi.waitFor(async () => {
      const row = (await listing()).sessions.find(({ id }) => id === target);
      expect(row?.ui._tag).toBe("settled");
    });
    const keys = await ownerKeys(target);

    expect(keys).toHaveLength(1);

    const countContinuations = async () =>
      (await history(target)).items.filter(({ kind }) => kind === AUTOMATION_FOLLOW).length;

    const approve = { action: "resume", id: rule.id, revision: rule.revision } as const;

    expect(await home().automation(target, approve, "self-approve")).toHaveProperty("error");
    expect(await attention()).toEqual([target + ":automation:" + rule.id]);

    await atTime(due, async () => {
      await tick();
      expect((await inspect(rule.id)).runs).toEqual([]);
      expect(await countContinuations()).toBe(0);
      const approved = ruleOf(await command(approve, "owner-approval"));

      expect(approved).toMatchObject({ revision: rule.revision + 1, next: due });
      expect(await attention()).toEqual([]);
      await tick();
    });

    const result = await reaches(rule.id, "completed");

    expect(result.runs).toHaveLength(1);
    expect(ruleOf(result)).toMatchObject({ ended: true, next: null });
    await vi.waitFor(async () => {
      expect((await history(target)).items).toContainEqual(
        expect.objectContaining({
          kind: "pi.assistant",
          model: expect.arrayContaining([
            expect.objectContaining({
              content: expect.arrayContaining([
                expect.objectContaining({ text: `Answer: ${prompt}` }),
              ]),
            }),
          ]),
        }),
      );
    });

    await restartHome();
    await evictDurableObject(env.Session.getByName(target));
    await command(approve, "owner-approval");
    await tick();
    expect((await inspect(rule.id)).runs).toEqual(result.runs);
    expect(await countContinuations()).toBe(1);
    expect(await ownerKeys(target)).toEqual(keys);
    expect(await calls()).toBe(1);
  });
});

const EPOCH = Date.parse("2026-12-18T00:00:00Z");
const EVENT_NAME = "fixture.changed";
const EVENT_SOURCE = { server: "fixture", read: "read", revision: "v1", args: "{}" } as const;

type Admission = "offline" | "accept" | "lost" | "busy";

type Fixture = {
  command: (args: AutomationArgs, key?: string) => Promise<AutomationView>;
  inspect: (id: string) => Promise<AutomationView["entries"][number] | undefined>;
  tick: (at?: number) => Promise<void>;
  next: () => number | undefined;
  reopen: () => void;
  publish: (rule: Automation, id: string) => boolean;
  cards: () => ReadonlyArray<FeedCard>;
  settle: () => void;
  setSnapshot: (value: number) => void;
  setHistory: (through: number, reply?: boolean) => void;
  notices: Array<string>;
  setAdmission: (value: Admission) => void;
  setTruncated: (value: boolean) => void;
  accepted: Set<string>;
  attempts: Array<string>;
  lookups: Array<{ operation: string; result: "accepted" | "absent" | "invalid" }>;
  reads: () => number;
  polls: () => number;
  sql: SqlStorage;
  setFinding: (value: Finding) => void;
};

const runFixture = async (name: string, check: (h: Fixture) => Promise<void>) => {
  const stub = env.Home.getByName("follow-regression-" + name);

  try {
    vi.setSystemTime(EPOCH);
    await runInDurableObject(stub, async (_, { storage }) => {
      const tasks: Array<Promise<void>> = [];
      const accepted = new Set<string>();
      const attempts: Array<string> = [];
      const lookups: Array<{ operation: string; result: "accepted" | "absent" | "invalid" }> = [];
      let snapshot = 0;
      let history: string | undefined;
      const notices: Array<string> = [];
      let reads = 0;
      let polls = 0;
      let truncated = false;
      let admission: Admission = "accept";
      let now = EPOCH;
      let finding: Finding | undefined;

      const status: ModelsStatus = {
        chatgpt: Login.cases.signed_out.make({}),
        anthropic: "signed_out",
        claude: "signed_out",
        "opencode-go": "signed_out",
        bedrock: "active",
      };

      const feed = openFeed(storage, {
        tools: () => [
          {
            ...EVENT_SOURCE,
            name: EVENT_SOURCE.read,
            description: "",
            inputSchema: {},
            readable: true,
          },
        ],
        invoke: async () => {
          reads++;

          return {
            ok: true,
            text: history ?? JSON.stringify({ snapshot }),
            isError: false,
          } as const;
        },
        active: () => true,
        changed: () => {},
      });

      const row: Row = {
        id: "thread",
        repo: null,
        prompt: "Check release",
        title: null,
        rev: 0,
        ui: Ui.cases.ready.make({}),
        updated: EPOCH,
        parent: null,
        kind: "session",
        settled: false,
      };

      const host = {
        feed,
        events: {
          list: async () => [],
          poll: async () => {
            polls++;

            return { events: [], cursor: "poll-" + polls, truncated, hasMore: false };
          },
          subscribe: async () => ({ id: "fixture-subscription", refreshBefore: null }),
          unsubscribe: async () => {},
        },
        receiver: {
          prepare: () => "fixture-secret",
          bind: () => {},
          drop: () => {},
          receive: async () => new Response(null, { status: 200 }),
        },
        row: (id: string) => (id === row.id ? row : undefined),
        crew: () => [],
        resting: () => false,
        desk: () => ({ briefs: [], tracks: [], events: [] }),
        models: () => status,
        githubToken: () => null,
        startTask: async () => {
          throw new Error("unexpected task");
        },
        stopTask: async () => {},
        evaluate: async () => {
          if (!finding) {
            throw new Error("unexpected model");
          }

          return finding;
        },
        post: (_, call) => {
          notices.push(call);

          return true;
        },
        changed: () => {},
        later: (work: Promise<void>) => tasks.push(work),
        lookup: async (_rule: Automation, operation: string) => {
          const result = accepted.has(operation) ? ("accepted" as const) : ("absent" as const);

          lookups.push({ operation, result });

          return result;
        },
        follow: async (_rule: Automation, operation: string) => {
          attempts.push(operation);

          if (admission === "busy") {
            return "busy" as const;
          }

          if (admission === "offline") {
            throw new Error("Session never received the request");
          }

          accepted.add(operation);

          if (admission === "lost") {
            throw new Error("lost acknowledgement after acceptance");
          }

          return "accepted" as const;
        },
      } satisfies AutomationHost;

      let scheduler = openAutomations(storage, host);

      const drain = async () => {
        while (tasks.length > 0) {
          await Promise.all(tasks.splice(0));
        }
      };

      const command = async (args: AutomationArgs, key: string = crypto.randomUUID()) => {
        const result = await scheduler.command(null, args, key, ORIGIN);

        if ("error" in result) {
          throw new Error(result.error);
        }

        await drain();

        return result;
      };

      const inspect = async (id: string) => {
        const result = await scheduler.command(null, { action: "inspect", id }, null, ORIGIN);

        if ("error" in result) {
          throw new Error(result.error);
        }

        return result.entries[0];
      };

      const tick = async (at = now) => {
        expect(at).toBeGreaterThanOrEqual(now);
        now = at;
        vi.setSystemTime(now);
        scheduler.tick(now);
        await drain();
      };

      await check({
        command,
        inspect,
        tick,
        next: () => scheduler.next(),
        reopen: () => {
          scheduler = openAutomations(storage, host);
        },
        publish: (rule, id) =>
          scheduler.signal(rule.id, rule.revision, { kind: "event", id, name: EVENT_NAME }),
        notices,
        cards: () => feed.view().cards,
        setHistory: (through, reply = false) => {
          history = JSON.stringify({
            complete: true,
            from: EPOCH - 1,
            through,
            items: reply ? [{ id: "reply", title: "Replied", at: through }] : [],
          });
        },
        settle: () => {
          scheduler.retire(row.id, false);
        },
        setSnapshot: (value) => {
          snapshot = value;
        },
        setAdmission: (value) => {
          admission = value;
        },
        setTruncated: (value) => {
          truncated = value;
        },
        accepted,
        attempts,
        lookups,
        reads: () => reads,
        polls: () => polls,
        sql: storage.sql,
        setFinding: (value) => {
          finding = value;
        },
      });
      await drain();
    });
  } finally {
    vi.useRealTimers();
  }
};

const setupFollow = async (h: Fixture, delivery: "webhook" | "poll") => {
  const request = {
    action: "create",
    target: "thread",
    name: "Follow-up",
    prompt: "Check release.",
    then: "resume",
    when: { event: { name: EVENT_NAME, args: "{}", delivery } },
    feed: { ...EVENT_SOURCE },
  } satisfies AutomationArgs;

  const rule = ruleOf(await h.command(request, "create"));

  return { rule, request };
};

describe("follow-up recovery against the real scheduler", () => {
  it.each([true, false])(
    "waits for history coverage and checks for a reply before notifying (reply %s)",
    async (reply) => {
      await runFixture("absence-" + String(reply), async (h) => {
        const deadline = EPOCH + MINUTE;

        const rule = ruleOf(
          await h.command({
            action: "create",
            target: "thread",
            name: "No reply",
            prompt: "Check the thread.",
            then: "notify",
            when: { condition: "unchanged", require: "absence", afterMinutes: 1 },
            feed: EVENT_SOURCE,
          }),
        );

        h.setHistory(EPOCH);
        await h.tick();
        expect(h.next()).toBe(deadline);
        h.setHistory(deadline - 1);
        await h.tick(deadline);
        expect(h.notices).toEqual([]);
        expect(h.cards()).toEqual([]);
        expect(h.next()).toBeGreaterThan(deadline);
        h.reopen();
        h.setHistory(deadline, reply);
        await h.tick(h.next());
        expect(h.cards().filter((card) => card.kind === "reminder")).toHaveLength(reply ? 0 : 1);
        expect((await h.inspect(rule.id))?.rule).toMatchObject({ ended: true, next: null });
      });
    },
  );

  it.each([true, false])("rechecks absence after a missed admission (reply %s)", async (reply) => {
    await runFixture("admission-missed-" + String(reply), async (h) => {
      const rule = ruleOf(
        await h.command({
          action: "create",
          target: "thread",
          name: "No reply",
          prompt: "Check the thread.",
          then: "resume",
          when: { condition: "unchanged", require: "absence", afterMinutes: 1 },
          feed: EVENT_SOURCE,
        }),
      );

      h.setHistory(EPOCH);
      await h.tick();
      h.setHistory(EPOCH + MINUTE);
      h.setAdmission("offline");
      await h.tick(EPOCH + MINUTE);
      expect(h.attempts).toHaveLength(1);
      expect(h.accepted.size).toBe(0);

      h.reopen();
      h.setAdmission("accept");
      h.setHistory(EPOCH + 2 * MINUTE, reply);
      await h.tick(h.next());
      expect(h.lookups).toEqual([{ operation: h.attempts[0], result: "absent" }]);
      expect(h.reads()).toBe(3);
      expect(h.accepted.size).toBe(reply ? 0 : 1);
      expect(new Set(h.attempts).size).toBe(1);
      expect((await h.inspect(rule.id))?.last?.status).toBe(reply ? "quiet" : "completed");
    });
  });

  it("reconciles a lost acknowledgement for v1 before admitting a separate v2 follow-up", async () => {
    await runFixture("lost-ack", async (h) => {
      const { rule } = await setupFollow(h, "webhook");

      await h.tick();
      expect(h.accepted.size).toBe(0);
      h.setSnapshot(1);
      h.setAdmission("lost");
      expect(h.publish(rule, "a")).toBe(true);
      await h.tick();
      expect(h.attempts).toHaveLength(1);
      expect(h.accepted.size).toBe(1);

      const first = h.attempts[0];

      expect(first).toBeDefined();

      if (first === undefined) {
        return;
      }

      h.setSnapshot(2);
      h.setAdmission("accept");
      expect(h.publish(rule, "b")).toBe(true);
      h.reopen();

      for (let index = 0; index < 3 && h.accepted.size < 2; index++) {
        const next = h.next();

        if (next === undefined) {
          break;
        }

        await h.tick(next);
      }

      expect(h.lookups).toContainEqual({ operation: first, result: "accepted" });
      expect(h.accepted.size).toBe(2);
      expect(h.attempts).toHaveLength(2);
      expect(new Set(h.attempts).size).toBe(2);
    });
  });

  it("forces a snapshot repair after an empty truncated poll", async () => {
    await runFixture("truncated-poll", async (h) => {
      await setupFollow(h, "poll");

      await h.tick();
      expect(h.reads()).toBe(1);
      expect(h.polls()).toBe(1);
      expect(h.accepted.size).toBe(0);
      const before = h.reads();

      h.setSnapshot(1);
      h.setTruncated(true);
      const due = h.next();

      expect(due).toBeDefined();

      if (due === undefined) {
        return;
      }

      await h.tick(due);

      for (let index = 0; index < 2 && h.accepted.size === 0; index++) {
        const next = h.next();

        if (next === undefined) {
          break;
        }

        await h.tick(next);
      }

      expect(h.polls()).toBeGreaterThanOrEqual(2);
      expect(h.reads()).toBeGreaterThan(before);
      expect(h.accepted.size).toBe(1);
      expect(h.attempts).toHaveLength(1);
    });
  });

  it("shares the token budget between a check and a draft, and resumes when the check ages out", async () => {
    await runFixture("shared-budget", async (h) => {
      const model = `${MODEL.provider}/${MODEL.model}`;

      const answer = (tokens: number) =>
        h.setFinding({
          actual: model,
          status: "quiet",
          detail: "No new finding.",
          spend: { tokens, dollars: 1, estimated: true },
        });

      const tokens = () =>
        h.sql
          .exec("SELECT tokens FROM automation_calls ORDER BY at")
          .toArray()
          .map((row) => row.tokens);

      const check = ruleOf(
        await h.command({
          action: "create",
          target: "thread",
          mode: "check",
          name: "Check",
          prompt: "Check the thread.",
          time: "12:00",
          zone: "UTC",
          model,
        }),
      );

      answer(DAY_TOKENS);
      await h.command({ action: "run", id: check.id, revision: check.revision });
      expect(tokens()).toEqual([DAY_TOKENS]);

      const draft = ruleOf(
        await h.command({
          action: "create",
          target: "thread",
          name: "Draft",
          prompt: "Draft a reply.",
          then: "draft",
          model,
          when: { intervalMinutes: 5 },
          feed: EVENT_SOURCE,
        }),
      );

      answer(7);
      await h.tick();
      h.setSnapshot(1);
      await h.tick(EPOCH + 5 * MINUTE);
      const limited = await h.inspect(draft.id);
      expect(limited?.last).toMatchObject({
        status: "skipped",
        detail:
          "Daily automation limit reached (60,000,000 tokens in 24 hours). Capacity returns at 2026-12-19 00:00 UTC.",
      });
      expect(tokens()).toEqual([DAY_TOKENS]);

      await h.tick(EPOCH + 1440 * MINUTE);
      expect((await h.inspect(draft.id))?.last).toMatchObject({
        status: "quiet",
        spend: { tokens: 7 },
      });
      expect(tokens()).toEqual([7]);
    });
  });

  it("keeps the twelve-run allowance of one follow-up and counts a continuation without tokens", async () => {
    await runFixture("rule-budget", async (h) => {
      const { rule } = await setupFollow(h, "webhook");
      await h.tick();

      for (let i = 0; i < 11; i++) {
        h.sql.exec("INSERT INTO automation_calls(id,at) VALUES(?,?)", rule.id + ":" + i, EPOCH);
      }

      h.setSnapshot(1);
      h.publish(rule, "a");
      await h.tick();
      expect(h.accepted.size).toBe(1);
      expect(
        h.sql.exec("SELECT count(*) AS n FROM automation_calls WHERE tokens IS NULL").one().n,
      ).toBe(12);
      h.setSnapshot(2);
      h.publish(rule, "b");
      await h.tick();
      expect((await h.inspect(rule.id))?.last).toMatchObject({
        status: "skipped",
        detail:
          "This follow-up reached its daily limit (12 runs in 24 hours). Capacity returns at 2026-12-19 00:00 UTC.",
      });
      expect(h.accepted.size).toBe(1);
    });
  });

  it.each(["pause", "settle"])("keeps a pending event across %s and resume", async (reason) => {
    await runFixture(reason + "-resume", async (h) => {
      const { rule } = await setupFollow(h, "webhook");

      await h.tick();
      h.setSnapshot(1);
      expect(h.publish(rule, "a")).toBe(true);

      if (reason === "pause") {
        await h.command({ action: "pause", id: rule.id, revision: rule.revision }, "pause");
      } else {
        h.settle();
      }

      const paused = (await h.inspect(rule.id))?.rule;
      expect.assert(paused);
      h.reopen();

      const resumed = ruleOf(
        await h.command({ action: "resume", id: paused.id, revision: paused.revision }, "resume"),
      );

      expect(resumed.next).not.toBeNull();

      for (let index = 0; index < 3 && h.accepted.size === 0; index++) {
        const next = h.next();

        if (next === undefined) {
          break;
        }

        await h.tick(next);
      }

      expect(h.accepted.size).toBe(1);
      expect(h.attempts).toHaveLength(1);
      expect((await h.inspect(rule.id))?.last?.status).toBe("completed");
    });
  });
});

const makeTestRule = (
  id: string,
  target: string,
  next: number | null,
  when?: Automation["when"],
) => {
  const base = {
    id,
    revision: 1,
    target,
    name: id,
    prompt: "Check",
    days: "daily" as const,
    weekday: 1,
    time: "09:00",
    zone: "UTC",
    choice: {
      provider: "bedrock" as const,
      model: "global.anthropic.claude-sonnet-5",
      effort: "high" as const,
    },
    creator: null,
    editor: null,
    private: false,
    next,
    failures: 0,
  };

  return (
    when === undefined ? base : { ...base, when, then: "notify" as const }
  ) satisfies Automation;
};

describe("published watch filtering", () => {
  it("rejects creating a rule with both call and crew triggers", async () => {
    await runFixture("reject-both", async (h) => {
      await expect(
        h.command(
          {
            action: "create",
            target: "thread",
            name: "Both triggers",
            prompt: "Check both",
            when: { call: "ask-1", crew: ["child-1"], afterMinutes: 5 },
            then: "notify",
          },
          "both-1",
        ),
      ).rejects.toThrow("An unanswered question needs a notification deadline.");
    });
  });

  it("matches the old published query across crew-only, call-only, both, neither, paused, and unrelated ids without loading non-matching crew rules", async () => {
    const stub = env.Home.getByName("published-equiv");
    const future = EPOCH + 60 * MINUTE;

    await runInDurableObject(stub, (_, { storage }) => {
      const { sql } = storage;
      const spy = vi.spyOn(sql, "exec");

      try {
        const feed = openFeed(storage, {
          tools: () => [],
          invoke: async () => ({ ok: true, text: "{}", isError: false }) as const,
          active: () => true,
          changed: () => {},
        });

        const host: AutomationHost = {
          feed,
          row: () => undefined,
          crew: () => [],
          resting: () => false,
          desk: () => ({ briefs: [], tracks: [], events: [] }),
          models: () => ({
            chatgpt: Login.cases.signed_out.make({}),
            anthropic: "signed_out",
            claude: "signed_out",
            "opencode-go": "signed_out",
          }),
          githubToken: () => null,
          startTask: async () => {},
          stopTask: async () => {},
          evaluate: async () => {
            throw new Error("unexpected evaluate");
          },
          post: () => true,
          changed: () => {},
          later: () => {},
        };

        const checks = openAutomations(storage, host);

        const rules: ReadonlyArray<Automation> = [
          makeTestRule("crew-a", "cap-1", future, { crew: ["m1", "m2"] }),
          makeTestRule("call-t1", "t1", future, { call: "q1", at: "2026-01-01T01:00:00Z" }),
          makeTestRule("both-r", "t2", future, {
            crew: ["m1"],
            call: "q2",
            at: "2026-01-01T01:00:00Z",
          }),
          makeTestRule("neither-at", "m1", future, { at: "2026-01-01T01:00:00Z" }),
          makeTestRule("neither-plain", "m1", future),
          makeTestRule("paused-crew", "cap-1", null, { crew: ["m1"] }),
          makeTestRule("paused-call", "t1", null, { call: "q3", at: "2026-01-01T01:00:00Z" }),
          makeTestRule("crew-b", "cap-2", future, { crew: ["m2", "m3"] }),
          makeTestRule("crew-c", "cap-3", future, { crew: ["m1"] }),
        ];

        for (const rule of rules) {
          sql.exec(
            "INSERT INTO automations(id,target,due,data) VALUES(?,?,?,?)",
            rule.id,
            rule.target,
            rule.next,
            JSON.stringify(rule),
          );
        }

        const oldMatches = (id: string) =>
          sql
            .exec<{ id: string }>(
              "SELECT id FROM automations WHERE due IS NOT NULL AND (json_extract(data,'$.when.crew') IS NOT NULL OR (target=? AND json_extract(data,'$.when.call') IS NOT NULL))",
              id,
            )
            .toArray()
            .map((row) => row.id)
            .filter((ruleId) => {
              const rule = rules.find((entry) => entry.id === ruleId);

              return (
                rule !== undefined &&
                (Boolean(rule.when?.crew?.includes(id)) ||
                  (rule.target === id && Boolean(rule.when?.call)))
              );
            });

        const resetDue = () => {
          for (const rule of rules) {
            sql.exec(
              "UPDATE automations SET due=?, data=? WHERE id=?",
              rule.next,
              JSON.stringify(rule),
              rule.id,
            );
          }
        };

        const expectedByProbe: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
          ["m1", ["crew-a", "both-r", "crew-c"]],
          ["m2", ["crew-a", "crew-b"]],
          ["m3", ["crew-b"]],
          ["t1", ["call-t1"]],
          ["t2", ["both-r"]],
          ["cap-1", []],
          ["unrelated", []],
        ];

        for (const [probe, expected] of expectedByProbe) {
          resetDue();
          spy.mockClear();

          const changed = checks.published(probe);

          const reads = spy.mock.calls
            .filter(([query]) => query === "SELECT data FROM automations WHERE id=?")
            .map(([, id]) => String(id));

          const updated = sql
            .exec<{ id: string }>(
              "SELECT id FROM automations WHERE due IS NOT NULL AND due <> ? ORDER BY rowid",
              future,
            )
            .toArray()
            .map((row) => row.id);

          expect(oldMatches(probe)).toStrictEqual(expected);
          expect(updated).toStrictEqual(expected);
          expect(changed).toBe(expected.length > 0);
          expect(reads).toStrictEqual(expected);
        }
      } finally {
        spy.mockRestore();
      }
    });
  });
});
