import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedRequest, FeedView, FeedTools } from "../protocol/feed.ts";
import { nextCheck } from "../protocol/automation.ts";
import type { AutomationArgs, AutomationView, Run } from "../protocol/automation.ts";
import type { DeskView } from "../protocol/desk.ts";
import { openWorkspace, ROOT } from "../session/workspace.ts";
import { openLog } from "../session/log.ts";
import { Ui } from "../session/state.ts";
import { sha256 } from "../core/sha256.ts";
import { DAY_TOKENS, TASK_TOKENS } from "./automations.ts";
import { OWNER } from "./object.ts";
import { openVault } from "./vault.ts";

const ORIGIN = "https://raiden.test";
const home = () => env.Home.getByName(OWNER);

const create = {
  action: "create",
  mode: "check",
  name: "Morning release check",
  prompt: "Report release failures",
  days: "weekdays",
  time: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString().slice(11, 16),
  zone: "UTC",
  model: "bedrock/openai.gpt-oss-20b-1:0",
  effort: "high",
  target: "release",
} satisfies AutomationArgs;

const send = (args: AutomationArgs, key: string = crypto.randomUUID()) =>
  SELF.fetch(ORIGIN + "/api/automations", {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body: JSON.stringify(args),
  });

const command = async (args: AutomationArgs, key?: string) => {
  const response = await send(args, key);
  const data: AutomationView = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(200);

  return data;
};

const seed = async () => {
  const response = await SELF.fetch(ORIGIN + "/api/models/keys/bedrock", {
    method: "PUT",
    body: JSON.stringify({ key: "bedrock-fixture-only", region: "us-west-2" }),
  });

  expect(response.status).toBe(200);
  await response.text();
  await runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec("DELETE FROM feed_patterns");
    state.storage.sql.exec("DELETE FROM feed_cards");
    state.storage.sql.exec("DELETE FROM automation_requests");
    state.storage.sql.exec("DELETE FROM desk_briefs");
    state.storage.sql.exec("DELETE FROM automation_runs");
    state.storage.sql.exec("DELETE FROM automations");

    for (const [id, kind, parent] of [
      ["release", "captain", null],
      ["other", "captain", null],
      ["build", "session", "release"],
      ["worker", "subagent", "release"],
    ] as const) {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO sessions(id,repo,prompt,rev,ui,updated,kind,parent) VALUES(?,'','Check release',0,?,0,?,?)",
        id,
        JSON.stringify(Ui.cases.ready.make({})),
        kind,
        parent,
      );
    }
  });
};

const ruleOf = (view: AutomationView) => {
  const rule = view.entries[0]?.rule;

  if (!rule) {
    throw new Error("Missing automation");
  }

  return rule;
};

const fire = async (id: string, late = 250) =>
  runInDurableObject(home(), async (instance, state) => {
    const at = Date.now() - late;
    state.storage.sql.exec(
      "UPDATE automations SET due=?,data=json_set(data,'$.next',?) WHERE id=?",
      at,
      at,
      id,
    );
    await instance.alarm();
  });

const finished = async (id: string, status: Exclude<Run["status"], "running">) => {
  const data = await vi.waitUntil(
    async () => {
      const view = await command({ action: "inspect", id });

      return view.runs[0]?.status === "running" ? undefined : view;
    },
    { timeout: 4500, message: "Waiting for automation " + id + " to finish" },
  );

  expect(data.runs[0]?.status, JSON.stringify(data.runs[0])).toBe(status);

  return data;
};

const task = {
  ...create,
  mode: "task",
  prompt: 'call write {"path":"notes/plan.txt","content":"scheduled"}',
  model: "bedrock/global.anthropic.claude-sonnet-5",
} satisfies AutomationArgs;

const calls = async () =>
  runInDurableObject(home(), (_, state) =>
    state.storage.sql
      .exec(
        "SELECT (SELECT count(*) FROM automation_calls) AS calls, (SELECT count(*) FROM creates) AS threads",
      )
      .one(),
  );

const feed = async () => (await SELF.fetch(ORIGIN + "/api/desk/feed")).json<FeedView>();

const review = async (body: FeedRequest) =>
  SELF.fetch(ORIGIN + "/api/desk/feed", { method: "POST", body: JSON.stringify(body) });

const sourceFor = async (server: string) => {
  await seed();

  const response = await SELF.fetch(ORIGIN + "/api/mcp/servers", {
    method: "POST",
    body: JSON.stringify({ name: server, url: "https://mcp.raiden.test/mcp?suite=feed-" + server }),
  });

  expect(response.status, await response.text()).toBe(200);
  const list = await (await SELF.fetch(ORIGIN + "/api/desk/tools")).json<FeedTools>();
  const read = list.find((tool) => tool.server === server && tool.name === "read");
  expect.assert(read?.readable);
  const write = list.find((tool) => tool.server === server && tool.name === "add");
  expect.assert(write);

  return {
    ...create,
    mode: "feed",
    feed: {
      server,
      read: read.name,
      revision: read.revision,
      args: '{"a":1,"b":2}',
      action: { tool: "add", revision: write.revision, args: '{"a":1,"b":2}', field: "" },
    },
  } satisfies AutomationArgs;
};

const firstCard = async (id: string) => {
  const card = (await feed()).cards.find((c) => c.rule === id);
  expect.assert(card);

  return card;
};

