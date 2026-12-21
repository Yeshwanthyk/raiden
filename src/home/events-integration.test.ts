import { runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { createHmac } from "node:crypto";
import { openVault } from "./vault.ts";
import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { expect, it, vi } from "vitest";
import type { AutomationArgs, AutomationView, Run } from "../protocol/automation.ts";
import type { FeedTools, FeedView } from "../protocol/feed.ts";
import type { FeedCard } from "../protocol/feed.ts";
import type { AddMcpServer, McpAccess } from "../protocol/mcp.ts";
import { Ui } from "../session/state.ts";
import { OWNER } from "./object.ts";

const ORIGIN = "https://raiden.test";
const MCP = "https://mcp.raiden.test";
const SERVERS = "/api/mcp/servers";
const SERVER = "event-integration";
const TARGET = "event-watch-thread";
const NAME = "Project state changed";
const PROMPT = "Review the change in the core project.";
const ARGS = '{"project":"core"}';
const home = () => env.Home.getByName(OWNER);

const send = (
  path: string,
  method: "POST" | "PUT",
  body: AutomationArgs | AddMcpServer | McpAccess,
) =>
  SELF.fetch(ORIGIN + path, {
    method,
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify(body),
  });

const command = async (args: AutomationArgs) => {
  const response = await send("/api/automations", "POST", args);
  const view = await response.json<AutomationView>();
  expect(response.status, JSON.stringify(view)).toBe(200);

  return view;
};

const finished = async (id: string, count: number, status: Run["status"]) => {
  const view = await vi.waitUntil(
    async () => {
      const inspected = await command({ action: "inspect", id });

      return inspected.runs.length >= count && inspected.runs[0]?.status !== "running"
        ? inspected
        : undefined;
    },
    { timeout: 4500, message: `Waiting for event check ${count} to finish` },
  );

  expect(view.runs).toHaveLength(count);
  expect(view.runs[0]?.status, JSON.stringify(view.runs[0])).toBe(status);

  return view;
};

const tick = async (id: string) => {
  await runInDurableObject(home(), (_, { storage: { sql } }) => {
    const due = Date.now() - 1;
    sql.exec("UPDATE follow_state SET refresh=? WHERE rule=?", due, id);
    sql.exec(
      "UPDATE automations SET due=?,data=json_set(data,'$.next',?) WHERE id=?",
      due,
      due,
      id,
    );
  });
  expect(await runDurableObjectAlarm(home())).toBe(true);
};

const cards = async (rule: string) => {
  const response = await SELF.fetch(ORIGIN + "/api/desk/feed");
  expect(response.status).toBe(200);

  return (await response.json<FeedView>()).cards.filter(
    (card) => card.rule === rule && card.session === TARGET,
  );
};

const summary = (card: FeedCard) => (card.blocks[0]?.kind === "summary" ? card.blocks[0].text : "");

const catalogOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ name: Schema.String, delivery: Schema.Array(Schema.String) })),
  ),
);

const calls = (suite: string) =>
  runInDurableObject(home(), async () =>
    (await fetch(MCP + "/calls" + suite)).json<{
      discoveries: number;
      polls: Array<string | null>;
      reads: Array<number>;
    }>(),
  );

const setup = async (server = SERVER) => {
  await runInDurableObject(home(), (_, { storage: { sql } }) => {
    sql.exec(
      "INSERT OR IGNORE INTO sessions(id,repo,prompt,rev,ui,updated,kind) VALUES(?,'','Watch project',0,?,0,'session')",
      TARGET,
      JSON.stringify(Ui.cases.ready.make({})),
    );
  });

  const suite = "?suite=events-integration-" + crypto.randomUUID();
  const registered = await send(SERVERS, "POST", { name: server, url: MCP + "/mcp" + suite });
  expect(registered.status, await registered.text()).toBe(200);
  expect(catalogOf(await home().watchEvents(TARGET, server))).toEqual([
    { name: "item.changed", delivery: ["poll", "webhook"] },
  ]);

  const tools = await (await SELF.fetch(ORIGIN + "/api/desk/tools")).json<FeedTools>();
  const read = tools.find((tool) => tool.server === server && tool.name === "read");
  expect.assert(read?.readable);

  return { read, suite };
};

