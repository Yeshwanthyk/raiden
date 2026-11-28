import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeDraft } from "./annotate.ts";
import { quoteReading, readingIndex, settleNotice, wrapIndex } from "./reading.tsx";

describe("reading motions", () => {
  it("clamps every generated motion to a mounted stop", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.array(fc.constantFrom(-1, 1)),
        (length, keys) => {
          let at = 0;

          for (const direction of keys) {
            at = readingIndex(at, direction, length);
            expect(at).toBeGreaterThanOrEqual(0);
            expect(at).toBeLessThan(length);
          }
        },
      ),
    );
  });

  it("preserves the draft and repeated annotations without sending", () => {
    expect(
      mergeDraft(
        mergeDraft("existing", quoteReading("first\npassage", "note one")),
        quoteReading("second", "note two"),
      ),
    ).toBe("existing\n\n> first\n> passage\n\nnote one\n\n> second\n\nnote two");
  });

  it("wraps Captain navigation circularly at both ends", () => {
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, -1, 3)).toBe(2);
    expect(wrapIndex(-1, 1, 3)).toBe(0);
    expect(wrapIndex(-1, -1, 3)).toBe(2);
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });

  it("reports settle and unsettle status labels for the vim toggle", () => {
    expect(settleNotice(false)).toBe("Settled");
    expect(settleNotice(undefined)).toBe("Settled");
    expect(settleNotice(true)).toBe("Unsettled");
  });
});
