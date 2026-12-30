import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { sha256 } from "../core/sha256.ts";
import { FIRST_MODEL } from "../providers/contract.ts";
import type { Automation, Run } from "../protocol/automation.ts";
import { payload } from "../protocol/feed.ts";
import type { FeedRequest, FeedSource, FeedTools } from "../protocol/feed.ts";
import type { McpCalled } from "../mcp/client.ts";
import { openFeed } from "./feed.ts";

const source = {
  audience: "subagent",
  server: "github",
  read: "checks",
  revision: "read-pin",
  args: '{"pull":17}',
  action: {
    server: "linear",
    tool: "update",
    revision: "action-pin",
    args: '{"issueId":"R-12"}',
    field: "description",
  },
} satisfies FeedSource;

const catalog = [
  {
    server: "github",
    name: "checks",
    revision: "read-pin",
    description: "",
    inputSchema: {},
    readable: true,
  },
  {
    server: "linear",
    name: "update",
    revision: "action-pin",
    description: "",
    inputSchema: { properties: { description: { type: "string" }, issueId: { type: "string" } } },
    readable: false,
  },
] as const satisfies FeedTools;

const rule: Automation = {
  id: "watch",
  revision: 1,
  target: "release",
  name: "Watch PR checks",
  prompt: "Draft a status update",
  mode: "feed",
  feed: source,
  days: "daily",
  weekday: 1,
  time: "12:00",
  zone: "UTC",
  choice: FIRST_MODEL,
  creator: null,
  editor: null,
  private: true,
  next: Date.now(),
  failures: 0,
};

const original = "Every required check passed";
const ok = { ok: true, text: original, isError: false } as const;
const fixture = (name: string) => env.Home.getByName("feed-intent-" + name);

type Feed = ReturnType<typeof openFeed>;

type Host = Parameters<typeof openFeed>[1];

const runFor = (saved: Automation, id: string, detail = "All checks passed") =>
  ({
    id,
    automation: saved.id,
    revision: saved.revision,
    choice: saved.choice,
    trigger: "scheduled",
    due: Date.now(),
    started: Date.now(),
    finished: Date.now(),
    status: "posted",
    detail,
    actual: null,
    spend: null,
    brief: null,
  }) satisfies Run;

const post = async (
  feed: Feed,
  id: string,
  saved = rule,
  from: FeedSource = source,
  detail = "All checks passed",
) => {
  const run = runFor(saved, id, detail);

  feed.post(saved, run, {
    kind: "watch",
    source: from,
    original,
    fingerprint: await sha256(original),
    title: "Checks passed",
    detail: run.detail,
  });
};

const apply = (feed: Feed, id: string, destination?: string) => {
  const body = { id, version: 1, action: "apply" } satisfies FeedRequest;

  return feed.review(
    new Request("https://raiden.test/api/desk/feed", {
      method: "POST",
      body: JSON.stringify(destination ? { ...body, destination } : body),
    }),
  );
};

const boundary = (
  respond: Host["invoke"] = async () => ok,
  tools: Host["tools"] = () => catalog,
) => {
  const calls: Array<Parameters<Host["invoke"]>> = [];

  const host: Host = {
    tools,
    invoke: (...call) => {
      calls.push(call);

      return respond(...call);
    },
    active: () => true,
    changed: () => {},
  };

  return { host, calls };
};

it("checks both pins and sends only the explicitly confirmed cross-service request", async () => {
  await runInDurableObject(fixture("destination"), async (_, { storage }) => {
    const { host, calls } = boundary();
    const feed = openFeed(storage, host);
    await post(feed, "first");

    expect((await apply(feed, "first")).status).toBe(409);
    expect((await apply(feed, "first", "github")).status).toBe(409);
    expect(calls).toHaveLength(0);
    expect((await apply(feed, "first", "linear")).status).toBe(200);
    expect(calls).toEqual([
      ["watch", "github", "checks", { pull: 17 }, "subagent", "read-pin", expect.any(Function)],
      [
        "watch",
        "linear",
        "update",
        { issueId: "R-12", description: "All checks passed" },
        "subagent",
        "action-pin",
        expect.any(Function),
      ],
    ]);
    expect(feed.view().cards.find(({ id }) => id === "first")).toMatchObject({ status: "applied" });
    await post(feed, "fresh");
    expect((await apply(feed, "fresh", "linear")).status).toBe(200);
  });
});

