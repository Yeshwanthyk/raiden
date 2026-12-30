import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { fallbackBlocks, FeedBlock, FeedCard, payload, WatchInput } from "./feed.ts";
import type { FeedBlock as Block, FeedCard as Card, FeedKind, FeedSource } from "./feed.ts";

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeBlock = Schema.decodeUnknownSync(Schema.fromJsonString(FeedBlock));
const encodeBlock = Schema.encodeSync(Schema.fromJsonString(FeedBlock));
const decodeCard = Schema.decodeUnknownSync(Schema.fromJsonString(FeedCard));

const blocks: ReadonlyArray<Block> = [
  {
    kind: "context",
    label: "Pull request",
    sublabel: "#42",
    url: "https://github.com/acme/web/pull/42",
    route: "/pr/42",
  },
  {
    kind: "diff",
    rows: [
      { label: "title", from: "Old title", to: "New title", avatar: "https://example.com/a.png" },
    ],
  },
  {
    kind: "list",
    heading: "Checks",
    items: [
      {
        id: "check-1",
        title: "Unit tests",
        meta: "2m",
        status: "open",
        url: "https://example.com/checks/1",
        route: "/checks/1",
        detail: "Running",
      },
    ],
  },
  {
    kind: "metrics",
    items: [
      { label: "Files", value: "4", tone: "neutral" },
      { label: "Added", value: "120", tone: "good" },
      { label: "Warnings", value: "2", tone: "warn" },
      { label: "Risk", value: "low", tone: "risk" },
    ],
  },
  {
    kind: "quote",
    author: "Alice",
    text: "Looks good to me.",
    meta: "Approved",
  },
  {
    kind: "draft",
    label: "Review",
    field: "body",
    text: "Ship it.",
    status: "Draft, not posted",
  },
  { kind: "summary", text: "Everything passed." },
  {
    kind: "visual",
    format: "chart",
    title: "Latency",
    source: "== bar Latency\nunit: ms\np50: 120",
  },
];

const source = {
  server: "github",
  revision: "r1",
  read: "get_pr",
  args: JSON.stringify({ number: 42 }),
} satisfies FeedSource;

const baseCard = {
  id: "card-1",
  target: "thread",
  rule: "pull-request",
  revision: 1,
  version: 2,
  run: "run-1",
  at: 1_800_000_000_000,
  until: 1_800_000_600_000,
  title: "PR #42",
  app: "github",
  blocks: [{ kind: "summary", text: "Ready to merge." }],
  draft: "LGTM",
  args: JSON.stringify({ number: 42 }),
  fingerprint: "fp-1",
  status: "open",
  result: "waiting",
  rating: null,
} satisfies Omit<Card, "kind" | "source">;

const cardOf = (overrides: Partial<Card>) =>
  decodeCard(JSON.stringify({ ...baseCard, ...overrides }));

describe("WatchInput", () => {
  it("bounds ignored field paths and still accepts sources without them", () => {
    const accepts = (ignore: ReadonlyArray<string>) => Schema.is(WatchInput)({ ...source, ignore });

    expect(Schema.is(WatchInput)(source)).toBe(true);
    expect(accepts(["fetchedAt", "items.*.updatedAt", "*.count"])).toBe(true);

    for (const path of ["", "*", "items.*", ".a", "a.", "a..b", "a*", "a b", "x".repeat(121)]) {
      expect(accepts([path]), path).toBe(false);
    }

    expect(accepts([])).toBe(false);
    expect(accepts(Array.from({ length: 11 }, (_, i) => `field${i}`))).toBe(false);
  });
});

describe("FeedBlock", () => {
  it("decodes and encodes every block variant", () => {
    for (const block of blocks) {
      expect(decodeBlock(JSON.stringify(block))).toStrictEqual(block);
      expect(parseJson(encodeBlock(block))).toStrictEqual(block);
    }
  });

  it("rejects malformed blocks", () => {
    expect(Schema.is(FeedBlock)({ kind: "summary", text: "" })).toBe(false);
    expect(Schema.is(FeedBlock)({ kind: "metrics", items: [] })).toBe(false);
    expect(
      Schema.is(FeedBlock)({
        kind: "list",
        items: Array.from({ length: 31 }, () => ({ title: "Item" })),
      }),
    ).toBe(false);
    expect(Schema.is(FeedBlock)({ kind: "diff", rows: [] })).toBe(false);
  });
});

describe("FeedCard", () => {
  it("rejects empty blocks", () => {
    expect(Schema.is(FeedCard)({ ...baseCard, kind: "watch", source, blocks: [] })).toBe(false);
    expect(() => cardOf({ kind: "task", blocks: [] })).toThrow();
  });

  it("accepts watch cards with a source and non-watch cards without one", () => {
    const watch = cardOf({ kind: "watch", source });

    expect(watch.kind).toBe("watch");
    expect(watch.source).toStrictEqual(source);

    for (const kind of ["task", "check", "reminder"] satisfies ReadonlyArray<FeedKind>) {
      const card = cardOf({ kind });

      expect(card.kind).toBe(kind);
      expect(card.source).toBeUndefined();
    }
  });

  it("rejects missing blocks", () => {
    const { blocks: _blocks, ...withoutBlocks } = baseCard;

    expect(() => decodeCard(JSON.stringify({ ...withoutBlocks, kind: "task" }))).toThrow();
  });
});

describe("payload", () => {
  it("returns undefined for non-watch cards even with args", () => {
    for (const kind of ["task", "check", "reminder"] satisfies ReadonlyArray<FeedKind>) {
      expect(payload(cardOf({ kind, args: JSON.stringify({ text: "hello" }) }))).toBeUndefined();
    }
  });

  it("returns undefined for watch cards without a source", () => {
    expect(
      payload(cardOf({ kind: "watch", args: JSON.stringify({ number: 42 }) })),
    ).toBeUndefined();
  });

  it("keeps watch payload and draft field behavior", () => {
    expect(payload(cardOf({ kind: "watch", source }))).toStrictEqual({ number: 42 });

    const action = {
      ...source,
      action: {
        tool: "comment_pr",
        revision: "r1",
        args: JSON.stringify({ number: 42 }),
        field: "body",
      },
    };

    expect(payload(cardOf({ kind: "watch", source: action, draft: "Ship it." }))).toStrictEqual({
      number: 42,
      body: "Ship it.",
    });
  });
});

describe("fallbackBlocks", () => {
  it("uses a draft block for watches", () => {
    expect(fallbackBlocks("watch", "  Draft text  ", "body")).toStrictEqual([
      {
        kind: "draft",
        field: "body",
        text: "Draft text",
        status: "Draft, not posted",
      },
    ]);
    expect(fallbackBlocks("watch", "   ")).toStrictEqual([
      { kind: "draft", text: "No details.", status: "Draft, not posted" },
    ]);
  });

  it("uses a summary block for other kinds", () => {
    expect(fallbackBlocks("task", "  Done  ")).toStrictEqual([{ kind: "summary", text: "Done" }]);
    expect(fallbackBlocks("check", "")).toStrictEqual([{ kind: "summary", text: "No details." }]);
    expect(fallbackBlocks("reminder", "Remember")).toStrictEqual([
      { kind: "summary", text: "Remember" },
    ]);
  });
});
