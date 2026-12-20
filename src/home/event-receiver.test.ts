import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import type { Schema } from "effect";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openReceiver } from "./event-receiver.ts";
import { openVault } from "./vault.ts";

const rule = "9c68dab0-ea1a-47f2-bc69-6f94f4031f41";
const subscription = "sub-1";
const url = `https://raiden.test/hooks/events/${rule}/1`;

const event = {
  eventId: "occurrence-1",
  name: "test.message",
  timestamp: "2026-12-18T00:00:00Z",
  data: { text: "हैलो 🌱" },
  cursor: null,
};

const challenge = { type: "verification", challenge: "check-callback" };

const sign = (
  secret: string,
  body: Schema.Json,
  id: string,
  sub = subscription,
  seconds = Math.floor(Date.now() / 1000),
) => {
  const raw = JSON.stringify(body);

  const signature = createHmac(
    "sha256",
    Uint8Array.from(atob(secret.slice(6)), (ch) => ch.charCodeAt(0)),
  )
    .update(`${id}.${seconds}.${raw}`)
    .digest("base64");

  const headers = {
    "webhook-id": id,
    "webhook-timestamp": String(seconds),
    "webhook-signature": `v1,${signature}`,
    "x-mcp-subscription-id": sub,
  };

  return { raw, headers };
};

const post = (secret: string, body: Schema.Json, id: string, sub?: string) => {
  const { raw, headers } = sign(secret, body, id, sub);

  return new Request(url, { method: "POST", headers, body: raw });
};

const home = () => env.Home.getByName(crypto.randomUUID());

const setup = (storage: DurableObjectStorage) => {
  const vault = openVault(storage.sql);

  type Accept = Parameters<typeof openReceiver>[2];

  const accept: Array<Parameters<Accept>> = [];

  const record: Accept = (...args) => {
    accept.push(args);

    return true;
  };

  return { vault, accept, receiver: openReceiver(storage, vault, record) };
};