describe("MCP Desk", () => {
  it("lets a Captain and its Thread manage a watch without approving its action", async () => {
    const watch = await sourceFor("crewwatch");
    const stub = home();
    expect(await stub.watchSources("release", "crewwatch")).toContainEqual(
      expect.objectContaining({
        name: "read",
        readable: true,
        revision: watch.feed.revision,
      }),
    );
    expect(await stub.watchSources("missing")).toEqual([]);
    const request = { ...watch, target: "build" };
    const created = await stub.automation("release", request, "create");
    expect.assert(!("error" in created));
    const { id, revision } = ruleOf(created);
    expect(ruleOf(created)).toMatchObject({ private: false, creator: "release", target: "build" });

    for (const actor of ["other", "worker"]) {
      expect(await stub.automation(actor, { action: "inspect", id }, null)).toHaveProperty("error");
      expect(await stub.automation(actor, { action: "list" }, null)).toMatchObject({ entries: [] });
      expect(
        await stub.automation(actor, { action: "pause", id, revision }, "pause"),
      ).toHaveProperty("error");
    }

    expect(
      await stub.automation("build", { action: "edit", id, revision, private: true }, "private"),
    ).toHaveProperty("error");
    expect(
      await stub.automation("build", { action: "delete", id, revision }, "delete"),
    ).toHaveProperty("error");

    expect(
      await stub.automation("release", { action: "edit", id, revision, mode: "task" }, "convert"),
    ).toHaveProperty("error");

    const edit = await stub.automation(
      "build",
      { action: "edit", id, revision, name: "Updated" },
      "rename",
    );

    expect.assert(!("error" in edit));
    const next = ruleOf(edit).revision;
    expect(
      await stub.automation("release", { action: "run", id, revision }, "stale"),
    ).toHaveProperty("error");
    await stub.automation("build", { action: "run", id, revision: next }, "now");
    await finished(id, "posted");
    const card = await firstCard(id);
    expect(card.status).toBe("open");
    expect(await stub.automation("release", { action: "inspect", id }, null)).toMatchObject({
      runs: [{ status: "posted", id: card.id }],
    });

    const writes = async () =>
      runInDurableObject(home(), async () =>
        (await fetch("https://mcp.raiden.test/calls?suite=feed-crewwatch")).json(),
      );

    expect(await writes()).toEqual([]);
    expect((await review({ id: card.id, action: "apply", version: 1 })).status).toBe(200);
    expect(await writes()).toEqual([{ a: 1, b: 2 }]);

    const paused = await stub.automation(
      "release",
      { action: "pause", id, revision: next },
      "pause",
    );

    expect.assert(!("error" in paused));
    expect(ruleOf(paused).next).toBeNull();
    expect(
      await stub.automation(
        "build",
        { action: "resume", id, revision: ruleOf(paused).revision },
        "resume",
      ),
    ).not.toHaveProperty("error");
  });
  it("keeps private receipts out of the shared watch list and history", async () => {
    const watch = await sourceFor("privateread");
    const { id, revision } = ruleOf(await command(watch));
    await fire(id);
    const prior = (await finished(id, "posted")).runs[0];
    expect.assert(prior);
    const inspect = { action: "inspect", id } as const;
    expect(await home().automation("release", inspect, null)).toHaveProperty("error");
    await command({ action: "edit", id, revision, private: false });
    expect(await home().automation("release", inspect, null)).toMatchObject({
      entries: [{ last: null }],
      runs: [],
    });
    expect(await home().automation("release", { ...inspect, run: prior.id }, null)).toMatchObject({
      runs: [],
    });
    expect((await command(inspect)).runs).toHaveLength(1);
    await fire(id, 3000);
    await finished(id, "posted");
    expect(await home().automation("release", inspect, null)).toMatchObject({
      runs: [{ revision: 2 }],
    });
  });
  it("pins the subagent audience and rejects revoked tools on discovery, replay, run and approval", async () => {
    const watch = await sourceFor("delegated");
    const stub = home();
    const { target, ...defaults } = watch;
    expect(await stub.automation("worker", create, "task")).toHaveProperty("error");
    expect(await stub.automation("worker", { ...watch, target: "other" }, "other")).toHaveProperty(
      "error",
    );
    const saved = await stub.automation("worker", defaults, "mine");
    expect.assert(!("error" in saved));
    const rule = ruleOf(saved);
    const { id, revision } = rule;
    expect(rule).toMatchObject({ creator: "worker", target, feed: { audience: "subagent" } });
    expect(
      await stub.automation("worker", { action: "edit", id, revision, mode: "task" }, "escalate"),
    ).toHaveProperty("error");

    const edit = await stub.automation(
      "release",
      { action: "edit", id, revision, feed: watch.feed },
      "edit",
    );

    expect.assert(!("error" in edit));
    expect(ruleOf(edit).feed?.audience).toBe("subagent");
    await fire(id);
    await finished(id, "posted");
    const card = await firstCard(id);

    const response = await SELF.fetch(ORIGIN + "/api/mcp/servers/delegated/access", {
      method: "PUT",
      body: JSON.stringify({ agents: "main", external: false, tools: ["read"] }),
    });

    expect(response.status, await response.text()).toBe(200);
    expect(await stub.watchSources("worker", "delegated")).toEqual([]);
    const permitted = await stub.watchSources("release", "delegated");
    expect(permitted).toMatchObject([{ name: "read" }]);
    expect(await stub.automation("worker", defaults, "mine")).toHaveProperty("error");
    expect(await stub.automation("worker", { action: "inspect", id }, null)).toHaveProperty(
      "error",
    );
    expect(await stub.automation("release", { action: "list" }, null)).toMatchObject({
      entries: [],
    });
    expect((await review({ id: card.id, action: "apply", version: 1 })).status).toBe(409);
    const count = await calls();
    await fire(id, 3000);
    await finished(id, "failed");
    expect(await calls()).toEqual(count);
    const read = permitted[0];
    expect.assert(read && "revision" in read);
    const source = { ...watch.feed, revision: read.revision };
    expect(await stub.automation("release", { ...watch, feed: source }, "filtered")).toHaveProperty(
      "error",
    );

    const allowed = {
      server: source.server,
      read: source.read,
      args: source.args,
      revision: source.revision,
    };

    expect(await stub.automation("worker", { ...watch, feed: allowed }, "borrowed")).toHaveProperty(
      "error",
    );
    expect(
      await stub.automation("release", { ...watch, feed: allowed }, "allowed"),
    ).not.toHaveProperty("error");
  });
  it("admits only authorized reads and skips unchanged input across eviction", async () => {
    const watch = await sourceFor("mail");
    expect((await send({ ...watch, feed: { ...watch.feed, read: "add" } })).status).toBe(409);
    expect(
      (
        await send({
          ...watch,
          feed: { ...watch.feed, action: { ...watch.feed.action, revision: "obsolete" } },
        })
      ).status,
    ).toBe(409);
    const rule = ruleOf(await command(watch));
    expect(rule.private).toBe(true);
    await fire(rule.id);
    await finished(rule.id, "posted");
    const card = await firstCard(rule.id);
    expect(card).toMatchObject({ status: "open", draft: "The build failed.", target: "release" });

    const original = await SELF.fetch(ORIGIN + "/api/desk/original", {
      method: "POST",
      body: card.id,
    });

    expect(await original.json()).toContain("revision");
    expect(card).not.toHaveProperty("original");
    const count = await calls();
    await expect(
      runInDurableObject(home(), async (_, state) => {
        await state.storage.sync();
        state.abort("reload");
      }),
    ).rejects.toThrow("reload");
    await fire(rule.id, 3000);
    expect((await finished(rule.id, "quiet")).runs[0]).toMatchObject({ actual: null, spend: null });
    expect(await calls()).toEqual(count);
    expect(await firstCard(rule.id)).toEqual(card);
    const late = Date.now() + 60_000;
    expect((await review({ id: card.id, version: 1, action: "later", until: late })).status).toBe(
      200,
    );
    expect((await firstCard(rule.id)).until).toBe(late);
    expect((await review({ id: card.id, version: 1, action: "done" })).status).toBe(409);
    expect((await review({ id: card.id, version: 2, action: "restore" })).status).toBe(200);
    expect((await firstCard(rule.id)).until).toBe(0);
  });
  it("uses only the saved payload and issues one write despite concurrent approvals and retries", async () => {
    const rule = ruleOf(await command(await sourceFor("tickets")));
    await fire(rule.id);
    await finished(rule.id, "posted");
    const { id } = await firstCard(rule.id);
    expect(
      (await review({ id, action: "save", draft: "Edited", args: '{"a":5,"b":7}', version: 1 }))
        .status,
    ).toBe(200);
    const approve = { id, version: 2, action: "apply" } as const;
    const responses = await Promise.all([review(approve), review(approve)]);
    expect(responses.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([200, 409]);
    await expect(
      runInDurableObject(home(), async (_, state) => {
        await state.storage.sync();
        state.abort("reload");
      }),
    ).rejects.toThrow("reload");
    expect((await review(approve)).status).toBe(409);
    const result = await firstCard(rule.id);
    expect(result.status).toBe("applied");
    expect(result.result).toContain('"sum":12');

    const writes = await runInDurableObject(home(), async () =>
      (await fetch("https://mcp.raiden.test/calls?suite=feed-tickets")).json(),
    );

    expect(writes).toEqual([{ a: 5, b: 7 }]);
  });
  it("keeps identical catalog refreshes valid and lets an owner renew an expired card", async () => {
    const rule = ruleOf(await command(await sourceFor("renew")));
    await fire(rule.id);
    await finished(rule.id, "posted");
    const { id } = await firstCard(rule.id);
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("UPDATE mcp_servers SET updated=updated+100 WHERE name='renew'");
      state.storage.sql.exec("UPDATE feed_cards SET data=json_set(data,'$.at',0) WHERE id=?", id);
    });
    expect((await review({ id, version: 1, action: "apply" })).status).toBe(409);
    await fire(rule.id, 3000);
    await finished(rule.id, "quiet");
    await command({ id: rule.id, revision: rule.revision, action: "run" });
    await finished(rule.id, "posted");
    expect((await firstCard(rule.id)).id).not.toBe(id);
    expect((await feed()).cards.find((c) => c.id === id)?.status).toBe("stale");
  });
  it("retires the open card and resets the checkpoint on automatic pause", async () => {
    const rule = ruleOf(await command(await sourceFor("pausewatch")));
    await fire(rule.id);
    await finished(rule.id, "posted");
    const { id } = await firstCard(rule.id);

    const saved = await runInDurableObject(home(), (_, state) => {
      const sql = state.storage.sql;

      const tools = String(
        sql.exec("SELECT tools FROM mcp_servers WHERE name='pausewatch'").one().tools,
      );

      sql.exec("UPDATE mcp_servers SET tools='[]' WHERE name='pausewatch'");

      return tools;
    });

    expect((await review({ id, version: 1, action: "apply" })).status).toBe(409);

    for (const delay of [3000, 6000, 9000]) {
      await fire(rule.id, delay);
      await finished(rule.id, "failed");
    }

    const paused = ruleOf(await command({ id: rule.id, action: "inspect" }));
    expect(paused.next).toBeNull();
    expect((await firstCard(rule.id)).status).toBe("stale");
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("UPDATE mcp_servers SET tools=? WHERE name='pausewatch'", saved);
    });
    await command({ id: rule.id, action: "resume", revision: paused.revision });
    await fire(rule.id, 13_000);
    await finished(rule.id, "posted");
    expect((await firstCard(rule.id)).status).toBe("open");
  });
  it("keeps only a digest until three distinct days of owner requests, then honors dismissal", async () => {
    await seed();
    const prompt = "Please prepare the weekly release notes.";

    const repeat = async () => {
      await runInDurableObject(home(), (_, state) => {
        state.storage.sql.exec("UPDATE feed_patterns SET last=last-86400000");
      });
      await home().recordPattern("release", prompt);
    };

    await home().recordPattern("worker", prompt);
    await home().recordPattern("release", prompt);
    await home().recordPattern("release", prompt);
    await repeat();
    expect(
      await runInDurableObject(home(), (_, state) =>
        state.storage.sql.exec("SELECT prompt,times FROM feed_patterns").toArray(),
      ),
    ).toEqual([{ prompt: "", times: 2 }]);
    expect((await feed()).suggestions).toHaveLength(0);
    await repeat();
    const [item] = (await feed()).suggestions;
    expect.assert(item);
    expect(item).toMatchObject({ target: "release", times: 3, prompt });
    expect((await review({ id: item.id, action: "dismiss", version: 0 })).status).toBe(200);
    await repeat();
    expect((await feed()).suggestions).toHaveLength(0);
  });
  it("runs a watch for a real change but not for an ignored field, and keeps old checkpoints", async () => {
    const watch = await sourceFor("volatile");
    const stub = home();
    const created = await stub.automation("release", watch, "volatile");
    expect.assert(!("error" in created));
    const { id } = ruleOf(created);
    let { revision } = ruleOf(created);

    const edit = async (feed: NonNullable<AutomationArgs["feed"]>) => {
      const edited = await stub.automation(
        "release",
        { action: "edit", id, revision, feed },
        crypto.randomUUID(),
      );

      if (!("error" in edited)) {
        ({ revision } = ruleOf(edited));
      }

      return edited;
    };

    await fire(id);
    await finished(id, "posted");
    expect(
      await runInDurableObject(stub, (_, state) =>
        state.storage.sql.exec("SELECT checkpoint FROM automations WHERE id=?", id).one(),
      ),
    ).toEqual({ checkpoint: await sha256('{"id":42,"revision":0}') });

    expect(await edit({ ...watch.feed, ignore: ["fetchedAt"] })).not.toHaveProperty("error");
    await fire(id, 2000);
    await finished(id, "posted");
    await stub.callMcp("volatile", "add", { a: 3, b: 4 }, "release");
    await fire(id, 4000);
    await finished(id, "posted");

    expect(await edit({ ...watch.feed, ignore: ["revision"] })).not.toHaveProperty("error");
    await fire(id, 6000);
    await finished(id, "posted");
    await stub.callMcp("volatile", "add", { a: 3, b: 4 }, "release");
    const before = await calls();
    await fire(id, 8000);
    expect((await finished(id, "quiet")).runs[0]?.detail).toContain("unchanged");
    expect(await calls()).toEqual(before);

    expect(await edit({ ...watch.feed, args: '{"a":2,"b":2}' })).toHaveProperty("error");
  });
  it("tells the owner which fields a proposed source rule ignores and rejects them for collections", async () => {
    const { feed: pinned } = await sourceFor("ignorereview");
    const { action: _, ...read } = pinned;

    const rule = {
      action: "create",
      name: "Changed",
      prompt: "Look again",
      target: "release",
      when: { intervalMinutes: 15 },
      feed: { ...read, ignore: ["fetchedAt", "items.*.seen"] },
    } satisfies AutomationArgs;

    expect(
      await home().automation(
        "release",
        { ...rule, when: { intervalMinutes: 15, collection: true } },
        "collection",
      ),
    ).toHaveProperty("error");
    expect(await home().automation("release", rule, "snapshot")).not.toHaveProperty("error");

    const desk: DeskView = await (await SELF.fetch(ORIGIN + "/api/desk")).json();
    expect(desk.briefs[0]?.body).toContain("ignored: fetchedAt, items.*.seen");
  });
  it("fences changed source content and removes retired cards", async () => {
    const rule = ruleOf(await command(await sourceFor("issues")));
    await fire(rule.id);
    await finished(rule.id, "posted");
    const { id } = await firstCard(rule.id);
    await home().callMcp("issues", "add", { a: 3, b: 4 }, "release");
    const result = await review({ id, version: 1, action: "apply" });
    expect(result.status).toBe(200);
    expect((await firstCard(rule.id)).status).toBe("stale");
    await command({ id: rule.id, revision: rule.revision, action: "delete" });
    expect((await feed()).cards.some((card) => card.id === id)).toBe(false);
  });
});

