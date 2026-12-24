import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type {
  PollEventsResult,
  SubscribeEventsResult,
} from "@modelcontextprotocol/core/ext/events";
import { describe, expect, it } from "vitest";
import type { Automation } from "../protocol/automation.ts";
import type { AutomationHost } from "./automations.ts";
import type { openReceiver } from "./event-receiver.ts";
import { openFeed } from "./feed.ts";
import { maintainSource } from "./follow-sources.ts";
import type { Signal } from "./follow-sources.ts";
import type { openMcpEvents } from "./mcp-events.ts";

const MINUTE = 60_000;
const AT = "2026-12-18T10:00:00Z";
const home = (name: string) => env.Home.getByName("follow-source-" + name);

type Events = ReturnType<typeof openMcpEvents>;

type Receiver = ReturnType<typeof openReceiver>;

const schema = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS follow_state(rule TEXT PRIMARY KEY, revision INTEGER, url TEXT, cursor TEXT, refresh INTEGER, gap INTEGER, operation TEXT, through_seq INTEGER, run TEXT, retry INTEGER)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS follow_descriptors(rule TEXT PRIMARY KEY, digest TEXT NOT NULL)",
  );
};

const seed = (sql: SqlStorage, cursor: string | null = null, url = "") => {
  sql.exec(
    "INSERT INTO follow_state(rule,revision,url,cursor,refresh,gap,retry) VALUES(?,?,?,?,?,?,?)",
    "rule-1",
    1,
    url,
    cursor,
    0,
    0,
    0,
  );
};

const rowOf = (sql: SqlStorage) =>
  sql.exec("SELECT * FROM follow_state WHERE rule=?", "rule-1").one();

const ruleOf = (event: NonNullable<NonNullable<Automation["when"]>["event"]>) =>
  ({
    id: "rule-1",
    revision: 1,
    target: "thread-1",
    name: "Watch",
    prompt: "Check the source.",
    days: "daily",
    weekday: 1,
    time: "00:00",
    zone: "UTC",
    choice: { provider: "bedrock", model: "global.anthropic.claude-sonnet-5", effort: "medium" },
    creator: null,
    editor: null,
    private: true,
    next: null,
    failures: 0,
    when: { event, intervalMinutes: 15 },
  }) satisfies Automation;

const receiverOf = (bindings: Array<[string, number, string]> = []) =>
  ({
    prepare: (_rule: string, _revision: number) => "secret",
    bind: (rule: string, revision: number, subscription: string) => {
      bindings.push([rule, revision, subscription]);
    },
    drop: (_rule: string, _revision: number) => undefined,
    receive: async (_rule: string, _revision: number, _request: Request) =>
      new Response(null, { status: 204 }),
  }) satisfies Receiver;

const hostOf = (storage: DurableObjectStorage, events: Events, receiver: Receiver) => {
  const feed = openFeed(storage, {
    tools: () => [],
    invoke: async () => {
      throw new Error("Unused feed call");
    },
    active: () => false,
    changed: () => undefined,
  });

  const host = {
    events,
    receiver,
    feed,
    row: () => undefined,
    crew: () => [],
    resting: () => false,
    desk: () => {
      throw new Error("Unused desk call");
    },
    models: () => {
      throw new Error("Unused models call");
    },
    githubToken: () => null,
    startTask: async () => {
      throw new Error("Unused task start");
    },
    stopTask: async () => {
      throw new Error("Unused task stop");
    },
    evaluate: async () => {
      throw new Error("Unused evaluation");
    },
    post: () => {
      throw new Error("Unused post");
    },
    changed: () => undefined,
    later: () => undefined,
  } satisfies AutomationHost;

  return host;
};

