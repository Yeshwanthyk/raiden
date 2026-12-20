import { EVENTS_EXTENSION_ID } from "@modelcontextprotocol/core/ext/events";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import type { Automation } from "../protocol/automation.ts";
import { JsonSchemaObject } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { openMcpEvents } from "./mcp-events.ts";
import { feedTools, openMcp } from "./mcp.ts";
import { openVault } from "./vault.ts";

const SERVER = "events-test";
const ENDPOINT = "https://provider.test/mcp?connection=scoped";
const VERSION = "2026-07-28";
const HOOK = "https://raiden.test/hook";
const TOKEN = "private-mcp-token";
const SECRET = "whsec_AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const AT = "2026-12-18T10:15:00Z";
const meta = "io.modelcontextprotocol/protocolVersion";

const executor = {
  name: "executor.app_event",
  title: "Executor app events",
  description: "Events from accessible apps",
  delivery: ["webhook"],
  inputSchema: {
    type: "object",
    properties: { app: { type: "string" }, event: { type: "string" } },
  },
  payloadSchema: { type: "object" },
};

const pollable = {
  name: "item.changed",
  delivery: ["poll", "webhook"],
  inputSchema: {
    type: "object",
    required: ["project"],
    properties: { project: { type: "string" } },
  },
  payloadSchema: { type: "object", required: ["count"], properties: { count: { type: "number" } } },
};

const occurrence = { eventId: "one", name: pollable.name, timestamp: AT, data: { count: 1 } };
const subscription = { id: "subscription-1", refreshBefore: AT, cursor: null };

const reader = {
  name: "read",
  description: "Read current state",
  inputSchema: { type: "object" },
  readOnly: true,
};

const access = { agents: "main", external: false, tools: [reader.name] } as const;

const messageOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Union([Schema.String, Schema.Number]),
      method: Schema.String,
      params: Schema.optionalKey(JsonSchemaObject),
    }),
  ),
);

type Reply = (method: string, params?: JsonSchemaObject) => JsonSchemaObject | undefined;

const fixture = (sql: SqlStorage, override?: Reply) => {
  const store = openMcp(sql);
  const vault = openVault(sql);
  const sent: Array<ReturnType<typeof messageOf>> = [];

  const network: Fetch = async (url, init) => {
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    const message = messageOf(init.body);
    sent.push(message);
    expect(headers.get("Authorization")).toBe("Bearer " + TOKEN);
    expect(headers.get("MCP-Protocol-Version")).toBe(VERSION);
    expect(headers.get("MCP-Method")).toBe(message.method);
    expect(message.params?._meta).toMatchObject({
      [meta]: VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
    });

    const defaults: () => JsonSchemaObject = () => {
      switch (message.method) {
        case "server/discover":
          return {
            supportedVersions: [VERSION],
            capabilities: { extensions: { [EVENTS_EXTENSION_ID]: {} } },
            ttlMs: 0,
            cacheScope: "private",
          };
        case "events/list":
          return message.params?.cursor
            ? { events: [pollable] }
            : { events: [executor], nextCursor: "page-2" };
        case "events/poll":
          return {
            events: [occurrence],
            cursor: "page-next",
            hasMore: true,
            truncated: false,
            nextPollMs: 4242,
          };
        case "events/subscribe":
          return subscription;
        case "events/unsubscribe":
          return {};
        default:
          throw new Error("Unexpected MCP method: " + message.method);
      }
    };

    return Response.json({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        resultType: "complete",
        ...(override?.(message.method, message.params) ?? defaults()),
      },
    });
  };

  store.configure(SERVER, access, false);
  store.put(SERVER, ENDPOINT, [reader], Date.now());
  vault.putMcpToken(SERVER, TOKEN);
  const [pinned] = feedTools(store, vault, { server: SERVER });

  if (!pinned) {
    throw new Error("Missing fixture source.");
  }

  const rule = (
    event: NonNullable<NonNullable<Automation["when"]>["event"]> = {
      name: pollable.name,
      args: '{"project":"core"}',
      delivery: "poll",
    },
  ) =>
    ({
      id: "rule-1",
      revision: 1,
      target: "thread-1",
      name: "Project changes",
      prompt: "Notify on changes",
      days: "daily",
      weekday: 1,
      time: "00:00",
      zone: "UTC",
      choice: { provider: "bedrock", model: "openai.gpt-oss-20b-1:0", effort: "medium" },
      creator: null,
      editor: null,
      private: true,
      next: null,
      failures: 0,
      feed: { server: SERVER, revision: pinned.revision, read: pinned.name, args: "{}" },
      when: { event },
    }) satisfies Automation;

  return { sent, store, rule, events: openMcpEvents(network, store, vault) };
};