describe("task gates", () => {
  it("keeps false gates out of both the model budget and the Thread list, including Run now", async () => {
    await seed();
    const before = await calls();

    const { id, revision } = ruleOf(
      await command({
        ...task,
        gate: "custom",
        gateCode: "return {wakeAgent: facts.sessions.some(s => s.id === 'other')};",
      }),
    );

    await fire(id);
    const quiet = (await finished(id, "quiet")).runs[0];
    expect(quiet).toMatchObject({
      gate: "custom",
      spend: null,
      actual: null,
      brief: null,
      detail: "Custom gate returned false.",
    });
    expect(quiet?.source).toBeUndefined();
    await command({ action: "run", id, revision });
    expect((await finished(id, "quiet")).runs).toHaveLength(2);
    expect(await calls()).toEqual(before);
  });

  it("runs matching JavaScript once per key", async () => {
    await seed();

    const rule = ruleOf(
      await command({
        ...task,
        gate: "custom",
        gateCode:
          "return {wakeAgent: facts.sessions.some(s => s.id === 'build'), key:'release-12'};",
      }),
    );

    await fire(rule.id);
    await finished(rule.id, "completed");
    const before = await calls();
    await fire(rule.id, 2000);
    await finished(rule.id, "quiet");
    expect(await calls()).toEqual(before);
  });

  it("fails closed on invalid gate output, exceptions, loops and network access", async () => {
    await seed();
    const before = await calls();

    for (const gateCode of [
      'return "yes";',
      'throw new Error("bad")',
      "while(true){}",
      'return await fetch("https://example.org");',
    ]) {
      const { id } = ruleOf(await command({ ...task, gate: "custom", gateCode }));
      await fire(id);
      expect((await finished(id, "failed")).runs[0]?.source).toBeUndefined();
    }

    expect(await calls()).toEqual(before);
  });

  it("checks the default branch before cloning and skips a duplicate commit", async () => {
    await seed();
    expect((await send({ ...task, gate: "commits" })).status).toBe(409);
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', 'scripted', 'active', 0)",
      );
      state.storage.sql.exec("UPDATE sessions SET repo='scripted/gated' WHERE id='release'");
    });
    const { id } = ruleOf(await command({ ...task, gate: "commits" }));
    await fire(id);
    expect((await finished(id, "completed")).runs[0]?.gateKey).toBe("a".repeat(40));
    const before = await calls();
    await fire(id, 2000);
    await finished(id, "quiet");
    expect(await calls()).toEqual(before);
  });

  it("compares published crew changes with the last completed task, including across a restart", async () => {
    await seed();
    const { id } = ruleOf(await command({ ...task, gate: "activity" }));
    await fire(id);
    await finished(id, "completed");
    const before = await calls();
    await expect(
      runInDurableObject(home(), async (_, state) => {
        await state.storage.sync();
        state.abort("restart");
      }),
    ).rejects.toThrow("restart");
    await fire(id, 2000);
    await finished(id, "quiet");
    expect(await calls()).toEqual(before);
    await home().publish("build", {
      rev: 1,
      ui: Ui.cases.error.make({ cause: "run", detail: "new issue" }),
    });
    await fire(id, 4000);
    await finished(id, "completed");
  });

  it("waits for a failure, ignores repeats and rearms after recovery", async () => {
    await seed();
    const { id } = ruleOf(await command({ ...task, gate: "failures" }));
    const failure = Ui.cases.error.make({ cause: "run", detail: "broken" });
    await fire(id);
    await finished(id, "quiet");
    await home().publish("build", { rev: 1, ui: failure });
    await fire(id, 2000);
    await finished(id, "completed");
    await fire(id, 4000);
    await finished(id, "quiet");
    await home().publish("build", { rev: 2, ui: Ui.cases.ready.make({}) });
    await fire(id, 6000);
    await finished(id, "quiet");
    await home().publish("build", { rev: 3, ui: failure });
    await fire(id, 8000);
    await finished(id, "completed");
  });
});