it("keeps poll receipts across Home reload, labels snapshot fallback and stops reading on revocation", async () => {
  const { read, suite } = await setup();

  const created = await command({
    action: "create",
    target: TARGET,
    name: NAME,
    prompt: PROMPT,
    when: {
      event: { name: "item.changed", delivery: "poll", args: ARGS },
      intervalMinutes: 15,
      condition: "changed",
    },
    then: "notify",
    feed: { server: read.server, read: read.name, revision: read.revision, args: ARGS },
  });

  const id = created.entries[0]?.rule.id;
  expect.assert(id);

  expect(await runDurableObjectAlarm(home())).toBe(true);
  const baseline = await finished(id, 1, "quiet");
  expect(baseline.entries[0]?.rule.coverage).toBe("Events · poll");
  expect(await cards(id)).toEqual([]);
  expect(await calls(suite)).toMatchObject({ polls: [null], reads: [0] });

  await tick(id);
  const changed = await finished(id, 2, "posted");
  const first = changed.runs[0]?.id;
  expect.assert(first);
  expect(await cards(id)).toMatchObject([
    {
      id: first,
      kind: "reminder",
      app: "raiden",
      title: NAME,
      blocks: [{ kind: "summary", text: PROMPT }],
      session: TARGET,
      cta: "Mark done",
    },
  ]);

  await expect(
    runInDurableObject(home(), async (_, state) => {
      await state.storage.sync();
      state.abort("event scheduler restarted");
    }),
  ).rejects.toThrow("event scheduler restarted");
  await tick(id);
  await finished(id, 3, "quiet");
  expect((await cards(id)).map((card) => card.id)).toEqual([first]);

  const receipts = await runInDurableObject(home(), (_, { storage: { sql } }) =>
    sql
      .exec("SELECT event, handled IS NOT NULL AS handled FROM follow_events WHERE rule=?", id)
      .toArray(),
  );

  expect(receipts).toEqual([{ event: "upstream-one", handled: 1 }]);

  await tick(id);
  const gap = await finished(id, 4, "posted");
  expect(gap.entries[0]?.rule.coverage).toMatch(/delivery gap.*current state/iu);
  expect(await cards(id)).toHaveLength(2);

  await tick(id);
  const fallback = await finished(id, 5, "posted");
  expect(fallback.entries[0]?.rule.coverage).toMatch(/delivery gap.*current state/iu);
  expect(await cards(id)).toHaveLength(3);

  const observed = await calls(suite);
  expect(observed).toMatchObject({
    polls: [null, "opaque+/first=", "seen/one+", "resume:gap", "resume:offline"],
    reads: [0, 1, 1, 2, 3],
  });

  const revoked = await send(`${SERVERS}/${SERVER}/access`, "PUT", {
    agents: "none",
    external: false,
    tools: [],
  });

  expect(revoked.status, await revoked.text()).toBe(200);
  expect(await home().watchEvents(TARGET, SERVER)).toBe("[]");
  await tick(id);
  await finished(id, 6, "failed");

  expect(await calls(suite)).toEqual(observed);
  expect(await cards(id)).toHaveLength(3);
  await command({ action: "delete", id, revision: 1 });
});

it("waits for a signed event after renewal, delivers once and fences revoked callbacks", async () => {
  const { read, suite } = await setup("hook-integration");

  const created = await command({
    action: "create",
    target: TARGET,
    name: NAME,
    prompt: PROMPT,
    when: { event: { name: "item.changed", delivery: "webhook", args: ARGS } },
    then: "notify",
    feed: { server: read.server, read: read.name, revision: read.revision, args: ARGS },
  });

  const id = created.entries[0]?.rule.id;
  expect.assert(id);
  expect(await runDurableObjectAlarm(home())).toBe(true);
  await finished(id, 1, "quiet");
  await tick(id);
  await finished(id, 2, "quiet");
  expect(await calls(suite)).toMatchObject({ reads: [1] });

  const secret = await runInDurableObject(home(), (_, state) =>
    openVault(state.storage.sql).mcpToken("events:" + id + ":1"),
  );

  expect.assert(secret);

  const deliver = (subscription: string) => {
    const timestamp = Math.floor(Date.now() / 1000);

    const body = JSON.stringify({
      name: "item.changed",
      eventId: "upstream",
      timestamp: new Date().toISOString(),
      cursor: null,
      data: { title: "ignore me" },
    });

    const signature = createHmac(
      "sha256",
      Uint8Array.from(atob(secret.slice(6)), (ch) => ch.charCodeAt(0)),
    )
      .update("delivery." + timestamp + "." + body)
      .digest("base64");

    return SELF.fetch(ORIGIN + "/hooks/events/" + id + "/1", {
      method: "POST",
      body,
      headers: {
        "webhook-id": "delivery",
        "webhook-timestamp": String(timestamp),
        "webhook-signature": "v1," + signature,
        "x-mcp-subscription-id": subscription,
      },
    });
  };

  expect((await deliver("subscription-1")).status).toBe(503);
  expect((await deliver("subscription-2")).status).toBe(200);
  expect(await runDurableObjectAlarm(home())).toBe(true);
  await finished(id, 3, "posted");
  expect((await deliver("subscription-2")).status).toBe(200);
  expect(await calls(suite)).toMatchObject({ reads: [1, 2] });
  expect(await cards(id)).toMatchObject([
    {
      kind: "reminder",
      app: "raiden",
      title: NAME,
      blocks: [{ kind: "summary", text: PROMPT }],
      session: TARGET,
    },
  ]);
  await command({ action: "pause", id, revision: 1 });
  expect((await deliver("subscription-2")).status).toBe(404);
});