const testHome = (name: string) => env.Home.getByName("mcp-event-" + name);
const exact = { app: "tracker", event: "issue.opened", repo: "acme/widgets" };

const webhook = (args: JsonSchemaObject = exact) => ({
  name: executor.name,
  args: JSON.stringify(args),
  delivery: "webhook" as const,
});

describe("MCP events", () => {
  it("discovers every page over modern HTTP and preserves the poll cursor and gap fields", async () => {
    await runInDurableObject(testHome("poll"), async (_, { storage: { sql } }) => {
      const { events, sent, rule } = fixture(sql);
      expect(await events.list(SERVER)).toEqual([executor, pollable]);
      await expect(events.poll(rule(), "opaque+/a=")).resolves.toMatchObject({
        events: [occurrence],
        cursor: "page-next",
        hasMore: true,
        truncated: false,
        nextPollMs: 4242,
      });
      expect(sent.map(({ method }) => method)).toEqual([
        "server/discover",
        "events/list",
        "events/list",
        "server/discover",
        "events/list",
        "events/list",
        "events/poll",
      ]);
      expect(sent[2]?.params).toMatchObject({ cursor: "page-2" });
      expect(sent.at(-1)?.params).toMatchObject({
        name: pollable.name,
        arguments: { project: "core" },
        cursor: "opaque+/a=",
      });
    });
  });

  it("uses Executor's explicit webhook selector and removes the same subscription without its secret", async () => {
    await runInDurableObject(testHome("executor"), async (_, { storage: { sql } }) => {
      const { events, sent, rule } = fixture(sql);
      await expect(
        events.subscribe(rule(webhook({ app: "tracker" })), HOOK, SECRET),
      ).rejects.toThrow("specific Executor app and event");
      await expect(
        events.subscribe(rule(webhook()), HOOK, SECRET, undefined, "opaque"),
      ).rejects.toThrow("null cursor");
      expect(sent).toHaveLength(0);
      await expect(events.subscribe(rule(webhook()), HOOK, SECRET)).resolves.toMatchObject(
        subscription,
      );
      await expect(events.unsubscribe(rule(webhook()), HOOK)).resolves.toBeUndefined();

      const [subscribe, unsubscribe] = sent.filter(({ method }) =>
        ["events/subscribe", "events/unsubscribe"].includes(method),
      );

      const selector = { name: executor.name, arguments: exact };
      expect(subscribe?.params).toMatchObject({
        ...selector,
        cursor: null,
        delivery: { mode: "webhook", url: HOOK, secret: SECRET },
      });
      expect(unsubscribe?.params).toMatchObject(selector);
      expect(unsubscribe?.params?.delivery).toEqual({ mode: "webhook", url: HOOK });
    });
  });

  it("does not send event calls for stale grants or read schemas, including changes during discovery", async () => {
    await runInDurableObject(testHome("revised"), async (_, { storage: { sql } }) => {
      const { events, sent, store, rule } = fixture(sql, (method, params) => {
        if (method === "events/list" && params?.cursor) {
          store.put(
            SERVER,
            ENDPOINT,
            [
              {
                ...reader,
                inputSchema: { type: "object", properties: { changed: { type: "boolean" } } },
              },
            ],
            Date.now(),
          );
        }

        return undefined;
      });

      const pinned = rule();
      await expect(events.poll(pinned, null)).rejects.toThrow();
      expect(sent.map(({ method }) => method)).toEqual([
        "server/discover",
        "events/list",
        "events/list",
      ]);
      store.configure(SERVER, { ...access, agents: "none" }, false);
      await expect(events.list(SERVER)).rejects.toThrow("event access is disabled");
      await expect(events.poll(pinned, null)).rejects.toThrow("permissions changed");
      expect(sent).toHaveLength(3);
    });
  });

  it("forwards opaque webhook cursors and accepts fresh cursor recovery after truncation", async () => {
    await runInDurableObject(testHome("cursor-hook"), async (_, { storage: { sql } }) => {
      const { events, sent, rule } = fixture(sql, (method) =>
        method === "events/subscribe"
          ? { ...subscription, cursor: "fresh/hook+=", truncated: true }
          : undefined,
      );

      const event = {
        name: pollable.name,
        args: '{"project":"core"}',
        delivery: "webhook" as const,
      };

      await expect(
        events.subscribe(rule(event), HOOK, SECRET, undefined, "saved/hook+="),
      ).resolves.toMatchObject({ cursor: "fresh/hook+=", truncated: true });
      expect(sent.find(({ method }) => method === "events/subscribe")?.params).toMatchObject({
        name: pollable.name,
        cursor: "saved/hook+=",
      });
    });
  });

  it("validates backlog pagination and preserves no-progress cursor recovery", async () => {
    await runInDurableObject(testHome("cursor-poll"), async (_, { storage: { sql } }) => {
      const { events, sent, rule } = fixture(sql, (method, params) => {
        if (method !== "events/poll") {
          return undefined;
        }

        if (params?.cursor === "same") {
          return {
            events: [],
            cursor: "same",
            hasMore: true,
            truncated: true,
            nextPollMs: 900,
          };
        }

        if (params?.cursor === "old") {
          return { events: [], cursor: "fresh/+/2=", hasMore: true, truncated: true };
        }

        return { events: [], cursor: null, hasMore: true };
      });

      await expect(events.poll(rule(), "old")).resolves.toMatchObject({
        cursor: "fresh/+/2=",
        hasMore: true,
        truncated: true,
      });
      await expect(events.poll(rule(), "same")).resolves.toMatchObject({
        events: [],
        cursor: "same",
        hasMore: true,
        truncated: true,
        nextPollMs: 900,
      });
      await expect(events.poll(rule(), "missing")).rejects.toThrow();
      expect(sent.at(-1)).toMatchObject({
        method: "events/poll",
        params: { cursor: "missing" },
      });
    });
  });

  it("rejects missing delivery, invalid selector arguments, and bad poll data without returning a cursor", async () => {
    await runInDurableObject(testHome("rejected"), async (_, { storage: { sql } }) => {
      const { events, sent, rule } = fixture(sql, (method) =>
        method === "events/poll"
          ? {
              events: [{ ...occurrence, data: { count: "bad" } }],
              cursor: "unsafe-cursor",
            }
          : undefined,
      );

      await expect(events.poll(rule({ ...webhook(), delivery: "poll" }), null)).rejects.toThrow();
      await expect(
        events.poll(rule({ name: pollable.name, args: "{}", delivery: "poll" }), null),
      ).rejects.toThrow();
      expect(sent.some(({ method }) => method === "events/poll")).toBe(false);
      await expect(events.poll(rule(), null)).rejects.toThrow();
      expect(sent.at(-1)).toMatchObject({ method: "events/poll", params: { cursor: null } });
    });
  });

  it("requires the negotiated extension and never returns a reflected webhook secret", async () => {
    await runInDurableObject(testHome("unsupported"), async (_, { storage: { sql } }) => {
      const { events, sent } = fixture(sql, (method) =>
        method === "server/discover"
          ? {
              supportedVersions: [VERSION],
              capabilities: { tools: {} },
              ttlMs: 0,
              cacheScope: "private",
            }
          : undefined,
      );

      await expect(events.list(SERVER)).rejects.toThrow();
      expect(sent.map(({ method }) => method)).toEqual(["server/discover"]);
    });
    await runInDurableObject(testHome("secret"), async (_, { storage: { sql } }) => {
      const { events, rule } = fixture(sql, (method) =>
        method === "events/subscribe" ? { ...subscription, extra: SECRET } : undefined,
      );

      await expect(events.subscribe(rule(webhook()), HOOK, SECRET)).rejects.toThrow(
        /^Event connection changed$/u,
      );
    });
  });
});