describe("scheduled tasks", () => {
  it("writes a file in a fresh Thread on every due slot, with a linked result and no owner speech", async () => {
    await seed();
    const { id } = ruleOf(await command(task));
    await fire(id);
    const first = (await finished(id, "completed")).runs[0];
    expect.assert(first?.source !== undefined);
    expect(first).toMatchObject({
      mode: "task",
      trigger: "scheduled",
      actual: task.model,
      source: first.id,
      detail: "Answer: after the call",
      brief: null,
    });
    expect(first.spend?.tokens).toBeGreaterThan(0);
    await evictDurableObject(env.Session.getByName(first.id));
    await runInDurableObject(env.Session.getByName(first.id), async (_, state) => {
      expect(openLog(state.storage.sql).ownerKeys()).toEqual([]);
      expect(await openWorkspace(state.storage).fs.readFile(ROOT + "/notes/plan.txt", "utf8")).toBe(
        "scheduled",
      );
    });
    const desk: DeskView = await (await SELF.fetch(ORIGIN + "/api/desk")).json();
    expect(desk.briefs).toEqual([]);
    const cards = (await feed()).cards.filter((card) => card.rule === id);
    expect(cards).toMatchObject([
      {
        id: first.id,
        kind: "task",
        app: "raiden",
        title: "Finished · " + create.name,
        blocks: [{ kind: "summary", text: first.detail }],
        draft: "",
        args: "",
        session: first.id,
        cta: "Open Thread",
      },
    ]);
    expect(cards[0]).not.toHaveProperty("source");
    await fire(id, 4000);
    const next = await finished(id, "completed");
    expect(next.runs).toHaveLength(2);
    expect(next.runs[0]?.source).not.toBe(first.id);
  });
  it("lets the Captain run and inspect a task, deduplicates retries and survives scheduler eviction", async () => {
    await seed();
    const { id, revision } = ruleOf(await command({ ...task, target: "build" }));
    const request = { action: "run", id, revision } as const;
    const first = await home().automation("release", request, "manual");
    expect.assert(!("error" in first) && first.receipt !== null);
    const result = await finished(id, "completed");
    await evictDurableObject(env.Session.getByName(first.receipt));
    await expect(
      runInDurableObject(home(), async (_, state) => {
        await state.storage.sync();
        state.abort("scheduler restarted");
      }),
    ).rejects.toThrow("scheduler restarted");
    const replay = await home().automation("release", request, "manual");
    expect(replay).toMatchObject({ receipt: first.receipt, runs: result.runs });
    expect(await home().automation("release", { action: "inspect", id }, null)).toMatchObject({
      runs: [{ source: first.receipt, status: "completed" }],
    });
  });
  it("clones the target project and runs a shell command that produces a reviewable diff", async () => {
    await seed();
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', 'scripted', 'active', 0)",
      );
      state.storage.sql.exec("UPDATE sessions SET repo='scripted/scheduled' WHERE id='release'");
    });

    const { id } = ruleOf(
      await command({
        ...task,
        prompt: 'call container {"command":"grep seeded README.md && echo scheduled >> README.md"}',
      }),
    );

    await fire(id);
    const run = (await finished(id, "completed")).runs[0];
    expect.assert(run?.source !== undefined);
    const response = await SELF.fetch(ORIGIN + "/api/sessions/" + run.source + "/changes");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("+scheduled");
  });

  it("records clone failure without running a command and pauses after three failed tasks", async () => {
    await seed();
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("UPDATE sessions SET repo='elsewhere/missing' WHERE id='release'");
    });
    const { id, revision } = ruleOf(await command(task));

    for (let i = 0; i < 3; i++) {
      await command({ action: "run", id, revision });
      const result = await finished(id, "failed");
      expect(result.runs[0]?.detail).toContain("Repository not found");
      expect(ruleOf(result).failures).toBe(i + 1);
    }

    const view = await command({ action: "inspect", id });
    expect(ruleOf(view).next).toBeNull();
    const desk: DeskView = await (await SELF.fetch(ORIGIN + "/api/desk")).json();
    expect(desk.briefs).toHaveLength(3);
  });
  it("cancels an in-flight tool run, keeps its receipt and suppresses late publication", async () => {
    await seed();

    const { id, revision } = ruleOf(
      await command({ ...task, prompt: "hold task-stop\n" + task.prompt }),
    );

    const { receipt } = await command({ action: "run", id, revision });
    expect.assert(receipt !== null);

    try {
      await vi.waitFor(
        async () => {
          const view = await command({ action: "inspect", id });
          expect(view.runs[0]?.detail).toContain("Working");
        },
        { timeout: 2300 },
      );
      await command({ action: "cancel", id, revision, run: receipt });
      await vi.waitFor(async () => {
        await runInDurableObject(env.Session.getByName(receipt), (_, state) => {
          expect(state.storage.kv.get("task-stopped")).toBe(true);
        });
      });
    } finally {
      await runInDurableObject(env.Session.getByName(receipt), async () => {
        await fetch("https://model.raiden.test/release/task-stop", { method: "POST" });
      });
    }

    await vi.waitFor(
      async () => {
        await runInDurableObject(env.Session.getByName(receipt), async (_, state) => {
          expect(
            openLog(state.storage.sql)
              .recent()
              .some((event) => event.kind === "turn_ended"),
          ).toBe(true);
          const files = await openWorkspace(state.storage).fs.find(ROOT);
          expect(files.map((entry) => entry.path)).not.toContain(ROOT + "/notes/plan.txt");
        });
      },
      { timeout: 2300 },
    );
    expect((await finished(id, "cancelled")).runs[0]?.brief).toBeNull();
  });
});