describe("follow source maintenance", () => {
  it("persists null and opaque poll cursors, emits unique gaps only on truncation or cursor loss, and drains hasMore promptly", async () => {
    const seen: Array<string | null> = [];
    const signals: Array<Signal> = [];

    let page: PollEventsResult = {
      events: [],
      cursor: null,
      truncated: false,
      hasMore: false,
      nextPollMs: 0,
    };

    const events = {
      list: async () => {
        throw new Error("Unused list");
      },
      poll: async (_rule: Automation, cursor: string | null, pin?: (digest: string) => void) => {
        seen.push(cursor);
        pin?.("digest-1");

        return page;
      },
      subscribe: async () => {
        throw new Error("Unused subscribe");
      },
      unsubscribe: async () => undefined,
    } satisfies Events;

    await runInDurableObject(home("poll"), async (_, { storage }) => {
      schema(storage.sql);
      seed(storage.sql);
      const rule = ruleOf({ name: "item.changed", args: "{}", delivery: "poll" });
      const host = hostOf(storage, events, receiverOf());

      const enqueue = (signal: Signal) => {
        signals.push(signal);

        return true;
      };

      await maintainSource(storage, host, rule, () => true, enqueue);
      expect(seen).toEqual([null]);
      expect(signals).toEqual([]);
      expect(rowOf(storage.sql).cursor).toBeNull();
      expect(rowOf(storage.sql).gap).toBe(0);
      expect(
        storage.sql.exec("SELECT digest FROM follow_descriptors WHERE rule=?", rule.id).one()
          .digest,
      ).toBe("digest-1");

      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      page = {
        events: [{ eventId: "e1", name: "item.changed", timestamp: AT, data: {} }],
        cursor: "opaque+/1=",
        truncated: false,
        hasMore: false,
        nextPollMs: 0,
      };
      await maintainSource(storage, host, rule, () => true, enqueue);
      expect(seen).toEqual([null, null]);
      expect(signals).toEqual([{ kind: "event", id: "e1", name: "item.changed" }]);
      expect(rowOf(storage.sql).cursor).toBe("opaque+/1=");
      expect(rowOf(storage.sql).gap).toBe(0);

      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      page = { events: [], cursor: null, truncated: false, hasMore: false, nextPollMs: 0 };
      await maintainSource(storage, host, rule, () => true, enqueue);
      expect(seen.at(-1)).toBe("opaque+/1=");
      expect(rowOf(storage.sql).cursor).toBeNull();
      expect(rowOf(storage.sql).gap).toBe(1);
      expect(signals.filter((signal) => signal.kind === "gap")).toHaveLength(1);

      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      page = {
        events: [],
        cursor: "next-page",
        truncated: true,
        hasMore: true,
        nextPollMs: 900_000,
      };
      const before = Date.now();
      await maintainSource(storage, host, rule, () => true, enqueue);
      const current = rowOf(storage.sql);
      expect(current.cursor).toBe("next-page");
      expect(current.gap).toBe(1);
      expect(current.refresh).toBeGreaterThanOrEqual(before + 1000);
      expect(current.refresh).toBeLessThan(before + 5000);
      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      page = { ...page, truncated: false };
      await maintainSource(storage, host, rule, () => true, enqueue);
      expect(rowOf(storage.sql).refresh).toBeGreaterThanOrEqual(before + 900_000);
      const gaps = signals.filter((signal) => signal.kind === "gap");
      expect(gaps).toHaveLength(2);
      expect(gaps[0]?.id).not.toBe(gaps[1]?.id);
      expect(gaps.every((gap) => gap.id.length > 0 && gap.id.length <= 512)).toBe(true);
    });
  });

  it("rolls back a full queue and guards after awaits and contract changes", async () => {
    let alive = true;
    let full = true;
    let digest = "digest-a";
    const signals: Array<Signal> = [];

    const page: PollEventsResult = {
      events: [{ eventId: "e1", name: "item.changed", timestamp: AT, data: {} }],
      cursor: "next",
      truncated: false,
      hasMore: false,
      nextPollMs: 0,
    };

    const events = {
      list: async () => {
        throw new Error("Unused list");
      },
      poll: async (_rule: Automation, _cursor: string | null, pin?: (digest: string) => void) => {
        pin?.(digest);

        return page;
      },
      subscribe: async () => {
        throw new Error("Unused subscribe");
      },
      unsubscribe: async () => undefined,
    } satisfies Events;

    const enqueue = (signal: Signal) => {
      if (full) {
        return false;
      }

      signals.push(signal);

      return true;
    };

    await runInDurableObject(home("guard"), async (_, { storage }) => {
      schema(storage.sql);
      seed(storage.sql, "keep");
      const initialRefresh = Date.now() - 1000;
      storage.sql.exec("UPDATE follow_state SET refresh=? WHERE rule=?", initialRefresh, "rule-1");
      const rule = ruleOf({ name: "item.changed", args: "{}", delivery: "poll" });
      const host = hostOf(storage, events, receiverOf());

      await expect(maintainSource(storage, host, rule, () => alive, enqueue)).rejects.toThrow(
        "Event queue full",
      );
      expect(rowOf(storage.sql).cursor).toBe("keep");
      expect(rowOf(storage.sql).refresh).toBe(initialRefresh);
      expect(signals).toEqual([]);

      full = false;
      await maintainSource(storage, host, rule, () => alive, enqueue);
      expect(rowOf(storage.sql).cursor).toBe("next");
      expect(signals).toEqual([{ kind: "event", id: "e1", name: "item.changed" }]);

      digest = "digest-b";
      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      signals.length = 0;
      await expect(maintainSource(storage, host, rule, () => alive, enqueue)).rejects.toThrow(
        "Event contract changed.",
      );
      expect(rowOf(storage.sql).cursor).toBe("next");
      expect(signals).toEqual([]);

      alive = false;
      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      await expect(maintainSource(storage, host, rule, () => alive, enqueue)).rejects.toThrow(
        "Event no longer active.",
      );

      alive = true;
      digest = "digest-a";

      const lateEvents = {
        list: async () => {
          throw new Error("Unused list");
        },
        poll: async (_rule: Automation, _cursor: string | null, pin?: (digest: string) => void) => {
          pin?.("digest-a");
          alive = false;

          return { ...page, cursor: "late" };
        },
        subscribe: async () => {
          throw new Error("Unused subscribe");
        },
        unsubscribe: async () => undefined,
      } satisfies Events;

      const lateHost = hostOf(storage, lateEvents, receiverOf());

      await maintainSource(storage, lateHost, rule, () => alive, enqueue);
      expect(rowOf(storage.sql).cursor).toBe("next");
      expect(rowOf(storage.sql).refresh).toBe(0);
      expect(signals).toEqual([]);
    });
  });

  it("refreshes webhook leases with cursor, gaps truncated or inactive leases, and unsubscribes inactive leases", async () => {
    let alive = true;

    let result: SubscribeEventsResult = {
      id: "sub-1",
      refreshBefore: null,
      truncated: false,
      deliveryStatus: { active: true },
    };

    const subscribes: Array<{
      url: string;
      secret: string;
      cursor: string | null | undefined;
    }> = [];

    const unsubscribes: Array<[string, string]> = [];
    const bindings: Array<[string, number, string]> = [];
    const signals: Array<Signal> = [];
    const receiver = receiverOf(bindings);

    const events = {
      list: async () => {
        throw new Error("Unused list");
      },
      poll: async () => {
        throw new Error("Unused poll");
      },
      subscribe: async (
        _rule: Automation,
        url: string,
        secret: string,
        pin?: (digest: string) => void,
        cursor?: string | null,
      ) => {
        subscribes.push({ url, secret, cursor });
        pin?.("digest-hook");

        return result;
      },
      unsubscribe: async (rule: Automation, url: string) => {
        unsubscribes.push([rule.id, url]);
      },
    } satisfies Events;

    const enqueue = (signal: Signal) => {
      signals.push(signal);

      return true;
    };

    await runInDurableObject(home("hook"), async (_, { storage }) => {
      schema(storage.sql);
      seed(storage.sql, "hook-cursor", "https://raiden.test/hook");
      const rule = ruleOf({ name: "item.changed", args: "{}", delivery: "webhook" });
      const host = hostOf(storage, events, receiver);
      const expires = new Date(Date.now() + MINUTE).toISOString();
      result = {
        id: "sub-1",
        refreshBefore: expires,
        cursor: "hook-next",
        truncated: false,
        deliveryStatus: { active: true },
      };
      const before = Date.now();
      await maintainSource(storage, host, rule, () => alive, enqueue);
      expect(subscribes[0]).toEqual({
        url: "https://raiden.test/hook",
        secret: "secret",
        cursor: "hook-cursor",
      });
      expect(bindings).toEqual([["rule-1", 1, "sub-1"]]);
      expect(rowOf(storage.sql).cursor).toBe("hook-next");
      expect(rowOf(storage.sql).gap).toBe(0);
      expect(signals).toEqual([]);
      expect(rowOf(storage.sql).refresh).toBeGreaterThanOrEqual(before + 47_000);
      expect(rowOf(storage.sql).refresh).toBeLessThan(before + 50_000);

      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      result = {
        id: "sub-2",
        refreshBefore: expires,
        truncated: true,
        deliveryStatus: { active: true },
      };
      await maintainSource(storage, host, rule, () => alive, enqueue);
      expect(subscribes[1]?.cursor).toBe("hook-next");
      expect(rowOf(storage.sql).cursor).toBe("hook-next");
      expect(signals.filter((signal) => signal.kind === "gap")).toHaveLength(1);

      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      result = {
        id: "sub-3",
        refreshBefore: expires,
        cursor: "still",
        truncated: false,
        deliveryStatus: { active: false },
      };
      await maintainSource(storage, host, rule, () => alive, enqueue);
      expect(rowOf(storage.sql).cursor).toBe("still");
      expect(rowOf(storage.sql).gap).toBe(1);
      const gaps = signals.filter((signal) => signal.kind === "gap");
      expect(gaps).toHaveLength(2);
      expect(gaps[0]?.id).not.toBe(gaps[1]?.id);

      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      result = {
        id: "sub-4",
        refreshBefore: new Date(Date.now() - 1000).toISOString(),
        cursor: "invalid",
        truncated: false,
        deliveryStatus: { active: true },
      };
      await expect(maintainSource(storage, host, rule, () => alive, enqueue)).rejects.toThrow(
        "Invalid lease",
      );
      expect(rowOf(storage.sql).cursor).toBe("still");
      expect(rowOf(storage.sql).refresh).toBe(0);
      expect(bindings.some(([, , subscription]) => subscription === "sub-4")).toBe(false);

      alive = true;
      storage.sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
      const signalsBefore = signals.length;
      const bindsBefore = bindings.length;

      const revoking = {
        list: async () => {
          throw new Error("Unused list");
        },
        poll: async () => {
          throw new Error("Unused poll");
        },
        subscribe: async (
          _rule: Automation,
          url: string,
          secret: string,
          pin?: (digest: string) => void,
          cursor?: string | null,
        ) => {
          subscribes.push({ url, secret, cursor });
          pin?.("digest-hook");
          alive = false;

          return {
            id: "sub-5",
            refreshBefore: expires,
            cursor: "late",
            truncated: false,
            deliveryStatus: { active: true },
          } satisfies SubscribeEventsResult;
        },
        unsubscribe: async (rule: Automation, url: string) => {
          unsubscribes.push([rule.id, url]);
        },
      } satisfies Events;

      const revokingHost = hostOf(storage, revoking, receiver);

      await maintainSource(storage, revokingHost, rule, () => alive, enqueue);
      expect(unsubscribes).toEqual([["rule-1", "https://raiden.test/hook"]]);
      expect(rowOf(storage.sql).cursor).toBe("still");
      expect(rowOf(storage.sql).refresh).toBe(0);
      expect(bindings).toHaveLength(bindsBefore);
      expect(signals).toHaveLength(signalsBefore);
    });
  });
});
