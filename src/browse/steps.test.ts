import { Option, Result, flow } from "effect";
import { describe, expect, it } from "vitest";
import { PREVIEW_PARAM } from "../session/preview.ts";
import {
  MAX_ACTIONS,
  clipTimings,
  decodeBrowseArgs,
  describe as describeAction,
  keyPressOf,
  refOf,
  targetName,
  withoutToken,
} from "./steps.ts";

const fits = flow(decodeBrowseArgs, Result.isSuccess);

const many = (count: number) => Array.from({ length: count }, () => ({ do: "snapshot" }));

describe("browse arguments", () => {
  it("accept every action and both kinds of target", () => {
    expect(
      fits({
        target: "https://example.com/a?b=1",
        actions: [
          { do: "snapshot" },
          { do: "click", element: "e1" },
          { do: "fill", element: "#email", text: "a@b.c" },
          { do: "fill", element: "@e2", text: "" },
          { do: "press", key: "Enter" },
          { do: "press", key: "Control+a", element: "e2" },
          { do: "waitFor", element: ".done" },
          { do: "waitFor", text: "Saved" },
          { do: "waitFor", ms: 500 },
          { do: "scroll", element: "e3" },
          { do: "scroll", y: 600 },
          { do: "scroll", x: -20, y: 0 },
          { do: "viewport", width: 390, height: 844 },
        ],
        capture: "video",
      }),
    ).toBe(true);
    expect(fits({ target: { port: 5173 } })).toBe(true);
    expect(fits({ target: { port: 3000, path: "/settings?tab=2" }, capture: "none" })).toBe(true);
    expect(fits({})).toBe(true);
  });

  it("reject ports raiden can't preview", () => {
    expect(fits({ target: { port: 80 } })).toBe(false);
    expect(fits({ target: { port: 8080 } })).toBe(false);
    expect(fits({ target: { port: 70_000 } })).toBe(false);
    expect(fits({ target: { port: 5173.5 } })).toBe(false);
  });

  it("reject targets that are neither a web URL nor a preview", () => {
    expect(fits({ target: "file:///etc/passwd" })).toBe(false);
    expect(fits({ target: "example.com" })).toBe(false);
    expect(fits({ target: { port: 5173, path: "settings" } })).toBe(false);
    expect(fits({ target: { port: 5173, path: "/a b" } })).toBe(false);
  });

  it("reject unknown actions and out-of-range values", () => {
    expect(fits({ actions: [{ do: "hover", element: "e1" }] })).toBe(false);
    expect(fits({ actions: [{ do: "click" }] })).toBe(false);
    expect(fits({ actions: [{ do: "click", element: "" }] })).toBe(false);
    expect(fits({ actions: [{ do: "press", key: "Hyper+a" }] })).toBe(false);
    expect(fits({ actions: [{ do: "press", key: "Enter+a" }] })).toBe(false);
    expect(fits({ actions: [{ do: "waitFor", ms: 60_000 }] })).toBe(false);
    expect(fits({ actions: [{ do: "viewport", width: 100, height: 800 }] })).toBe(false);
    expect(fits({ capture: "gif" })).toBe(false);
  });

  it(`reject more than ${MAX_ACTIONS} actions`, () => {
    expect(fits({ actions: many(MAX_ACTIONS) })).toBe(true);
    expect(fits({ actions: many(MAX_ACTIONS + 1) })).toBe(false);
  });
});

describe("keyPressOf", () => {
  it("reads named keys, characters, and chords", () => {
    expect(keyPressOf("Enter")).toEqual(
      Option.some({ key: "Enter", code: "Enter", keyCode: 13, text: "\r", modifiers: 0 }),
    );
    expect(keyPressOf("Space")).toEqual(
      Option.some({ key: " ", code: "Space", keyCode: 32, text: " ", modifiers: 0 }),
    );
    expect(keyPressOf("a")).toEqual(
      Option.some({ key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 0 }),
    );
    expect(keyPressOf("7")).toEqual(
      Option.some({ key: "7", code: "Digit7", keyCode: 55, text: "7", modifiers: 0 }),
    );
    expect(keyPressOf("Shift+A")).toEqual(
      Option.some({ key: "A", code: "KeyA", keyCode: 65, text: "A", modifiers: 8 }),
    );
    expect(keyPressOf("Control+Shift+Control+z")).toEqual(
      Option.some({ key: "z", code: "KeyZ", keyCode: 90, text: "", modifiers: 10 }),
    );
  });

  it("reads plus as a key", () => {
    expect(keyPressOf("+")).toEqual(
      Option.some({ key: "+", code: "", keyCode: 0, text: "+", modifiers: 0 }),
    );
    expect(keyPressOf("Control++")).toEqual(
      Option.some({ key: "+", code: "", keyCode: 0, text: "", modifiers: 2 }),
    );
  });

  it("refuses what it can't press", () => {
    expect(keyPressOf("")).toEqual(Option.none());
    expect(keyPressOf("ab")).toEqual(Option.none());
    expect(keyPressOf("Control+")).toEqual(Option.none());
    expect(keyPressOf("Super+a")).toEqual(Option.none());
  });
});

describe("refOf", () => {
  it("reads refs with or without @ and ignores selectors", () => {
    expect(refOf("e3")).toEqual(Option.some("e3"));
    expect(refOf(" @e12 ")).toEqual(Option.some("e12"));
    expect(refOf("#e3")).toEqual(Option.none());
    expect(refOf("button.e3")).toEqual(Option.none());
    expect(refOf("e123456")).toEqual(Option.none());
  });
});

describe("page names", () => {
  it("drop the preview token from URLs", () => {
    expect(
      withoutToken(`https://p.preview.raiden.test/settings?${PREVIEW_PARAM}=secret&tab=2`),
    ).toBe("https://p.preview.raiden.test/settings?tab=2");
    expect(withoutToken("not a url")).toBe("not a url");
  });

  it("name targets for the transcript", () => {
    expect(targetName("https://example.com/")).toBe("https://example.com/");
    expect(targetName({ port: 5173 })).toBe("preview :5173/");
    expect(targetName({ port: 3000, path: "/settings" })).toBe("preview :3000/settings");
  });

  it("describe each action", () => {
    expect(describeAction({ do: "press", key: "Enter", element: "e2" })).toBe("press Enter on e2");
    expect(describeAction({ do: "waitFor", text: "Saved" })).toBe('wait for text "Saved"');
    expect(describeAction({ do: "scroll", y: 300 })).toBe("scroll by 0,300");
  });
});

describe("clipTimings", () => {
  it("holds each frame until the next, within bounds", () => {
    expect(clipTimings([10, 10.1, 10.11, 15])).toEqual([100, 40, 2000, 1000]);
    expect(clipTimings([])).toEqual([]);
  });

  it("keeps a clip within 30 seconds", () => {
    const timings = clipTimings(Array.from({ length: 100 }, (_, index) => index));

    expect(timings.reduce((sum, each) => sum + each, 0)).toBeLessThanOrEqual(30_000);
    expect(timings.every((each) => each >= 40)).toBe(true);
  });
});
