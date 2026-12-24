import { Option } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reachOf } from "../protocol/client.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { Reach, SavedItem } from "./offline.ts";
import {
  bounded,
  bridgePayload,
  bytesOf,
  chatTextOf,
  cleanText,
  cleanTitle,
  clampPosition,
  CONFIRM_MS,
  confirmedReach,
  EXPIRY_MS,
  expiresAt,
  keptText,
  MAX_BYTES,
  MAX_ITEMS,
  MAX_TEXT,
  mayReadSaved,
  reachNotice,
  readingOrder,
  snapshotOf,
  wasTruncated,
} from "./offline.ts";

const NOW = 1_700_000_000_000;

const ORIGIN = { base: "https://raiden.test", headers: {} };

const item = (id: string, over: Partial<SavedItem> = {}) =>
  ({
    id,
    kind: "chat",
    title: `Title ${id}`,
    text: "hello",
    truncated: false,
    savedAt: NOW,
    fresh: NOW,
    pinned: false,
    position: 0,
    ...over,
  }) satisfies SavedItem;

const answers = (response: Response) => (async () => response) satisfies Fetch;

const fails = (async () => {
  throw new TypeError("Failed to fetch");
}) satisfies Fetch;

describe("saved reading text", () => {
  it("caps text and titles and removes NULs", () => {
    expect(cleanText("a\u0000b")).toBe("ab");
    expect(cleanText("x".repeat(MAX_TEXT + 10))).toHaveLength(MAX_TEXT);
    expect(cleanTitle("  many\n\tspaces  ")).toBe("many spaces");
    expect(cleanTitle("   ")).toBe("Untitled");
    expect(cleanTitle("t".repeat(400))).toHaveLength(120);
  });

  it("clamps a normalized position", () => {
    expect(clampPosition(-2)).toBe(0);
    expect(clampPosition(2)).toBe(1);
    expect(clampPosition(0.42)).toBeCloseTo(0.42);
    expect(clampPosition(Number.NaN)).toBe(0);
    expect(clampPosition(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("keeps the reading voice and drops tool noise", () => {
    const text = chatTextOf([
      { role: "user", text: "  what is left  " },
      { role: "tool", text: "Ran pnpm check" },
      { role: "assistant", text: "Three things." },
      { role: "assistant", text: "   " },
    ]);

    expect(text).toBe("You\nwhat is left\n\nRaiden\nThree things.");
  });

  it("keeps the newest messages of a long chat and says it was cut", () => {
    const text = chatTextOf(
      Array.from({ length: 40 }, (_, index) => ({
        role: "assistant",
        text: `message ${index} ${"x".repeat(1000)}`,
      })),
    );

    const kept = keptText("chat", text);

    expect(kept).toHaveLength(MAX_TEXT);
    expect(kept).toContain("message 39 ");
    expect(kept).not.toContain("message 0 ");
    expect(wasTruncated(text)).toBe(true);
  });

  it("keeps the start of a long Box text", () => {
    expect(keptText("box", `first ${"x".repeat(MAX_TEXT)} last`)).toMatch(/^first /u);
  });

  it("sizes text in bytes", () => {
    expect(bytesOf("abc")).toBe(3);
    expect(bytesOf("é")).toBe(2);
  });
});

describe("bounded saved items", () => {
  it("orders pinned first, then newest saved", () => {
    const items = [
      item("a", { savedAt: NOW - 30 }),
      item("b", { savedAt: NOW - 10, pinned: true }),
      item("c", { savedAt: NOW - 20 }),
    ];

    expect(readingOrder(items, NOW).map((each) => each.id)).toStrictEqual(["b", "c", "a"]);
  });

  it("expires unpinned copies and keeps pinned ones", () => {
    const old = NOW - EXPIRY_MS - 1;

    expect(readingOrder([item("old", { savedAt: old })], NOW)).toHaveLength(0);
    expect(readingOrder([item("kept", { savedAt: old, pinned: true })], NOW)).toHaveLength(1);
  });

  it("reports the next expiry", () => {
    expect(expiresAt([item("a")], NOW)).toBe(NOW + EXPIRY_MS);
    expect(expiresAt([item("a", { savedAt: NOW - 1000 })], NOW)).toBe(NOW - 1000 + EXPIRY_MS);
    expect(expiresAt([item("a", { pinned: true })], NOW)).toBe(NOW + EXPIRY_MS);
  });

  it("caps the count", () => {
    const items = Array.from({ length: MAX_ITEMS + 5 }, (_, index) =>
      item(`i${index}`, { savedAt: NOW - index }),
    );

    expect(bounded(items)).toHaveLength(MAX_ITEMS);
  });

  it("caps total bytes and drops the oldest first", () => {
    const big = "x".repeat(600_000);

    const items = [
      item("newest", { text: big, savedAt: NOW }),
      item("middle", { text: big, savedAt: NOW - 1 }),
      item("oldest", { text: big, savedAt: NOW - 2 }),
    ];

    const kept = bounded(items);

    expect(kept.map((each) => each.id)).toStrictEqual(["newest", "middle"]);
    expect(kept.reduce((sum, each) => sum + bytesOf(each.text), 0)).toBeLessThan(MAX_BYTES);
  });
});

describe("box snapshots", () => {
  it("accepts the contract's detail and rejects anything else", () => {
    const snapshot = snapshotOf({ id: "box_dd02b959fc244910", title: "Notes", text: "body" });

    expect(Option.getOrUndefined(snapshot)).toStrictEqual({
      id: "box_dd02b959fc244910",
      title: "Notes",
      text: "body",
    });

    for (const detail of [
      undefined,
      null,
      "text",
      { id: "box_1", title: "Notes" },
      { id: "bad id!", title: "Notes", text: "body" },
      { id: "box_1", title: 1, text: "body" },
      { id: "box_1", title: "Notes", text: "   " },
    ]) {
      expect(Option.isNone(snapshotOf(detail)), JSON.stringify(detail)).toBe(true);
    }
  });
});

describe("the iOS bridge payload", () => {
  it("carries milliseconds, normalized positions and the soonest expiry", () => {
    const payload = bridgePayload(
      [item("a", { position: 3 }), item("box_1", { kind: "box", pinned: true, position: 0.25 })],
      NOW,
    );

    expect(payload.type).toBe("snapshot");
    expect(payload.items.map((each) => each.id)).toStrictEqual(["box_1", "a"]);
    expect(payload.items[0]?.position).toBe(0.25);
    expect(payload.items[1]?.position).toBe(1);
    expect(payload.items[1]?.kind).toBe("chat");
    expect(payload.expiresAt).toBe(NOW + EXPIRY_MS);
  });

  it("stays under two megabytes", () => {
    const items = Array.from({ length: MAX_ITEMS }, (_, index) =>
      item(`i${index}`, { text: "x".repeat(MAX_TEXT), savedAt: NOW - index }),
    );

    const payload = bridgePayload(items, NOW);

    expect(bytesOf(JSON.stringify(payload))).toBeLessThanOrEqual(2 * 1024 * 1024);

    const oversized = bridgePayload(
      [item("huge", { text: "x".repeat(3 * 1024 * 1024) }), item("small")],
      NOW,
    );

    expect(oversized.items.map((each) => each.id)).toStrictEqual(["small"]);
    expect(bytesOf(JSON.stringify(oversized))).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe("reach", () => {
  it("reads the validated principal from health", async () => {
    const reach = await reachOf(
      ORIGIN,
      answers(Response.json({ name: "raiden", principal: "a1b2c3d4e5f60718" })),
    );

    expect(reach).toStrictEqual({ kind: "online", principal: "a1b2c3d4e5f60718" });
  });

  it("stays online without a principal, so saves stay closed", async () => {
    const reach = await reachOf(ORIGIN, answers(Response.json({ name: "raiden" })));

    expect(reach).toStrictEqual({ kind: "online", principal: undefined });
  });

  it("keeps copies when the server answers without confirming identity", async () => {
    for (const status of [404, 408, 425, 429]) {
      const reach = await reachOf(ORIGIN, answers(Response.json({ error: "slow" }, { status })));

      expect(reach, String(status)).toStrictEqual({ kind: "uncertain", status });
      expect(mayReadSaved(reach)).toBe(false);
    }

    const malformed = await reachOf(ORIGIN, answers(new Response("not json", { status: 200 })));

    expect(malformed).toStrictEqual({ kind: "uncertain", status: 200 });
  });

  it("only a positive refusal or a login redirect counts as denied", async () => {
    for (const status of [401, 403]) {
      expect(await reachOf(ORIGIN, answers(Response.json({}, { status })))).toStrictEqual({
        kind: "denied",
        status,
      });
    }
  });

  it("keeps reading saved copies while offline, unreachable or failing", () => {
    expect(mayReadSaved({ kind: "offline" })).toBe(true);
    expect(mayReadSaved({ kind: "unreachable" })).toBe(true);
    expect(mayReadSaved({ kind: "failing", status: 503 })).toBe(true);
    expect(mayReadSaved({ kind: "denied", status: 401 })).toBe(false);
    expect(mayReadSaved({ kind: "online", principal: "p" })).toBe(false);
  });

  it("marks text that had to be cut", () => {
    expect(wasTruncated("short")).toBe(false);
    expect(wasTruncated("x".repeat(MAX_TEXT))).toBe(false);
    expect(wasTruncated("x".repeat(MAX_TEXT + 1))).toBe(true);
  });

  it("treats 401 and 403 as a refusal, not as offline", async () => {
    for (const status of [401, 403]) {
      const reach = await reachOf(ORIGIN, answers(Response.json({ error: "no" }, { status })));

      expect(reach).toStrictEqual({ kind: "denied", status });
    }
  });

  it("treats a redirect to the Access login as a refusal", async () => {
    const reach = await reachOf(
      ORIGIN,
      answers(Response.redirect("https://raiden.cloudflareaccess.com/cdn-cgi/access/login", 302)),
    );

    expect(reach.kind).toBe("denied");
  });

  it("keeps a key outage out of the sign-out path", async () => {
    const reach = await reachOf(ORIGIN, answers(Response.json({ error: "keys" }, { status: 503 })));

    expect(reach).toStrictEqual({ kind: "failing", status: 503 });
  });

  it("calls a failed request unreachable rather than a refusal", async () => {
    expect(await reachOf(ORIGIN, fails)).toStrictEqual({ kind: "unreachable" });
  });

  it("words each state for the reader", () => {
    const notices: ReadonlyArray<[Reach, string]> = [
      [{ kind: "offline" }, "This device is offline"],
      [{ kind: "unreachable" }, "server isn't answering"],
      [{ kind: "failing", status: 503 }, "answered 503"],
      [{ kind: "uncertain", status: 429 }, "without confirming your sign-in"],
      [{ kind: "denied", status: 401 }, "Sign in to raiden"],
      [{ kind: "online", principal: undefined }, ""],
    ];

    for (const [reach, expected] of notices) {
      expect(reachNotice(reach)).toContain(expected);
    }
  });
});

const ONLINE: Reach = { kind: "online", principal: "a1b2c3d4e5f60718" };

const FAILING: Reach = { kind: "failing", status: 503 };

const settledAfter = async (live: boolean, answers: ReadonlyArray<Reach>) => {
  const left = [...answers];
  const settling = confirmedReach(async () => left.shift() ?? ONLINE, live);

  await vi.advanceTimersByTimeAsync(CONFIRM_MS);

  return { kind: (await settling).kind, unused: left.length };
};

describe("leaving the live app", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays live through one failed check and leaves after two", async () => {
    expect(await settledAfter(true, [FAILING, ONLINE])).toEqual({ kind: "online", unused: 0 });
    expect(await settledAfter(true, [FAILING, FAILING])).toEqual({ kind: "failing", unused: 0 });
  });

  it("acts at once on a refusal, or when it was not live", async () => {
    const denied: Reach = { kind: "denied", status: 401 };

    expect(await settledAfter(true, [denied, ONLINE])).toEqual({ kind: "denied", unused: 1 });
    expect(await settledAfter(false, [FAILING, ONLINE])).toEqual({ kind: "failing", unused: 1 });
  });
});