describe("scheduled checks", () => {
  it("keeps wall time through DST, weekends and half-hour offsets", () => {
    const rule = { days: "weekdays", time: "09:00", zone: "America/New_York", weekday: 1 } as const;
    expect(nextCheck(rule, Date.parse("2026-03-06T14:00Z"))).toBe(Date.parse("2026-03-09T13:00Z"));
    expect(
      nextCheck({ ...rule, zone: "Asia/Kolkata", days: "weekly" }, Date.parse("2026-03-06T14:00Z")),
    ).toBe(Date.parse("2026-03-09T03:30Z"));
    expect(nextCheck({ ...rule, zone: "Invalid/Zone" }, 0)).toBeNull();
  });
  it("calls the saved provider, posts one check card, and preserves the receipt across retries and edits", async () => {
    await seed();
    const rule = ruleOf(await command(create, "create"));
    expect(ruleOf(await command(create, "create"))).toEqual(rule);
    const clash = await send({ ...create, name: "different" }, "create");
    expect(clash.status).toBe(409);
    await clash.text();
    const { id, revision } = rule;
    const request = { action: "run", id, revision } as const;
    const { receipt } = await command(request, "run");
    const data = await finished(id, "posted");
    expect(data.runs[0]).toMatchObject({
      id: receipt,
      choice: { effort: "high" },
      actual: create.model,
      brief: null,
    });
    const desk: DeskView = await (await SELF.fetch(ORIGIN + "/api/desk")).json();
    expect(desk.briefs).toEqual([]);
    const cards = (await feed()).cards.filter((card) => card.rule === id);
    expect(cards).toMatchObject([
      {
        id: receipt,
        kind: "check",
        app: "raiden",
        draft: "",
        args: "",
        cta: "Mark done",
      },
    ]);
    expect(cards[0]).not.toHaveProperty("source");
    expect(cards[0]?.blocks.length).toBeGreaterThan(0);
    const replay = await command(request, "run");
    expect(replay.runs).toEqual(data.runs);
    expect(ruleOf(replay).next).toBe(rule.next);
    await command(request, "check-again");
    const repeat = await finished(id, "quiet");
    expect(repeat.runs[0]).toMatchObject({
      detail: "Already covered on Desk.",
      brief: null,
    });
    expect((await feed()).cards.filter((card) => card.rule === id)).toEqual(cards);
    await fire(id);
    const unchanged = await finished(id, "quiet");
    expect(unchanged.runs[0]).toMatchObject({
      actual: null,
      trigger: "scheduled",
      detail: "No change since the last check.",
    });

    const edited = await command({
      action: "edit",
      id,
      revision,
      effort: "low",
      prompt: "quiet-check",
    });

    expect(edited.runs[1]?.choice.effort).toBe("high");
    expect((await send(request)).status).toBe(409);
    await fire(id);
    expect((await finished(id, "quiet")).runs[0]).toMatchObject({
      choice: { effort: "low" },
      actual: create.model,
    });
  });
  it("shows the check its last five findings without treating its own post as a change", async () => {
    await seed();
    const { id, revision } = ruleOf(await command(create));
    const spy = vi.spyOn(globalThis, "fetch");

    const requests = async () => {
      const sent = spy.mock.calls
        .map(([input, init]) => new Request(input, init))
        .filter(({ url }) => url.includes("/openai/v1/chat/completions"));

      return Promise.all(sent.map(async (request) => request.text()));
    };

    let asked: ReadonlyArray<string> = [];

    try {
      await fire(id);
      await finished(id, "posted");
      const [first, ...others] = await requests();
      expect(others).toEqual([]);
      expect(first).toContain("Facts: ");
      expect(first).not.toContain("Recent findings: ");

      await fire(id, 2000);
      expect((await finished(id, "quiet")).runs[0]).toMatchObject({
        actual: null,
        detail: "No change since the last check.",
      });
      expect(await requests()).toHaveLength(1);

      await runInDurableObject(home(), (_, state) => {
        const { sql } = state.storage;
        const run = sql.exec("SELECT data FROM automation_runs WHERE slot IS NOT NULL LIMIT 1");
        const data = String(run.one().data);

        for (const [index, card] of [
          "done",
          "done",
          "missing",
          "open",
          "stale",
          "done",
        ].entries()) {
          const run = `past-${index}`;
          sql.exec(
            "INSERT INTO automation_runs(id,rule,target,started,data) VALUES(?,?,'release',0,json_set(?,'$.id',?,'$.finished',?,'$.detail',?))",
            run,
            id,
            data,
            run,
            Date.UTC(2026, 0, index + 1),
            `Finding ${index}\n${"x".repeat(3600)}END`,
          );

          if (card !== "missing") {
            sql.exec(
              "INSERT INTO feed_cards(id,rule,version,data,state) SELECT ?,rule,1,json_set(data,'$.id',?,'$.status',?),? FROM feed_cards WHERE rule=? LIMIT 1",
              run,
              run,
              card,
              card,
              id,
            );
          }
        }
      });
      await command({ action: "run", id, revision });
      await finished(id, "posted");
      asked = await requests();
    } finally {
      spy.mockRestore();
    }

    expect(asked).toHaveLength(2);
    const [, sent = ""] = asked;
    const [facts = "", recent = ""] = sent.split("Recent findings: ");
    expect(facts).not.toContain("Finding ");
    expect(recent.match(/Finding \d/gu)).toEqual([5, 4, 3, 2, 1].map((n) => `Finding ${n}`));
    expect(recent.match(/2026-01-0\d/gu)).toEqual([6, 5, 4, 3, 2].map((n) => `2026-01-0${n}`));
    expect(recent.match(/open|closed/gu)).toEqual(["closed", "closed", "open", "closed", "closed"]);
    expect(recent).not.toContain("END");
    expect(recent.length).toBeLessThan(5 * 850);
    expect(sent).toContain("report the recurrence");
  });
  it("keeps the schedule and receipt after Home eviction", async () => {
    const stub = env.Home.getByName("evicted-checks");
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions(id,repo,prompt,rev,ui,updated,kind) VALUES('release','','Check release',0,?,0,'captain')",
        JSON.stringify(Ui.cases.ready.make({ screening: "pending" })),
      );
    });

    const saved = await stub.automation(
      null,
      { ...create, model: "cloudflare/@cf/openai/gpt-oss-20b" },
      "save",
    );

    if ("error" in saved) {
      throw new Error(saved.error);
    }

    const { id, revision } = ruleOf(saved);
    const args = { action: "run", id, revision } as const;
    const first = await stub.automation(null, args, "run");
    await evictDurableObject(stub);
    const replay = await env.Home.getByName("evicted-checks").automation(null, args, "run");
    expect.assert(!("error" in first));
    expect(replay).toMatchObject({
      receipt: first.receipt,
      runs: [{ id: first.receipt, status: "skipped" }],
      entries: [{ rule: ruleOf(saved) }],
    });
  });
  it("lets a live Captain create a check on a different model through the registered tool", async () => {
    await seed();
    const args = { ...create, target: "captain-check", prompt: "quiet-check" };

    const response = await SELF.fetch(ORIGIN + "/api/sessions", {
      method: "POST",
      headers: { "idempotency-key": "captain-check" },
      body: JSON.stringify({
        id: "captain-check",
        kind: "captain",
        title: "Release",
        model: { provider: "bedrock", model: "global.anthropic.claude-sonnet-5" },
        text: "call automation " + JSON.stringify(args),
      }),
    });

    expect(response.status, await response.text()).toBe(202);
    await vi.waitFor(
      async () => {
        const view = await command({ action: "list" });
        expect(view.entries[0]?.rule).toMatchObject({
          target: "captain-check",
          creator: "captain-check",
          choice: { provider: "bedrock", model: "openai.gpt-oss-20b-1:0", effort: "high" },
        });
      },
      { timeout: 3500 },
    );
  });
  it("prevents overlap and late delivery after a cancellation", async () => {
    await seed();
    const { id, revision, next } = ruleOf(await command({ ...create, prompt: "hold-check" }));
    const request = { action: "run", id, revision } as const;
    const { receipt } = await command(request);
    expect.assert(receipt !== null);

    try {
      const overlap = await command(request);
      expect(overlap.runs[0]).toMatchObject({
        status: "skipped",
        detail: "Another automation is running for this target.",
      });
      const stopped = await command({ action: "cancel", id, revision, run: receipt });
      expect(stopped.runs[1]?.status).toBe("cancelled");
      expect(ruleOf(stopped).next).toBe(next);
    } finally {
      await runInDurableObject(env.Session.getByName("release"), async () => {
        await fetch("https://model.raiden.test/release/hold-check", { method: "POST" });
      });
    }

    const one = await command({ action: "inspect", id, run: receipt });
    expect(one.runs).toHaveLength(1);
    expect(one.runs[0]).toMatchObject({ status: "cancelled", brief: null });
  });
  it("pauses after three failed checks and links the one warning", async () => {
    await seed();
    const { id, revision } = ruleOf(await command(create));
    const drop = await SELF.fetch(ORIGIN + "/api/models/keys/bedrock", { method: "DELETE" });
    expect(drop.status).toBe(200);

    for (let i = 0; i < 3; i++) {
      await command({ action: "run", id, revision });
    }

    const failed = await finished(id, "failed");
    expect(ruleOf(failed)).toMatchObject({ failures: 3, next: null });
    expect(failed.runs.map((r) => r.actual)).toEqual([null, null, null]);
    expect(failed.runs.filter((r) => r.brief)).toHaveLength(1);
    expect((await send({ action: "resume", id, revision })).status).toBe(409);
  });
  it("expires a lost claim without dispatching another call", async () => {
    await seed();
    const { id, revision } = ruleOf(await command(create));
    await home().publish("release", { rev: 1, ui: Ui.cases.ready.make({ screening: "pending" }) });
    const args = { action: "run", id, revision } as const;
    const { receipt } = await command(args, "interrupted");
    expect.assert(receipt !== null);
    await runInDurableObject(home(), async (instance, state) => {
      state.storage.sql.exec(
        "UPDATE automation_runs SET deadline=1,data=json_set(data,'$.status','running','$.finished',NULL) WHERE id=?",
        receipt,
      );
      await instance.alarm();
    });
    const replay = await command(args, "interrupted");
    expect(replay.runs).toMatchObject([{ id: receipt, status: "unknown", actual: null }]);
  });
  it("enforces the calling Captain, Thread, owner-only rules and model constraints", async () => {
    await seed();
    const created = await home().automation("release", { ...create, target: "build" }, "call-1");

    if ("error" in created) {
      throw new Error(created.error);
    }

    const { id, revision, creator } = ruleOf(created);
    expect(creator).toBe("release");
    expect(await home().automation("build", { action: "inspect", id }, null)).toMatchObject({
      selected: id,
    });

    for (const actor of ["other", "worker"]) {
      expect(await home().automation(actor, { action: "inspect", id }, null)).toHaveProperty(
        "error",
      );
      expect(
        await home().automation(actor, { action: "pause", id, revision }, "attempt"),
      ).toHaveProperty("error");
    }

    expect(await home().automation("build", create, "attempt")).toHaveProperty("error");
    await command({ action: "edit", id, revision, private: true });
    expect(await home().automation("release", { action: "list" }, null)).toMatchObject({
      entries: [],
    });
    expect(await home().automation("build", { action: "inspect", id }, null)).toHaveProperty(
      "error",
    );
    expect((await send({ ...create, effort: "max" })).status).toBe(409);
    expect((await send({ ...create, model: "missing/model" })).status).toBe(409);
    expect((await send({ ...create, zone: "Missing/Time" })).status).toBe(409);
  });
  it("shares the alarm with login and persists skips and paged history without waking a waiting target", async () => {
    await seed();

    const poll = await runInDurableObject(home(), (_, state) => {
      const vault = openVault(state.storage.sql);
      vault.wait(
        { deviceAuthId: "pending", userCode: "test", intervalMs: 30_000 },
        Date.now() + 60_000,
      );

      return vault.pending()?.poll_at;
    });

    const { id, revision, next } = ruleOf(await command(create));
    const alarm = () => runInDurableObject(home(), async (_, state) => state.storage.getAlarm());
    expect(await alarm()).toBe(Math.min(poll ?? Infinity, next ?? Infinity));
    await SELF.fetch(ORIGIN + "/api/models/chatgpt", { method: "DELETE" });
    expect(await alarm()).toBe(next);
    await fire(id, 700_000);
    expect((await finished(id, "skipped")).runs[0]?.detail).toContain("ten-minute");
    await home().publish("release", { rev: 1, ui: Ui.cases.ready.make({ screening: "pending" }) });

    for (let i = 0; i < 20; i++) {
      await command({ action: "run", id, revision });
    }

    const recent = await finished(id, "skipped");
    expect(recent.runs).toHaveLength(20);
    expect(recent.runs[0]?.detail).toContain("waiting");
    expect(
      (await command({ action: "inspect", id, before: recent.before ?? 0 })).runs,
    ).toHaveLength(1);
    const paused = ruleOf(await command({ action: "pause", id, revision }));
    expect(await alarm()).toBeNull();
    expect((await send({ action: "run", id, revision: paused.revision })).status).toBe(409);
    const resumed = ruleOf(await command({ action: "resume", id, revision: paused.revision }));
    expect(await alarm()).toBe(resumed.next);
    await command({ action: "delete", id, revision: resumed.revision });
    expect((await command({ action: "list" })).entries).toEqual([]);
  });
});