describe("MCP event receiver", () => {
  it("answers signed pending challenges but only admits deliveries for the bound generation", async () => {
    await runInDurableObject(home(), async (_, { storage }) => {
      const { receiver, accept } = setup(storage);
      const secret = receiver.prepare(rule, 1);
      const other = receiver.prepare(rule, 2);
      expect(receiver.prepare(rule, 1)).toBe(secret);
      expect(other).not.toBe(secret);
      expect((await receiver.receive(rule, 1, post(other, challenge, "challenge"))).status).toBe(
        401,
      );
      const verified = await receiver.receive(rule, 1, post(secret, challenge, "challenge"));
      expect(verified.status).toBe(200);
      expect(await verified.json()).toEqual({ challenge: challenge.challenge });
      expect((await receiver.receive(rule, 1, post(secret, event, "delivery"))).status).toBe(503);
      expect(accept).toHaveLength(0);

      receiver.bind(rule, 1, subscription);
      receiver.bind(rule, 1, "different-subscription");
      const renewal = await receiver.receive(rule, 1, post(secret, challenge, "renewal"));
      expect(await renewal.json()).toEqual({ challenge: challenge.challenge });
      expect(
        (
          await receiver.receive(
            rule,
            1,
            post(secret, challenge, "challenge", "different-subscription"),
          )
        ).status,
      ).toBe(401);
      expect(
        (await receiver.receive(rule, 1, post(secret, event, "delivery", "different-subscription")))
          .status,
      ).toBe(503);
      expect((await receiver.receive(rule, 1, post(secret, event, "delivery"))).status).toBe(200);
      expect(accept).toEqual([
        [rule, 1, { kind: "event", id: event.eventId, name: event.name, cursor: null }],
      ]);
    });
  });

  it("stages a replacement challenge and switches delivery only after renewal", async () => {
    await runInDurableObject(home(), async (_, { storage }) => {
      const { receiver, accept } = setup(storage);
      const secret = receiver.prepare(rule, 1);
      receiver.bind(rule, 1, subscription);
      expect(receiver.prepare(rule, 1)).toBe(secret);
      expect(
        (await receiver.receive(rule, 1, post(secret, challenge, "challenge", "new"))).status,
      ).toBe(200);
      expect((await receiver.receive(rule, 1, post(secret, event, "delivery", "new"))).status).toBe(
        503,
      );
      receiver.bind(rule, 1, "new");
      expect((await receiver.receive(rule, 1, post(secret, event, "delivery", "new"))).status).toBe(
        200,
      );
      expect((await receiver.receive(rule, 1, post(secret, event, "old"))).status).toBe(503);
      expect(accept).toHaveLength(1);
    });
  });

  it("rejects changed raw bytes, stale timestamps, and oversized signed bodies", async () => {
    await runInDurableObject(home(), async (_, { storage }) => {
      const { receiver, accept } = setup(storage);
      const secret = receiver.prepare(rule, 1);
      receiver.bind(rule, 1, subscription);
      const { headers, raw } = sign(secret, event, "changed");
      const changed = new Request(url, { method: "POST", headers, body: `${raw} ` });
      const stale = sign(secret, event, "stale", subscription, Math.floor(Date.now() / 1000) - 600);
      const old = new Request(url, { method: "POST", headers: stale.headers, body: stale.raw });
      const oversized = post(secret, { ...event, data: { text: "x".repeat(262_145) } }, "large");

      expect((await receiver.receive(rule, 1, changed)).status).toBe(401);
      expect((await receiver.receive(rule, 1, old)).status).toBe(400);
      expect((await receiver.receive(rule, 1, oversized)).status).toBe(413);
      expect(accept).toHaveLength(0);
    });
  });

  it("rolls back receipt and parent writes on refusal, then accepts the retry", async () => {
    await runInDurableObject(home(), async (_, { storage }) => {
      const { sql } = storage;
      sql.exec("CREATE TABLE accepted_test(id TEXT PRIMARY KEY)");
      let attempts = 0;

      const receiver = openReceiver(storage, openVault(sql), (_rule, _revision, { id }) => {
        sql.exec("INSERT INTO accepted_test VALUES (?)", id);
        attempts += 1;

        return attempts > 1;
      });

      const secret = receiver.prepare(rule, 1);
      receiver.bind(rule, 1, subscription);
      const receive = () => receiver.receive(rule, 1, post(secret, event, "retry"));

      expect((await receive()).status).toBe(503);
      expect(sql.exec("SELECT id FROM accepted_test").toArray()).toEqual([]);
      expect((await receive()).status).toBe(200);
      expect(sql.exec("SELECT id FROM accepted_test").toArray()).toEqual([{ id: event.eventId }]);
      expect(attempts).toBe(2);
    });
  });

  it("deduplicates concurrent control deliveries and persists receipts across eviction", async () => {
    const stub = home();
    const gap = { type: "gap", cursor: "private-cursor" };
    const terminated = { type: "terminated", error: { code: -32_000, message: "private error" } };

    const secret = await runInDurableObject(stub, async (_, { storage }) => {
      const { receiver, accept } = setup(storage);
      const prepared = receiver.prepare(rule, 1);
      receiver.bind(rule, 1, subscription);

      const responses = await Promise.all([
        receiver.receive(rule, 1, post(prepared, gap, "gap")),
        receiver.receive(rule, 1, post(prepared, gap, "gap")),
        receiver.receive(rule, 1, post(prepared, terminated, "ended")),
      ]);

      expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
      expect(accept).toHaveLength(2);
      expect(accept).toContainEqual([
        rule,
        1,
        { kind: "gap", id: "gap", cursor: "private-cursor" },
      ]);
      expect(accept).toContainEqual([rule, 1, { kind: "terminated", id: "ended" }]);

      return prepared;
    });

    await evictDurableObject(stub);
    await runInDurableObject(stub, async (_, { storage }) => {
      const { receiver, accept } = setup(storage);
      expect((await receiver.receive(rule, 1, post(secret, gap, "gap"))).status).toBe(200);
      expect(accept).toHaveLength(0);

      const next = receiver.prepare(rule, 2);
      receiver.bind(rule, 2, subscription);
      expect((await receiver.receive(rule, 2, post(next, gap, "gap"))).status).toBe(200);
      expect(accept).toEqual([[rule, 2, { kind: "gap", id: "gap", cursor: "private-cursor" }]]);
    });
  });

  it("fences an in-flight delivery when its generation is dropped and prepared again", async () => {
    await runInDurableObject(home(), async (_, { storage }) => {
      const { receiver, accept, vault } = setup(storage);
      const secret = receiver.prepare(rule, 1);
      receiver.bind(rule, 1, subscription);
      const { raw, headers } = sign(secret, event, "in-flight");
      const write = Promise.withResolvers<Uint8Array>();

      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(await write.promise);
          controller.close();
        },
      });

      const inFlight = receiver.receive(
        rule,
        1,
        new Request(url, { method: "POST", headers, body }),
      );

      receiver.drop(rule, 1);
      receiver.bind(rule, 1, subscription);
      expect(vault.secrets()).not.toContain(secret);
      expect((await receiver.receive(rule, 1, post(secret, event, "in-flight"))).status).toBe(404);
      const next = receiver.prepare(rule, 1);
      expect(next).not.toBe(secret);
      receiver.bind(rule, 1, subscription);
      write.resolve(new TextEncoder().encode(raw));
      expect((await inFlight).status).toBe(503);
      expect(accept).toHaveLength(0);
      expect((await receiver.receive(rule, 1, post(next, event, "in-flight"))).status).toBe(200);
    });
  });

  it("keeps a pending renewal across eviction and fences replaced subscriptions", async () => {
    const stub = home();

    const secret = await runInDurableObject(stub, async (_, { storage }) => {
      const { receiver } = setup(storage);
      const prepared = receiver.prepare(rule, 1);
      receiver.bind(rule, 1, subscription);
      expect(receiver.prepare(rule, 1)).toBe(prepared);

      return prepared;
    });

    await evictDurableObject(stub);
    await runInDurableObject(stub, async (_, { storage }) => {
      const { receiver, accept } = setup(storage);
      const renewal = await receiver.receive(rule, 1, post(secret, challenge, "challenge", "new"));
      expect(renewal.status).toBe(200);
      expect(await renewal.json()).toEqual({ challenge: challenge.challenge });
      receiver.bind(rule, 1, "new");
      receiver.bind(rule, 1, "stale");
      expect(
        (await receiver.receive(rule, 1, post(secret, event, "old", subscription))).status,
      ).toBe(503);
      expect((await receiver.receive(rule, 1, post(secret, event, "stale", "stale"))).status).toBe(
        503,
      );
      expect((await receiver.receive(rule, 1, post(secret, event, "fresh", "new"))).status).toBe(
        200,
      );
      expect(accept).toEqual([
        [rule, 1, { kind: "event", id: event.eventId, name: event.name, cursor: null }],
      ]);
    });
  });
});