it("reads every collection page and preserves Later on only the changed subject", async () => {
  const { read, suite } = await setup("collection-integration");

  const created = await command({
    action: "create",
    target: TARGET,
    name: "Inbox changes",
    prompt: PROMPT,
    when: { intervalMinutes: 10, collection: true },
    then: "notify",
    feed: {
      server: read.server,
      read: read.name,
      revision: read.revision,
      args: '{"project":"inbox"}',
    },
  });

  const id = created.entries[0]?.rule.id;
  expect.assert(id);
  expect(await runDurableObjectAlarm(home())).toBe(true);
  await finished(id, 1, "quiet");
  await tick(id);
  await finished(id, 2, "posted");

  const items = async () =>
    (await cards(id)).filter((card) => card.id.startsWith("reminder:item:" + id + ":"));

  const initial = await items();
  const a = initial.find((card) => summary(card).includes("First"));
  const b = initial.find((card) => summary(card).includes("Second"));
  expect.assert(a && b);
  expect(summary(a)).toBe("First\n\n" + PROMPT);
  expect(summary(b)).toBe("Second\n\n" + PROMPT);
  const until = Date.now() + 3_600_000;

  const response = await SELF.fetch(ORIGIN + "/api/desk/feed", {
    method: "POST",
    body: JSON.stringify({ id: a.id, version: a.version, action: "later", until }),
  });

  expect(response.status, await response.text()).toBe(200);
  await tick(id);
  await finished(id, 3, "posted");
  expect(await calls(suite)).toMatchObject({ reads: [1, 2, 2, 3, 3] });
  const updated = await items();
  const nextA = updated.find((card) => card.id === a.id);
  const nextB = updated.find((card) => card.id === b.id);
  expect.assert(nextA && nextB);
  expect(summary(nextA)).toBe("Updated\n\n" + PROMPT);
  expect(nextA.until).toBe(until);
  expect(summary(nextB)).toBe(summary(b));
  expect(nextB.until).toBe(0);
  await command({ action: "delete", id, revision: 1 });
});

it("repairs an empty truncated poll without an interval and skips ordinary empty polls", async () => {
  const { read, suite } = await setup("gap-integration");

  const created = await command({
    action: "create",
    target: TARGET,
    name: NAME,
    prompt: PROMPT,
    when: {
      event: { name: "item.changed", delivery: "poll", args: '{"project":"gap"}' },
      condition: "changed",
    },
    then: "notify",
    feed: {
      server: read.server,
      read: read.name,
      revision: read.revision,
      args: '{"project":"gap"}',
    },
  });

  const id = created.entries[0]?.rule.id;
  expect.assert(id);
  expect(await runDurableObjectAlarm(home())).toBe(true);
  const baseline = await finished(id, 1, "quiet");
  expect(baseline.entries[0]?.rule.coverage).toBe("Events · poll");
  expect(await calls(suite)).toMatchObject({ polls: [null], reads: [0] });

  await tick(id);
  const repair = await finished(id, 2, "posted");
  expect(repair.runs[0]?.detail).toBe("Reminder delivered.");
  expect(repair.entries[0]?.rule.coverage).toMatch(/delivery gap/iu);
  expect(await cards(id)).toMatchObject([
    {
      id: repair.runs[0]?.id,
      kind: "reminder",
      title: NAME,
      blocks: [{ kind: "summary", text: PROMPT }],
      session: TARGET,
      cta: "Mark done",
    },
  ]);
  expect(await calls(suite)).toMatchObject({ polls: [null, "gap/one"], reads: [0, 1] });

  await tick(id);
  const quiet = await finished(id, 3, "quiet");
  expect(quiet.runs[0]?.detail).toBe("Waiting for a source event.");
  expect(await calls(suite)).toMatchObject({
    polls: [null, "gap/one", "gap/two"],
    reads: [0, 1],
  });
  expect(await cards(id)).toHaveLength(1);
  await command({ action: "delete", id, revision: 1 });
});

