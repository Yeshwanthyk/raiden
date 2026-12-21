import { Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  BOX_SNAPSHOT_TAG,
  boxSnapshotOf,
  decodeSnapshotMessage,
  SNAPSHOT_BRIDGE,
  SNAPSHOT_TEXT_CHARS,
  SNAPSHOT_TITLE_CHARS,
  snapshotText,
  snapshotTitle,
} from "./box-snapshot.ts";

const APP_ORIGIN = "https://box_one-app.preview.raiden.test";

const FRAME = { name: "current frame" };

const STALE_FRAME = { name: "stale frame" };

const message = (text: string) => ({
  source: SNAPSHOT_BRIDGE,
  type: "snapshot",
  title: "Notes",
  text,
});

describe("box snapshot text", () => {
  it("keeps readable lines and drops control and bidi characters", () => {
    expect(snapshotText("Notes\r\n\r\n\r\n\r\nA  list\t of items\u202e")).toBe(
      "Notes\n\nA list of items",
    );
  });

  it("redacts preview and auth query parameters", () => {
    const text = snapshotText(
      "open https://box-app.preview.raiden.test/?raiden_preview=SECRET1 and /x?t=SECRET2&token=SECRET3&ok=1",
    );

    expect(text).not.toContain("SECRET");
    expect(text).toContain("?raiden_preview=…");
    expect(text).toContain("?t=…");
    expect(text).toContain("&token=…");
    expect(text).toContain("&ok=1");
  });

  it("bounds text and titles", () => {
    const long = snapshotText("a".repeat(SNAPSHOT_TEXT_CHARS + 50));

    expect(long.length).toBe(SNAPSHOT_TEXT_CHARS);
    expect(long.endsWith("…")).toBe(true);

    const title = snapshotTitle(`Notes\n${"b".repeat(SNAPSHOT_TITLE_CHARS + 50)}`);

    expect(title.length).toBe(SNAPSHOT_TITLE_CHARS);
    expect(title.startsWith("Notes b")).toBe(true);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("box snapshot messages", () => {
  it("accepts a snapshot from the current frame of this Box", () => {
    const detail = boxSnapshotOf(
      { origin: APP_ORIGIN, source: FRAME, data: message("Hello\r\nWorld") },
      { id: "box_one", origin: APP_ORIGIN, source: FRAME },
    );

    expect(detail).toStrictEqual({ id: "box_one", title: "Notes", text: "Hello\nWorld" });
  });

  it("ignores another origin, a stale frame and a foreign payload", () => {
    const bound = { id: "box_one", origin: APP_ORIGIN, source: FRAME };

    expect(
      boxSnapshotOf(
        { origin: "https://elsewhere.test", source: FRAME, data: message("Hello") },
        bound,
      ),
    ).toBeUndefined();

    expect(
      boxSnapshotOf({ origin: APP_ORIGIN, source: STALE_FRAME, data: message("Hello") }, bound),
    ).toBeUndefined();

    expect(
      boxSnapshotOf({ origin: APP_ORIGIN, source: null, data: message("Hello") }, bound),
    ).toBeUndefined();

    expect(
      boxSnapshotOf(
        {
          origin: APP_ORIGIN,
          source: FRAME,
          data: { source: "other", type: "snapshot", text: "x" },
        },
        bound,
      ),
    ).toBeUndefined();

    expect(
      boxSnapshotOf(
        { origin: APP_ORIGIN, source: FRAME, data: { source: SNAPSHOT_BRIDGE } },
        bound,
      ),
    ).toBeUndefined();
  });

  it("re-sanitizes and bounds what the app sends", () => {
    expect(
      Option.isSome(
        decodeSnapshotMessage({
          source: SNAPSHOT_BRIDGE,
          type: "snapshot",
          title: "Notes",
          text: "x".repeat(SNAPSHOT_TEXT_CHARS * 2),
          extra: "ignored",
        }),
      ),
    ).toBe(true);

    const detail = boxSnapshotOf(
      {
        origin: APP_ORIGIN,
        source: FRAME,
        data: {
          source: SNAPSHOT_BRIDGE,
          type: "snapshot",
          title: "Notes",
          text: `<b>bold</b> ?raiden_preview=SECRET ${"x".repeat(SNAPSHOT_TEXT_CHARS * 2)}`,
        },
      },
      { id: "box_one", origin: APP_ORIGIN, source: FRAME },
    );

    expect(detail?.text.startsWith("<b>bold</b> ?raiden_preview=…")).toBe(true);
    expect(detail?.text).not.toContain("SECRET");
    expect(detail?.text.length).toBe(SNAPSHOT_TEXT_CHARS);
  });
});

describe("box snapshot bridge source", () => {
  it("only reads rendered text and only posts to its own parent", () => {
    for (const forbidden of [
      "innerHTML",
      "outerHTML",
      "document.write",
      "document.cookie",
      "fetch(",
      "XMLHttpRequest",
      "sendBeacon",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "/_box/",
      "eval(",
      "setAttribute",
    ]) {
      expect(BOX_SNAPSHOT_TAG).not.toContain(forbidden);
    }

    expect(BOX_SNAPSHOT_TAG).toContain("innerText");
    expect(BOX_SNAPSHOT_TAG).toContain("window.parent === window");
    expect(BOX_SNAPSHOT_TAG).toContain("event.source !== window.parent");
    expect(BOX_SNAPSHOT_TAG).toContain("MutationObserver");
    expect(BOX_SNAPSHOT_TAG).toContain("visibilityState");
    expect(BOX_SNAPSHOT_TAG).toContain("getClientRects");
    expect(BOX_SNAPSHOT_TAG).not.toContain("referrer");
  });
});