it.each(["read-pin", "action-pin"])("rejects a %s change during the source reread", async (pin) => {
  await runInDurableObject(fixture(pin), async (_, { storage }) => {
    let tools: FeedTools = catalog;

    const { host, calls } = boundary(
      async () => {
        tools = catalog.map((entry) =>
          entry.revision === pin ? { ...entry, revision: "changed" } : entry,
        );

        return ok;
      },
      () => tools,
    );

    const feed = openFeed(storage, host);

    await post(feed, "first");

    expect((await apply(feed, "first", "linear")).status).toBe(409);
    expect(calls).toEqual([
      ["watch", "github", "checks", { pull: 17 }, "subagent", "read-pin", expect.any(Function)],
    ]);
    expect(feed.view().cards[0]?.status).toBe("open");
  });
});

it("does not map generated text to destination fields or non-string schema properties", async () => {
  await runInDurableObject(fixture("content"), async (_, { storage }) => {
    const { host, calls } = boundary();
    const feed = openFeed(storage, host);
    const redirected = { ...source, action: { ...source.action, field: "issueId" } };
    expect(feed.valid(redirected)).toBe(false);
    await post(feed, "legacy", rule, redirected);
    const card = feed.view().cards[0];
    expect.assert(card);
    expect(payload(card)).toBeUndefined();
    expect((await apply(feed, "legacy", "linear")).status).toBe(409);
    expect(calls).toHaveLength(0);

    const differentSchema = boundary(undefined, () => [
      catalog[0],
      {
        ...catalog[1],
        inputSchema: { properties: { description: { type: "array" } } },
      },
    ]);

    expect(openFeed(storage, differentSchema.host).valid(source)).toBe(false);
  });
});

it("keeps a lost send locked across replacement, card deletion and Home eviction", async () => {
  const stub = fixture("lost-reply");
  const entered = Promise.withResolvers<void>();
  const result = Promise.withResolvers<McpCalled>();

  const { host, calls } = boundary(async (_id, _server, name) => {
    if (name === source.read) {
      return ok;
    }

    entered.resolve();

    return result.promise;
  });

  await runInDurableObject(stub, async (_, { storage }) => {
    const feed = openFeed(storage, host);
    await post(feed, "first");
    const request = apply(feed, "first", "linear");
    await entered.promise;
    await post(feed, "replacement", { ...rule, revision: 2 });
    const replacement = await apply(feed, "replacement", "linear");
    result.resolve({ ok: false, reason: "unavailable" });
    expect(replacement.status).toBe(409);
    expect((await request).status).toBe(200);
    expect(feed.view().cards.find(({ id }) => id === "first")).toMatchObject({ status: "unknown" });
    feed.retire(rule.id, true);
    await storage.sync();
  });
  await evictDurableObject(stub);
  await runInDurableObject(stub, async (_, { storage }) => {
    const feed = openFeed(storage, host);
    expect(feed.view().cards).toHaveLength(0);
    await post(feed, "after-restart", { ...rule, revision: 2 });
    const blocked = await apply(feed, "after-restart", "linear");
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toContain("previous delivery for this watch is unconfirmed");
    expect(calls).toHaveLength(2);
    await post(feed, "copy", { ...rule, id: "other-watch" });
    expect((await apply(feed, "copy", "linear")).status).toBe(409);
    expect(calls).toHaveLength(3);
    const card = feed.view().cards.find((item) => item.id === "copy");
    expect.assert(card?.status === "unknown");

    const verify = (destination: string) =>
      feed.review(
        new Request("https://raiden.test/api/desk/feed", {
          method: "POST",
          body: JSON.stringify({
            action: "resolve",
            id: card.id,
            version: card.version,
            destination,
            delivered: true,
          }),
        }),
      );

    expect((await verify("github")).status).toBe(409);
    expect((await verify("linear")).status).toBe(200);
    expect((await verify("linear")).status).toBe(409);
    expect(calls).toHaveLength(3);
  });
});