const holdRun = (id: string, deadline: number | null) =>
  runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec("UPDATE automation_runs SET deadline=? WHERE rule=?", deadline, id);
  });

const addQuiet = async (name: string) =>
  ruleOf(await command({ ...create, name, prompt: "quiet-check" }));

const fallDue = (ids: ReadonlyArray<string>, at: number) =>
  runInDurableObject(home(), async (instance, state) => {
    for (const id of ids) {
      state.storage.sql.exec(
        "UPDATE automations SET due=?,data=json_set(data,'$.next',?) WHERE id=?",
        at,
        at,
        id,
      );
    }

    await instance.alarm();
  });

const wakeRule = (id: string, slot?: number) =>
  runInDurableObject(home(), async (instance, state) => {
    state.storage.sql.exec(
      "UPDATE automations SET due=?,data=json_set(data,'$.next',coalesce(?,json_extract(data,'$.next'))) WHERE id=? AND due IS NOT NULL",
      Date.now(),
      slot ?? null,
      id,
    );
    await instance.alarm();
  });

const timing = (id: string) =>
  runInDurableObject(home(), async (_, state) => ({
    ...state.storage.sql
      .exec<{ due: number | null; next: number | null }>(
        "SELECT due,json_extract(data,'$.next') AS next FROM automations WHERE id=?",
        id,
      )
      .one(),
    alarm: await state.storage.getAlarm(),
  }));

