import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWarmViews } from "./live.ts";
import { composerFor, createComposer } from "./tiles.tsx";

const endpoint = (session: string) => ({ base: "https://raiden.test", session, headers: {} });

const IMAGE = { file: "original.png", name: "Original", type: "image/png", kind: "image" } as const;

const NEXT = { file: "next.png", name: "Next", type: "image/png", kind: "image" } as const;

describe("session composer ownership", () => {
  it("retains identity across switches without sharing text or files", () => {
    const a = composerFor(endpoint("composer-a"));
    const b = composerFor(endpoint("composer-b"));

    a.setText("A draft");
    a.restore([IMAGE]);
    b.setText("B draft");
    expect(composerFor(endpoint("composer-a"))).toBe(a);
    expect(a.snapshot().text).toBe("A draft");
    expect(b.snapshot().text).toBe("B draft");
    expect(b.snapshot().held).toEqual([]);
  });

  it("a delayed success cannot clear newer edits or attachments; one send owns one completion", () => {
    const a = createComposer(endpoint("send"));

    a.setText("first");
    a.restore([IMAGE]);

    const sending = a.begin();

    expect(sending?.files).toEqual([IMAGE.file]);
    expect(a.begin()).toBeUndefined();
    a.setText("newer");
    a.restore([NEXT]);
    sending?.finish();
    sending?.finish("late duplicate failure");
    expect(a.snapshot().text).toBe("newer");
    expect(a.snapshot().held.map(({ file }) => file)).toEqual([NEXT.file]);
    expect(a.snapshot().note).toBeUndefined();
  });

  it("a rejected send restores its text before any newer edits and retains both attachment sets", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 80 }).filter((text) => text.trim() !== ""),
        fc.string({ maxLength: 80 }),
        (text, newer) => {
          const a = createComposer(endpoint("failure"));

          a.setText(text);
          a.restore([IMAGE]);

          const sending = a.begin();

          a.setText(newer);
          a.restore([NEXT]);
          sending?.finish("offline");
          expect(a.snapshot().text).toBe(
            [text.trim(), newer].filter((part) => part !== "").join("\n\n"),
          );
          expect(a.snapshot().held.map(({ file }) => file)).toEqual([IMAGE.file, NEXT.file]);
          expect(a.snapshot().sending).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("an unchanged failed send retries with the original idempotency key", () => {
    const a = createComposer(endpoint("retry"));

    a.setText("retry me");

    const first = a.begin();

    expect(first).toBeDefined();
    first?.finish("offline");
    expect(a.begin()?.key).toBe(first?.key);
  });
});

describe("warm session retention", () => {
  it("keeps history visibility and reading position, evicts least recently used entries", () => {
    const cache = createWarmViews(2);
    const a = cache.get(endpoint("a"));

    a.merge({ greeting: "A cached view" });
    a.remember({ top: 420, pinned: false });
    a.rememberHistory(123);
    cache.get(endpoint("b"));
    expect(cache.get(endpoint("a"))).toBe(a);
    cache.get(endpoint("c"));
    expect(cache.size()).toBe(2);
    expect({ ...cache.get(endpoint("a")).snapshot(), ...a.position() }).toMatchObject({
      view: { greeting: "A cached view" },
      scroll: { top: 420, pinned: false },
      reached: 123,
    });
    expect(cache.get(endpoint("b")).snapshot().view).toBeUndefined();
  });

  it("retains merged transcript history and notifies the currently subscribed owner", () => {
    const cache = createWarmViews();
    const a = cache.get(endpoint("history-a"));
    const b = cache.get(endpoint("history-b"));
    let updates = 0;

    const unsubscribe = a.subscribe(() => {
      updates += 1;
    });

    a.merge({
      entries: [{ id: 1, kind: "message", model: [{ role: "assistant", content: "older A" }] }],
      docs: {},
    });
    unsubscribe();
    a.merge({
      entries: [{ id: 2, kind: "message", model: [{ role: "assistant", content: "new A" }] }],
      before: 1,
      docs: {},
    });
    b.merge({
      entries: [{ id: 1, kind: "message", model: [{ role: "assistant", content: "only B" }] }],
      docs: {},
    });
    expect(updates).toBe(1);
    expect(cache.get(endpoint("history-a")).snapshot().history?.items).toHaveLength(2);
    expect(b.snapshot().history?.items).toHaveLength(1);
    expect(JSON.stringify(a.snapshot().history)).not.toContain("only B");
  });

  it("switches and trims using cached accounting without revisiting retained payloads", () => {
    const cache = createWarmViews();
    const a = cache.get(endpoint("account-a"));

    const shared = {
      payload: Array.from({ length: 1000 }, (_, index) => ({ text: `${index}:payload` })),
    };

    a.merge({ shared });
    cache.get(endpoint("account-b")).merge({ shared });

    const before = cache.accounting();

    for (let index = 0; index < 20; index += 1) {
      cache.get(endpoint(index % 2 === 0 ? "account-a" : "account-b"));
      cache.trim();
    }

    expect(cache.accounting()).toEqual(before);
    a.merge({ shared, streaming: { text: "next frame" } });
    expect(cache.accounting().measuredObjects - before.measuredObjects).toBe(2);
    expect(cache.accounting().bytes).toBeGreaterThan(before.bytes);
  });

  it("releases an oversized warm view instead of retaining it outside the byte budget", () => {
    const cache = createWarmViews(6, 1000);
    const a = cache.get(endpoint("huge"));

    a.merge({ text: "x".repeat(1001) });
    cache.trim();
    expect(cache.size()).toBe(0);
    expect(cache.get(endpoint("huge"))).not.toBe(a);
  });
});