it("carries forward uncertain cards saved before the intent table existed", async () => {
  await runInDurableObject(fixture("legacy-unknown"), async (_, { storage }) => {
    storage.sql.exec("DROP TABLE feed_intents");
    storage.sql.exec("CREATE TABLE feed_intents(rule TEXT PRIMARY KEY, card TEXT, digest TEXT)");
    storage.sql.exec("INSERT INTO feed_intents VALUES('old-rule','deleted','old-digest')");

    const { host, calls } = boundary();
    const feed = openFeed(storage, host);
    await post(feed, "old", { ...rule, id: "old-rule" });
    expect((await apply(feed, "old", "linear")).status).toBe(409);
    expect(calls).toHaveLength(0);

    await post(feed, "legacy");
    storage.sql.exec(
      "UPDATE feed_cards SET state='unknown', data=json_set(data,'$.status','unknown') WHERE id='legacy'",
    );

    const reopened = openFeed(storage, host);
    reopened.retire(rule.id, true);
    await post(reopened, "new-card");

    expect((await apply(reopened, "new-card", "linear")).status).toBe(409);
    expect(calls).toHaveLength(0);
  });
});

it("keeps a replacement rule locked after the draft text changes", async () => {
  await runInDurableObject(fixture("edited-draft"), async (_, { storage }) => {
    const { host, calls } = boundary(async (_id, _server, name) =>
      name === source.read ? ok : ({ ok: false, reason: "unavailable" } as const),
    );

    const feed = openFeed(storage, host);
    await post(feed, "first");
    expect((await apply(feed, "first", "linear")).status).toBe(200);
    expect(feed.view().cards.find(({ id }) => id === "first")).toMatchObject({
      status: "unknown",
    });

    await post(feed, "replacement", { ...rule, id: "replacement" }, source, "Edited draft text");
    const blocked = await apply(feed, "replacement", "linear");
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toContain("previous delivery for this watch is unconfirmed");
    expect(
      calls.filter(([, server, name]) => server === "linear" && name === "update"),
    ).toHaveLength(1);
    expect(feed.view().cards.find(({ id }) => id === "replacement")).toMatchObject({
      status: "open",
    });
  });
});

it("treats a different source subject as a different unresolved intent", async () => {
  await runInDurableObject(fixture("distinct-subjects"), async (_, { storage }) => {
    const { host, calls } = boundary(async (_id, _server, name) =>
      name === source.read ? ok : ({ ok: false, reason: "unavailable" } as const),
    );

    const feed = openFeed(storage, host);
    await post(feed, "first");
    expect((await apply(feed, "first", "linear")).status).toBe(200);

    const other = { ...source, args: '{"pull":18}' };
    await post(feed, "other", { ...rule, id: "other-watch" }, other, "Another subject draft");
    expect((await apply(feed, "other", "linear")).status).toBe(200);
    expect(
      calls.filter(([, server, name]) => server === "linear" && name === "update"),
    ).toHaveLength(2);
    expect(feed.view().cards.find(({ id }) => id === "other")).toMatchObject({
      status: "unknown",
    });
  });
});

it.each(["pause", "replacement"])(
  "checks %s again at the action connection boundary",
  async (cause) => {
    await runInDurableObject(fixture("connection-" + cause), async (_, { storage }) => {
      const connecting = Promise.withResolvers<void>();
      const connected = Promise.withResolvers<void>();
      let active = true;
      let sends = 0;

      const { host } = boundary(async (_id, _server, name, _args, _audience, _pin, authorized) => {
        if (name === source.read) {
          return ok;
        }

        connecting.resolve();
        await connected.promise;

        if (!authorized?.()) {
          return { ok: false, reason: "unavailable" } as const;
        }

        sends++;

        return ok;
      });

      const feed = openFeed(storage, { ...host, active: () => active });
      await post(feed, "first");
      const request = apply(feed, "first", "linear");
      await connecting.promise;

      if (cause === "pause") {
        active = false;
      } else {
        await post(feed, "new");
      }

      connected.resolve();
      await request;
      expect(sends).toBe(0);
    });
  },
);