const runsOf = async (id: string) => (await command({ action: "inspect", id })).runs;

const expectWaiting = async (id: string, slot: number) => {
  const { due, next, alarm } = await timing(id);
  expect(await runsOf(id)).toEqual([]);
  expect(next).toBe(slot);
  expect(due).toBeGreaterThan(Date.now() + 10_000);
  expect(due).toBeLessThanOrEqual(Date.now() + 15_000);
  expect(alarm).toBeLessThanOrEqual(due ?? 0);
  expect(alarm).toBeGreaterThan(Date.now());
};

const contend = async () => {
  await seed();
  const first = await addQuiet("First");
  const second = await addQuiet("Second");
  const slot = Date.now() - 250;
  await fallDue([first.id, second.id], slot);
  await finished(first.id, "quiet");
  await holdRun(first.id, Date.now() + 180_000);
  await expectWaiting(second.id, slot);

  return { first, second, slot };
};

describe("shared targets", () => {
  it("runs the second of two rules due together after the first", async () => {
    const { first, second, slot } = await contend();

    await wakeRule(second.id);
    await expectWaiting(second.id, slot);
    await holdRun(first.id, null);
    await wakeRule(second.id);
    expect((await finished(second.id, "quiet")).runs).toMatchObject([
      { trigger: "scheduled", due: slot },
    ]);
    const { due, next } = await timing(second.id);
    expect(next).toBe(second.next);
    expect(due).toBe(next);
  });
  it("runs three rules due together one at a time and each slot once", async () => {
    await seed();
    const first = await addQuiet("First");
    const second = await addQuiet("Second");
    const third = await addQuiet("Third");
    const ids = [first.id, second.id, third.id];
    const slot = Date.now() - 250;
    await fallDue(ids, slot);

    for (const _ of ids) {
      for (const id of ids) {
        if ((await runsOf(id)).length) {
          await finished(id, "quiet");
        }
      }

      await runInDurableObject(home(), async (instance, state) => {
        state.storage.sql.exec("UPDATE automations SET due=? WHERE due<?", Date.now(), first.next);
        await instance.alarm();
      });
    }

    const all = [];

    for (const id of ids) {
      const { runs: mine } = await finished(id, "quiet");
      expect(mine).toMatchObject([{ due: slot }]);
      all.push(...mine);
    }

    all.sort((a, b) => a.started - b.started);

    for (const [i, run] of all.entries()) {
      expect(run.started).toBeGreaterThanOrEqual(all[i - 1]?.finished ?? 0);
    }
  });
  it("skips a waiting slot once when the first run outlasts ten minutes", async () => {
    const { second } = await contend();

    await wakeRule(second.id, Date.now() - 590_000);
    expect(await runsOf(second.id)).toEqual([]);
    await wakeRule(second.id, Date.now() - 601_000);
    await runInDurableObject(home(), (instance) => instance.alarm());
    expect(await runsOf(second.id)).toMatchObject([
      {
        status: "skipped",
        detail: "Another automation kept this target busy for the ten-minute window.",
      },
    ]);
    expect(await timing(second.id)).toMatchObject({ due: second.next, next: second.next });
  });
  it("keeps a waiting slot across a Home restart", async () => {
    const { first, second, slot } = await contend();
    await expect(
      runInDurableObject(home(), async (_, state) => {
        await state.storage.sync();
        state.abort("scheduler restarted");
      }),
    ).rejects.toThrow("scheduler restarted");
    await expectWaiting(second.id, slot);
    await holdRun(first.id, 1);
    await wakeRule(second.id);
    expect((await runsOf(first.id))[0]?.status).toBe("unknown");
    expect((await finished(second.id, "quiet")).runs).toMatchObject([{ due: slot }]);
  });
  it("keeps the waiting slot when an edit leaves its time alone and drops it otherwise", async () => {
    const { first, second, slot } = await contend();

    const renamed = ruleOf(
      await command({ action: "edit", id: second.id, revision: 1, name: "Renamed" }),
    );

    expect(renamed.next).toBe(slot);
    await wakeRule(second.id);
    await expectWaiting(second.id, slot);

    const time = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(11, 16);

    const moved = ruleOf(
      await command({ action: "edit", id: second.id, revision: renamed.revision, time }),
    );

    expect(moved.next).toBeGreaterThan(Date.now());
    await holdRun(first.id, null);
    await runInDurableObject(home(), (instance) => instance.alarm());
    expect(await runsOf(second.id)).toEqual([]);
    expect(await timing(second.id)).toMatchObject({ due: moved.next, next: moved.next });
  });
  it("blames the busy target when a rule edited while waiting is skipped", async () => {
    const { second, slot } = await contend();
    await command({ action: "edit", id: second.id, revision: 1, name: "Renamed" });
    await expectWaiting(second.id, slot);
    await runInDurableObject(home(), async (instance, state) => {
      state.storage.sql.exec(
        "UPDATE automations SET due=due-601000,data=json_set(data,'$.next',json_extract(data,'$.next')-601000) WHERE id=?",
        second.id,
      );
      await instance.alarm();
    });
    expect(await runsOf(second.id)).toMatchObject([
      {
        status: "skipped",
        detail: "Another automation kept this target busy for the ten-minute window.",
      },
    ]);
  });
  it("drops the waiting slot on pause and delete, and leaves it alone on Run now", async () => {
    const { first, second, slot } = await contend();
    const third = await addQuiet("Third");
    await fallDue([third.id], slot);
    await expectWaiting(third.id, slot);
    const { id } = second;
    const ran = await command({ action: "run", id, revision: 1 });
    expect(ran.runs).toMatchObject([
      {
        trigger: "manual",
        status: "skipped",
        detail: "Another automation is running for this target.",
      },
    ]);
    expect(await timing(id)).toMatchObject({ next: slot });
    const paused = ruleOf(await command({ action: "pause", id, revision: 1 }));
    await command({ action: "delete", id: third.id, revision: 1 });
    await holdRun(first.id, null);
    await runInDurableObject(home(), (instance) => instance.alarm());
    expect(await timing(id)).toEqual({ due: null, next: null, alarm: first.next });
    const resumed = ruleOf(await command({ action: "resume", id, revision: paused.revision }));
    expect(resumed.next).toBe(second.next);
    expect(await runsOf(id)).toHaveLength(1);
  });
});

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const minutesAgo = (count: number) => (Math.floor(Date.now() / MINUTE) - count) * MINUTE;

