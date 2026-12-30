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

const callOf = (entryId: number, toolName: string, text: string) =>
  ({
    ...itemOf(entryId, `${toolName}(${text})`, "assistant"),
    kind: "tool_call",
    toolName,
    callId: `call-${entryId}`,
  }) satisfies MemoryItem;

const resultOf = (entryId: number, toolName: string, text: string) =>
  ({
    ...itemOf(entryId, text, "tool"),
    toolName,
    callId: `call-${entryId - 1}`,
  }) satisfies MemoryItem;

const sectionsOf = (items: ReadonlyArray<MemoryItem>, maxTokens = 4096) => {
  const built = buildDeterministicCheckpoint({
    items,
    scopeStartId: 1,
    firstKeptId: 10_000,
    maxTokens,
  });

  const [, ...sections] = (built?.body ?? "").split("\n## ");

  return new Map(
    sections.map((section) => {
      const [heading = "", ...lines] = section.split("\n");

      return [heading, lines] as const;
    }),
  );
};

const GOAL = "Owner goal and constraints";

const CORRECTIONS = "Decisions and corrections";

const FILES = "Files changed";

const COMMANDS = "Commands and checks run";

const REPORTS = "Reported by children and Boxes (unverified)";

const busySession = (rounds: number) =>
  Array.from({ length: rounds }, (_, round) => {
    const at = round * 10 + 1;

    return [
      itemOf(at, `${round === 0 ? "First request" : `Correction ${round}`} ${"x".repeat(900)}`),
      callOf(at + 1, "edit", `path="src/file-${round}.ts", edits=[]`),
      resultOf(at + 2, "edit", "Edited."),
      callOf(at + 3, "container", `command="pnpm test file-${round}"`),
      resultOf(at + 4, "container", `${"noise ".repeat(200)}\n[exit 0]`),
      resultOf(at + 5, "grep", `[tool error] ${"bad pattern ".repeat(40)}`),
      itemOf(at + 6, `Child ${round} says done ${"y".repeat(300)}`, "child"),
      { ...itemOf(at + 7, `Next I will ${"z".repeat(300)}`, "assistant"), kind: "assistant" },
    ] satisfies ReadonlyArray<MemoryItem>;
  }).flat();

describe("session memory checkpoint", () => {
  it("lists each changed file once and leaves out changes that failed", () => {
    const sections = sectionsOf([
      itemOf(1, "Fix the parser"),
      callOf(2, "write", String.raw`content="path=\"src/fake.ts\", path=", path="src/parser.ts"`),
      resultOf(3, "write", "Wrote."),
      callOf(4, "edit", 'path="src/refused.ts", edits=[]'),
      resultOf(5, "edit", "[tool error] no match"),
      callOf(6, "edit", 'path="src/parser.ts", edits=[{"oldText":"path=","newText":"b"}]'),
      resultOf(7, "edit", "Edited."),
      callOf(8, "delete", 'path="src/old.ts"'),
      resultOf(9, "delete", "Deleted."),
      callOf(10, "read", 'path="src/only-read.ts"'),
    ]);

    expect(sections.get(FILES)).toEqual([
      "- [#6] (edit) src/parser.ts",
      "- [#8] (delete) src/old.ts",
    ]);
  });

  it("keeps the latest outcome of each command without its output", () => {
    const sections = sectionsOf([
      itemOf(1, "Make the tests pass"),
      callOf(2, "container", 'command="pnpm test"'),
      resultOf(3, "container", "[tool error] 3 failed\n[exit 1]"),
      callOf(4, "container", String.raw`command="pnpm \"lint\""`),
      resultOf(5, "container", "[tool error] a rule\n[exit 2]"),
      callOf(6, "container", 'command="pnpm test"'),
      resultOf(7, "container", "prints [exit 9] itself\n[exit 0]"),
      callOf(8, "container", 'command="make"'),
      resultOf(9, "container", "[tool error] The command exited 0, but its files were lost."),
      callOf(10, "box_exec", 'box="blog", command="ls"'),
      callOf(12, "serve", 'command="vite", port=5173'),
      resultOf(13, "serve", "Serving on 5173."),
    ]);

    expect(sections.get(COMMANDS)).toEqual([
      '- [#4] (container) pnpm "lint" => exit 2',
      "- [#6] (container) pnpm test => exit 0",
      "- [#8] (container) make => exit 0, but the call failed",
      "- [#10] (box_exec blog) ls => no result",
      "- [#12] (serve) vite => ok",
    ]);
  });

  it("shows how a long failed command ended", () => {
    const [line] =
      sectionsOf([
        itemOf(1, "Build it"),
        resultOf(3, "container", `[tool error] ${"log ".repeat(200)}TypeError: boom\n[exit 1]`),
      ]).get("Failed attempts") ?? [];

    expect(line).toMatch(/TypeError: boom \[exit 1\]$/u);
  });

  it("labels child and Box claims as unverified", () => {
    const sections = sectionsOf([
      itemOf(1, "Ship it"),
      itemOf(2, "All checks pass", "child"),
      itemOf(3, "Deployed", "box"),
    ]);

    expect(sections.get(REPORTS)).toEqual([
      "- [#2] (child) All checks pass",
      "- [#3] (box) Deployed",
    ]);
    expect([...sections.keys()].join(" ")).not.toContain("Verified");
  });

  it("does not read an issue link in the owner's words as an entry reference", () => {
    const sections = sectionsOf([itemOf(1, "Fix [#98765](https://example.com/98765)")]);

    expect(sections.get(GOAL)).toEqual(["- [#1] (owner) Fix #98765(https://example.com/98765)"]);
  });

  it("keeps the first request, newest corrections and every section in a long session", () => {
    const items = busySession(200);

    const sections = sectionsOf(items);

    expect([...sections.keys()]).toEqual([
      GOAL,
      CORRECTIONS,
      FILES,
      COMMANDS,
      "Failed attempts",
      REPORTS,
      "Open work",
    ]);
    expect(sections.get(GOAL)?.[0]).toContain("[#1] (owner) First request");
    expect(sections.get(CORRECTIONS)?.at(-1)).toContain("Correction 199 ");
    expect(sections.get(FILES)?.at(-1)).toBe("- [#1992] (edit) src/file-199.ts");
    expect(sections.get(FILES)?.length).toBeGreaterThan(30);
    expect(sections.get(COMMANDS)?.at(-1)).toBe(
      "- [#1994] (container) pnpm test file-199 => exit 0",
    );
  });

  it("gives the room other sections leave to the owner's words", () => {
    const owner = busySession(200).filter((item) => item.origin === "owner");

    const alone = sectionsOf(owner).get(CORRECTIONS)?.length ?? 0;

    const shared = sectionsOf(busySession(200)).get(CORRECTIONS)?.length ?? 0;

    expect(alone).toBeGreaterThan(shared * 2);
  });

  it("keeps the request, the newest correction and the last check in a small budget", () => {
    const sections = sectionsOf(busySession(40), 300);

    expect(sections.get(GOAL)?.[0]).toContain("First request");
    expect(sections.get(CORRECTIONS)?.at(-1)).toContain("Correction 39 ");
    expect(sections.get(COMMANDS)?.at(-1)).toContain("=> exit 0");
  });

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
    ).toBe(1024);
  });

  it("keeps the first request and newest corrections under token pressure and restores their order", () => {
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
    expect(tightRefs).toContain(1);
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
            text: fc.string({ minLength: 5, maxLength: 120, unit: "grapheme" }),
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