it("builds watch cards with source blocks, draft field and action-derived CTA", async () => {
  await runInDurableObject(fixture("watch-shape"), async (_, { storage }) => {
    const { host } = boundary();
    const feed = openFeed(storage, host);
    await post(feed, "watch-1");
    const card = feed.view().cards.find(({ id }) => id === "watch-1");
    expect.assert(card);
    expect(card).toMatchObject({
      kind: "watch",
      app: "github",
      source,
      title: "Checks passed",
      draft: "All checks passed",
      args: '{"issueId":"R-12"}',
      fingerprint: await sha256(original),
      cta: "Apply changes",
      blocks: [
        {
          kind: "draft",
          field: "description",
          text: "All checks passed",
          status: "Draft, not posted",
        },
      ],
    });
    expect(card).not.toHaveProperty("body");

    const sendSource = {
      ...source,
      action: { ...source.action, tool: "send_reply" },
    } satisfies FeedSource;

    const customBlocks = [{ kind: "summary", text: "Custom summary" }] as const;
    await post(feed, "watch-2", { ...rule, id: "watch-send" }, sendSource, "Detail text");
    feed.post({ ...rule, id: "watch-send" }, runFor(rule, "watch-3", "Detail text"), {
      kind: "watch",
      source: sendSource,
      original,
      fingerprint: await sha256(original),
      title: "Custom",
      detail: "Detail text",
      blocks: customBlocks,
      cta: "Send it",
    });
    const second = feed.view().cards.find(({ id }) => id === "watch-2");
    expect(second?.cta).toBe("Send");
    const third = feed.view().cards.find(({ id }) => id === "watch-3");
    expect(third).toMatchObject({ blocks: customBlocks, cta: "Send it" });
  });
});

it("builds non-watch cards without a source and routes them to Raiden", async () => {
  await runInDurableObject(fixture("card-shape"), async (_, { storage }) => {
    const { host } = boundary();
    const feed = openFeed(storage, host);

    feed.post(rule, runFor(rule, "task-card", "Done"), {
      kind: "task",
      fingerprint: "task-fp",
      title: "Task finished",
      detail: "Done",
      session: "release",
      cta: "Open Thread",
    });
    feed.post(rule, runFor(rule, "check-card", "Checked"), {
      kind: "check",
      fingerprint: "check-fp",
      title: "Check result",
      detail: "Checked",
      blocks: [{ kind: "list", items: [{ title: "Item" }] }],
    });
    feed.post(rule, runFor(rule, "reminder-card", "Remind"), {
      kind: "reminder",
      fingerprint: "reminder-fp",
      title: "Reminder",
      detail: "Remind",
      session: "release",
    });

    const taskCard = feed.view().cards.find(({ id }) => id === "task-card");
    expect.assert(taskCard);
    expect(taskCard).toMatchObject({
      kind: "task",
      app: "raiden",
      blocks: [{ kind: "summary", text: "Done" }],
      draft: "",
      args: "",
      fingerprint: "task-fp",
      session: "release",
      cta: "Open Thread",
    });
    expect(taskCard).not.toHaveProperty("source");

    const checkCard = feed.view().cards.find(({ id }) => id === "check-card");
    expect.assert(checkCard);
    expect(checkCard).toMatchObject({
      kind: "check",
      app: "raiden",
      blocks: [{ kind: "list", items: [{ title: "Item" }] }],
      draft: "",
      args: "",
      fingerprint: "check-fp",
    });
    expect(checkCard).not.toHaveProperty("source");
    expect(checkCard).not.toHaveProperty("session");

    const reminderCard = feed.view().cards.find(({ id }) => id === "reminder-card");
    expect.assert(reminderCard);
    expect(reminderCard).toMatchObject({
      kind: "reminder",
      app: "raiden",
      blocks: [{ kind: "summary", text: "Remind" }],
      session: "release",
    });
    expect(reminderCard).not.toHaveProperty("source");
    expect(reminderCard).not.toHaveProperty("cta");
  });
});

