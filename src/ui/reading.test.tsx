import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeDraft } from "./annotate.ts";
import { quoteReading, readingIndex, stableCaptains, wrapIndex } from "./reading.tsx";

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

  it("keeps traversal stable across arbitrary activity order", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.string()), (ids) => {
        const order = stableCaptains([], ids);
        expect(stableCaptains(order, ids.toReversed())).toEqual(order);
        expect(stableCaptains(order, [])).toEqual([]);
      }),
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

  it("retains surviving Captains and appends new ones without reordering", () => {
    expect(stableCaptains(["b", "a", "c"], ["z", "a", "b", "d"])).toEqual(["b", "a", "d", "z"]);
  });

  it("wraps Captain navigation circularly at both ends", () => {
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, -1, 3)).toBe(2);
    expect(wrapIndex(-1, 1, 3)).toBe(0);
    expect(wrapIndex(-1, -1, 3)).toBe(2);
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });
});