const returns = (at: number) =>
  "Capacity returns at " +
  new Date(at + DAY).toISOString().slice(0, 16).replace("T", " ") +
  " UTC.";

const used = async (rows: ReadonlyArray<readonly [id: string, at: number, tokens: number]>) =>
  runInDurableObject(home(), (_, state) => {
    for (const row of rows) {
      state.storage.sql.exec("INSERT INTO automation_calls(id,at,tokens) VALUES(?,?,?)", ...row);
    }
  });

const charged = async (id: string) =>
  runInDurableObject(home(), (_, state) =>
    state.storage.sql
      .exec("SELECT tokens FROM automation_calls WHERE id=?", id)
      .toArray()
      .map((row) => row.tokens),
  );

const runNow = async (args: AutomationArgs = create) => {
  const { id, revision } = ruleOf(await command(args));
  const { receipt } = await command({ action: "run", id, revision });
  expect.assert(receipt !== null);

  return { id, revision, receipt };
};

const clear = async () =>
  runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec("DELETE FROM automation_calls");
  });

describe("daily limit", () => {
  beforeEach(async () => {
    await seed();
    await clear();

    return clear;
  });

  it("runs under the token limit and records what the check used, even when its answer is invalid", async () => {
    await used([["earlier", minutesAgo(60), DAY_TOKENS - 1]]);
    const { id, receipt } = await runNow({ ...create, model: task.model });
    const run = (await finished(id, "failed")).runs[0];
    expect(run?.spend?.tokens).toBeGreaterThan(0);
    expect(await charged(receipt)).toEqual([run?.spend?.tokens]);
  });

  it.each([DAY_TOKENS, DAY_TOKENS + 1])(
    "skips a scheduled run and Run now at %i tokens and says when capacity returns",
    async (tokens) => {
      const at = minutesAgo(60);
      await used([["earlier", at, tokens]]);
      const detail = `Daily automation limit reached (60,000,000 tokens in 24 hours). ${returns(at)}`;
      const { id, receipt } = await runNow();
      expect((await finished(id, "skipped")).runs[0]).toMatchObject({ trigger: "manual", detail });
      await fire(id);
      const { runs } = await finished(id, "skipped");
      expect(runs).toHaveLength(2);
      expect(runs[0]).toMatchObject({ trigger: "scheduled", detail });
      expect(await charged(receipt)).toEqual([]);
    },
  );

  it("names the run whose expiry frees capacity and forgets runs older than a day", async () => {
    const large = minutesAgo(20 * 60);
    await used([
      ["expired", minutesAgo(1440), DAY_TOKENS],
      ["large", large, DAY_TOKENS],
      ["small", minutesAgo(60), 5],
    ]);
    const { id, revision } = await runNow();
    expect((await finished(id, "skipped")).runs[0]?.detail).toContain(returns(large));
    expect(await charged("expired")).toEqual([]);

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "UPDATE automation_calls SET at=at-? WHERE id='large'",
        4 * 60 * MINUTE,
      );
    });
    await command({ action: "run", id, revision });
    await finished(id, "posted");
  });

  it("adds the column to an old table and still counts its rows as runs", async () => {
    const at = minutesAgo(60);
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("ALTER TABLE automation_calls DROP COLUMN tokens");

      for (let i = 0; i < 99; i++) {
        state.storage.sql.exec("INSERT INTO automation_calls(id,at) VALUES(?,?)", "old-" + i, at);
      }
    });
    await expect(
      runInDurableObject(home(), async (_, state) => {
        await state.storage.sync();
        state.abort("Home restarted");
      }),
    ).rejects.toThrow("Home restarted");
    const { id, revision } = await runNow();
    await finished(id, "posted");
    expect(await charged("old-0")).toEqual([null]);
    await command({ action: "run", id, revision });
    expect((await finished(id, "skipped")).runs[0]?.detail).toBe(
      `Daily automation limit reached (100 runs in 24 hours). ${returns(at)}`,
    );
  });

  it("counts a task's updated spend once and stops the task over its own limit", async () => {
    const { id, receipt } = await runNow({ ...task, prompt: "hold task-limit\n" + task.prompt });
    const model = task.model;
    const ui = Ui.cases.running_turn.make({});

    const spent = async (rev: number, tokens: number) =>
      home().publish(
        receipt,
        { rev, ui },
        undefined,
        { tokens, dollars: 1, estimated: true },
        model,
      );

    try {
      await vi.waitFor(
        async () => {
          const view = await command({ action: "inspect", id });
          expect(view.runs[0]?.detail).toContain("Working");
        },
        { timeout: 2300 },
      );
      await spent(1000, 400);
      await spent(1001, TASK_TOKENS);
      expect((await command({ action: "inspect", id })).runs[0]?.status).toBe("running");
      expect(await charged(receipt)).toEqual([TASK_TOKENS]);
      await spent(1002, TASK_TOKENS + 1);
      const run = (await finished(id, "failed")).runs[0];
      expect(run).toMatchObject({
        detail: "Stopped after 20,000,001 tokens. One task may use 20,000,000.",
        spend: { tokens: TASK_TOKENS + 1 },
      });
      expect(await charged(receipt)).toEqual([TASK_TOKENS + 1]);
      await vi.waitFor(async () => {
        await runInDurableObject(env.Session.getByName(receipt), (_, state) => {
          expect(state.storage.kv.get("task-stopped")).toBe(true);
        });
      });
    } finally {
      await runInDurableObject(env.Session.getByName(receipt), async () => {
        await fetch("https://model.raiden.test/release/task-limit", { method: "POST" });
      });
    }
  });
});