it.each(["apply", "save", "resolve"] as const)(
  "rejects %s on non-watch cards without invoking MCP or creating intents",
  async (action) => {
    await runInDurableObject(fixture("nonwatch-" + action), async (_, { storage }) => {
      const { host, calls } = boundary();
      const feed = openFeed(storage, host);

      feed.post(rule, runFor(rule, "task-card"), {
        kind: "task",
        fingerprint: "task-fp",
        title: "Task",
        detail: "Finished",
        session: "release",
        cta: "Open Thread",
      });

      const response = await feed.review(
        new Request("https://raiden.test/api/desk/feed", {
          method: "POST",
          body: JSON.stringify({
            id: "task-card",
            version: 1,
            action,
            ...(action === "apply" && { destination: "linear" }),
            ...(action === "save" && { draft: "Edited", args: "{}" }),
            ...(action === "resolve" && { destination: "linear", delivered: true }),
          }),
        }),
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Only watch cards support this action." });
      expect(calls).toHaveLength(0);
      expect(storage.sql.exec("SELECT count(*) AS n FROM feed_intents").one().n).toBe(0);
      expect(feed.view().cards.find(({ id }) => id === "task-card")).toMatchObject({
        status: "open",
        version: 1,
      });
    });
  },
);

it("updates the first draft block when saving a watch draft", async () => {
  await runInDurableObject(fixture("save-blocks"), async (_, { storage }) => {
    const { host } = boundary();
    const feed = openFeed(storage, host);

    feed.post(rule, runFor(rule, "custom-blocks"), {
      kind: "watch",
      source,
      original,
      fingerprint: await sha256(original),
      title: "Custom",
      detail: "All checks passed",
      blocks: [
        { kind: "summary", text: "Summary" },
        { kind: "draft", field: "description", text: "All checks passed", status: "Draft" },
        { kind: "draft", text: "Second draft" },
      ],
    });

    const response = await feed.review(
      new Request("https://raiden.test/api/desk/feed", {
        method: "POST",
        body: JSON.stringify({
          id: "custom-blocks",
          version: 1,
          action: "save",
          draft: "Edited draft",
          args: '{"issueId":"R-12"}',
        }),
      }),
    );

    expect(response.status).toBe(200);
    const card = feed.view().cards.find(({ id }) => id === "custom-blocks");
    expect(card).toMatchObject({
      draft: "Edited draft",
      args: '{"issueId":"R-12"}',
      blocks: [
        { kind: "summary", text: "Summary" },
        { kind: "draft", field: "description", text: "Edited draft", status: "Draft" },
        { kind: "draft", text: "Second draft" },
      ],
    });
  });
});

it("retires open cards as stale, clears wake and deletes on removal", async () => {
  await runInDurableObject(fixture("retire-wake"), async (_, { storage }) => {
    const { host } = boundary();
    const feed = openFeed(storage, host);
    await post(feed, "retire-1");
    const until = Date.now() + 60_000;
    expect(
      (
        await feed.review(
          new Request("https://raiden.test/api/desk/feed", {
            method: "POST",
            body: JSON.stringify({ id: "retire-1", version: 1, action: "later", until }),
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      Number(storage.sql.exec("SELECT wake FROM feed_cards WHERE id='retire-1'").one().wake),
    ).toBe(until);

    feed.retire(rule.id, false);
    expect(feed.view().cards.find(({ id }) => id === "retire-1")).toMatchObject({
      status: "stale",
      version: 3,
    });
    expect(
      storage.sql.exec("SELECT wake FROM feed_cards WHERE id='retire-1'").one().wake,
    ).toBeNull();

    await post(feed, "retire-2");
    feed.retire(rule.id, true);
    expect(feed.view().cards).toHaveLength(0);
  });
});

it("reads, saves and retires a card stored before blocks existed", async () => {
  const seen = await runInDurableObject(fixture("legacy"), (_, state) => {
    const feed = openFeed(state.storage, {
      tools: () => catalog,
      invoke: () => Promise.resolve(ok),
      active: () => true,
      changed: () => undefined,
    });

    const legacy = {
      id: "old",
      target: "release",
      rule: rule.id,
      revision: 1,
      version: 1,
      run: "old",
      at: 1,
      until: 0,
      title: "Checks passed",
      body: "All checks passed",
      draft: "Edited draft",
      args: "{}",
      fingerprint: "f",
      status: "open",
      result: "",
      rating: null,
      source,
    };

    state.storage.sql.exec(
      "INSERT INTO feed_cards VALUES('old',?,1,?,NULL,'open',?)",
      rule.id,
      JSON.stringify(legacy),
      original,
    );

    const before = feed.view().cards[0];
    feed.retire(rule.id, false);

    return { before, after: feed.view().cards[0]?.status };
  });

  expect(seen.before).toMatchObject({
    kind: "watch",
    app: "github",
    blocks: [{ kind: "draft", text: "Edited draft", field: "description" }],
  });
  expect(seen.after).toBe("stale");
});

const volatile = {
  ...source,
  ignore: ["fetchedAt", "items.*.seen", "missing.*.field"],
} satisfies FeedSource;

it("leaves ignored fields out of the fingerprint and everything else in", async () => {
  await runInDurableObject(fixture("ignored"), async (_, { storage }) => {
    let text = "";
    const feed = openFeed(storage, boundary(async () => ({ ...ok, text })).host);

    const print = async (value: string, from: FeedSource = volatile) => {
      text = value;

      return (await feed.observe("watch", from)).fingerprint;
    };

    const base = '{"fetchedAt":1,"items":[{"id":1,"seen":1},{"id":2,"seen":1}]}';
    const first = await print(base);
    expect(await print('{"fetchedAt":2,"items":[{"id":1,"seen":5},{"id":2}]}')).toBe(first);
    expect(await print('{"fetchedAt":1,"items":[{"id":1,"seen":1},{"id":3,"seen":1}]}')).not.toBe(
      first,
    );
    expect(await print('{"fetchedAt":1,"seen":1,"items":[{"id":1},{"id":2}]}')).not.toBe(first);
    expect(await print("not JSON")).toBe(await sha256("not JSON"));
    expect(await print(base, source)).toBe(await sha256(base));
  });
});

it("approves against the full result even when the changed field is ignored", async () => {
  await runInDurableObject(fixture("ignored-approval"), async (_, { storage }) => {
    let text = '{"fetchedAt":1,"state":"open"}';
    const { host, calls } = boundary(async () => ({ ...ok, text }));
    const feed = openFeed(storage, host);

    const prepare = async (id: string) =>
      feed.post(rule, runFor(rule, id), {
        kind: "watch",
        source: volatile,
        ...(await feed.observe(rule.id, volatile)),
        title: "Checks passed",
        detail: "All checks passed",
      });

    const sent = () => calls.filter(([, , name]) => name === "update");

    await prepare("first");
    text = '{"fetchedAt":2,"state":"open"}';
    expect((await apply(feed, "first", "linear")).status).toBe(200);
    expect(feed.view().cards.find(({ id }) => id === "first")).toMatchObject({
      status: "stale",
      result: expect.stringContaining("ignored source field changed"),
    });
    expect(sent()).toHaveLength(0);

    await prepare("second");
    expect((await apply(feed, "second", "linear")).status).toBe(200);
    expect(feed.view().cards.find(({ id }) => id === "second")?.status).toBe("applied");
    expect(sent()).toHaveLength(1);
  });
});