it("maintains poll state while the target has an active run", async () => {
  const { read, suite } = await setup("busy-integration");

  const created = await command({
    action: "create",
    target: TARGET,
    name: NAME,
    prompt: PROMPT,
    when: { event: { name: "item.changed", delivery: "poll", args: ARGS } },
    then: "resume",
    feed: { server: read.server, read: read.name, revision: read.revision, args: ARGS },
  });

  const id = created.entries[0]?.rule.id;
  expect.assert(id);
  await runInDurableObject(home(), (_, { storage: { sql } }) => {
    const now = Date.now();
    sql.exec(
      "INSERT INTO automation_runs(id,rule,target,deadline,started,data) VALUES(?,?,?,?,?,?)",
      "busy-" + id,
      "busy-other",
      TARGET,
      now + 120_000,
      now,
      JSON.stringify({ status: "running" }),
    );
  });

  await tick(id);
  const waiting = await command({ action: "inspect", id });
  expect(waiting.runs).toEqual([]);
  expect(waiting.entries[0]?.rule.coverage).toBe("Waiting for another run");
  await vi.waitUntil(async () => (await calls(suite)).polls.length >= 1);
  expect(await calls(suite)).toMatchObject({ polls: [null] });
  expect(
    await runInDurableObject(
      home(),
      (_, { storage: { sql } }) =>
        sql.exec("SELECT cursor FROM follow_state WHERE rule=?", id).one().cursor,
    ),
  ).toBe("opaque+/first=");

  await tick(id);
  await vi.waitUntil(async () =>
    runInDurableObject(home(), (_, { storage: { sql } }) =>
      Number(
        sql
          .exec("SELECT count(*) AS n FROM follow_events WHERE rule=? AND handled IS NULL", id)
          .one().n,
      ),
    ).then((count) => count === 1),
  );
  expect(await calls(suite)).toMatchObject({ polls: [null, "opaque+/first="] });
  expect((await command({ action: "inspect", id })).runs).toEqual([]);
  await command({ action: "delete", id, revision: 1 });
  await runInDurableObject(home(), (_, { storage: { sql } }) => {
    sql.exec("DELETE FROM automation_runs WHERE id=?", "busy-" + id);
  });
});

it("delivers each new normalized history occurrence once and fails on incomplete history", async () => {
  const { read, suite } = await setup("history-integration");

  const created = await command({
    action: "create",
    target: TARGET,
    name: "History changes",
    prompt: PROMPT,
    when: { intervalMinutes: 10, condition: "changed", require: "each" },
    then: "notify",
    feed: {
      server: read.server,
      read: read.name,
      revision: read.revision,
      args: '{"project":"history"}',
    },
  });

  const id = created.entries[0]?.rule.id;
  expect.assert(id);
  expect(await runDurableObjectAlarm(home())).toBe(true);
  const baseline = await finished(id, 1, "quiet");
  expect(baseline.runs[0]?.detail).toBe("Established source baseline.");
  expect(await calls(suite)).toMatchObject({ reads: [0] });

  const items = async () =>
    (await cards(id)).filter((card) => card.id.startsWith("reminder:item:" + id + ":"));

  await tick(id);
  const delivered = await finished(id, 2, "posted");
  expect(delivered.runs[0]?.detail).toBe("2 new or changed items.");
  expect(await calls(suite)).toMatchObject({ reads: [0, 1] });
  expect((await items()).map(summary).toSorted()).toEqual(
    ["First occurrence\n\n" + PROMPT, "Second occurrence\n\n" + PROMPT].toSorted(),
  );
  expect((await items()).map((card) => card.title)).toEqual(["History changes", "History changes"]);

  await tick(id);
  const quiet = await finished(id, 3, "quiet");
  expect(quiet.runs[0]?.detail).toBe("No matching change.");
  expect(await calls(suite)).toMatchObject({ reads: [0, 1, 2] });
  expect(await items()).toHaveLength(2);

  await tick(id);
  const failed = await finished(id, 4, "failed");
  expect(failed.runs[0]?.detail).toMatch(/missing complete history/iu);
  expect(await calls(suite)).toMatchObject({ reads: [0, 1, 2, 3] });
  expect(await items()).toHaveLength(2);
  await command({ action: "delete", id, revision: 1 });
});
