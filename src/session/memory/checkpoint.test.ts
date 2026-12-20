import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildDeterministicCheckpoint,
  checkpointBudget,
  extractRefs,
  validateCheckpoint,
} from "./checkpoint.ts";
import type { MemoryItem } from "./project.ts";

const itemOf = (entryId: number, text: string, origin: MemoryItem["origin"] = "owner") =>
  ({
    entryId,
    part: 0,
    scopeStartId: 1,
    origin,
    kind: origin === "tool" ? "tool_result" : "user",
    toolName: origin === "tool" ? "exec" : null,
    callId: null,
    ts: entryId * 1000,
    text,
    truncated: false,
    attachments: [],
    revision: 0,
  }) satisfies MemoryItem;

describe("session memory checkpoint", () => {
  it("validates source references within [scopeStartId, firstKeptId) and token budget", () => {
    const visibleIds = new Set([2, 3, 4]);

    const ok = validateCheckpoint({
      body: "## Owner goal and constraints\n- [#2] keep prompt cache\n- [#4] add tests",
      scopeStartId: 2,
      firstKeptId: 5,
      visibleIds,
      maxTokens: 200,
    });

    expect(ok).toMatchObject({ ok: true, refs: [2, 4] });

    const outOfRange = validateCheckpoint({
      body: "- [#1] pre-scope\n- [#5] kept-suffix\n- [#99] missing",
      scopeStartId: 2,
      firstKeptId: 5,
      visibleIds,
      maxTokens: 200,
    });

    expect(outOfRange).toEqual({ ok: false, reason: "invalid_ref", badRefs: [1, 5, 99] });

    const overBudget = validateCheckpoint({
      body: "- [#2] ".padEnd(500, "a"),
      scopeStartId: 2,
      firstKeptId: 5,
      visibleIds,
      maxTokens: 20,
    });

    expect(overBudget).toEqual({ ok: false, reason: "over_budget" });
  });

  it("budgets checkpoints against context window, reserve, and kept suffix", () => {
    expect(
      checkpointBudget({
        contextWindow: 200_000,
        reserveTokens: 16_384,
        keepRecentTokens: 20_000,
      }),
    ).toBe(4096);

    expect(
      checkpointBudget({
        contextWindow: 32_000,
        reserveTokens: 16_384,
        keepRecentTokens: 20_000,
      }),
    ).toBe(0);
  });

  it("keeps the newest owner corrections under token pressure and restores their order", () => {
    const items = Array.from({ length: 12 }, (_, index) =>
      itemOf(index + 1, `correction ${index + 1} `.padEnd(220, "x")),
    );

    const tight = buildDeterministicCheckpoint({
      items,
      scopeStartId: 1,
      firstKeptId: 13,
      maxTokens: 220,
    });

    expect(tight).toBeDefined();

    const tightRefs = extractRefs(tight?.body ?? "");

    expect(tightRefs).toContain(12);
    expect(tightRefs).not.toContain(1);
    expect(tightRefs.length).toBeLessThan(12);

    const roomy = buildDeterministicCheckpoint({
      items,
      scopeStartId: 1,
      firstKeptId: 13,
      maxTokens: 4096,
    });

    expect(extractRefs(roomy?.body ?? "")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("always produces valid in-range checkpoints within budget (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.integer({ min: 1, max: 40 }),
            text: fc.string({ minLength: 5, maxLength: 120 }),
            origin: fc.constantFrom("owner", "parent", "child", "box", "assistant", "tool"),
          }),
          { minLength: 1, maxLength: 25 },
        ),
        fc.integer({ min: 1, max: 15 }),
        fc.integer({ min: 16, max: 45 }),
        fc.integer({ min: 40, max: 600 }),
        (rows, scopeStartId, firstKeptId, maxTokens) => {
          const items = rows.map((row) => itemOf(row.id, row.text, row.origin));

          const built = buildDeterministicCheckpoint({
            items,
            scopeStartId,
            firstKeptId,
            maxTokens,
          });

          if (built !== undefined) {
            expect(built.tokens).toBeLessThanOrEqual(maxTokens);

            for (const ref of extractRefs(built.body)) {
              expect(ref).toBeGreaterThanOrEqual(scopeStartId);
              expect(ref).toBeLessThan(firstKeptId);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
