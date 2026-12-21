import { Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  boxSnapshotOf,
  boxSnapshotTag,
  decodeSnapshotMessage,
  SNAPSHOT_BRIDGE,
  SNAPSHOT_TEXT_CHARS,
  SNAPSHOT_TITLE_CHARS,
  parentOrigin,
  snapshotText,
  snapshotTitle,
} from "./box-snapshot.ts";

const APP_ORIGIN = "https://box_one-app.preview.raiden.test";

const SHELL = "https://raiden.test";

const TAG = boxSnapshotTag(SHELL);

const FRAME = { name: "current frame" };

const STALE_FRAME = { name: "stale frame" };

const AT = 1_700_000_000_000;

const message = (text: string) => ({
  source: SNAPSHOT_BRIDGE,
  type: "snapshot",
  title: "Notes",
  text,
  capturedAt: AT,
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

    expect(detail).toStrictEqual({
      id: "box_one",
      title: "Notes",
      text: "Hello\nWorld",
      capturedAt: AT,
    });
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
          capturedAt: AT,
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
          capturedAt: AT,
        },
      },
      { id: "box_one", origin: APP_ORIGIN, source: FRAME },
    );

    expect(detail?.text.startsWith("<b>bold</b> ?raiden_preview=…")).toBe(true);
    expect(detail?.text).not.toContain("SECRET");
    expect(detail?.text.length).toBe(SNAPSHOT_TEXT_CHARS);
    expect(detail?.capturedAt).toBe(AT);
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
      expect(TAG).not.toContain(forbidden);
    }

    expect(TAG).toContain("innerText");
    expect(TAG).toContain("window.parent === window");
    expect(TAG).toContain("event.source !== window.parent");
    expect(TAG).toContain("MutationObserver");
    expect(TAG).toContain("visibilityState");
    expect(TAG).toContain("getClientRects");
    expect(TAG).not.toContain("referrer");
    expect(TAG).not.toContain("parentOrigin");
    expect(TAG).toContain("capturedAt");
    expect(TAG).not.toContain('"*"');
  });
});

describe("box snapshot bridge trust", () => {
  it("names only the configured shell as the parent it will talk to", () => {
    const tag = boxSnapshotTag(SHELL);

    expect(tag).toContain(`const PARENT = "${SHELL}"`);
    expect(tag).toContain("event.origin !== PARENT");
    expect(tag).not.toContain("https://elsewhere.test");
    expect(boxSnapshotTag("https://elsewhere.test")).not.toContain(SHELL);
  });

  it("accepts only a configured https origin, or http on loopback", () => {
    expect(parentOrigin("https://raiden-dev.yeshyendamuri.dev")).toBe(
      "https://raiden-dev.yeshyendamuri.dev",
    );
    expect(parentOrigin("http://localhost:5173")).toBe("http://localhost:5173");
    expect(parentOrigin("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173");
    expect(parentOrigin("https://raiden.test/")).toBeUndefined();
    expect(parentOrigin("http://raiden.test")).toBeUndefined();
    expect(parentOrigin("javascript:alert(1)")).toBeUndefined();
    expect(parentOrigin("")).toBeUndefined();
    expect(parentOrigin(undefined)).toBeUndefined();
  });
});

describe("box snapshot capture time", () => {
  it("requires a capture time and ignores one from the future", () => {
    const bound = { id: "box_one", origin: APP_ORIGIN, source: FRAME };

    expect(
      boxSnapshotOf(
        {
          origin: APP_ORIGIN,
          source: FRAME,
          data: { source: SNAPSHOT_BRIDGE, type: "snapshot", title: "Notes", text: "x" },
        },
        bound,
      ),
    ).toBeUndefined();

    expect(
      boxSnapshotOf(
        {
          origin: APP_ORIGIN,
          source: FRAME,
          data: { ...message("x"), capturedAt: 0 },
        },
        bound,
      ),
    ).toBeUndefined();

    const future = boxSnapshotOf(
      {
        origin: APP_ORIGIN,
        source: FRAME,
        data: { ...message("x"), capturedAt: Date.now() + 86_400_000 },
      },
      bound,
    );

    expect(future?.capturedAt).toBeLessThanOrEqual(Date.now() + 60_000);
  });
});
