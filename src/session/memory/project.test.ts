import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { Predicate, Schema } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BOX_EVENTS, CHILD_REPORT, OWNER_TAG, PARENT_TAG } from "../../protocol/conversation.ts";
import { projectBatch, projectEntry } from "./project.ts";

const EntryNumber = Schema.declare(
  (value: unknown): value is EntryId =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0,
);

const idFromNumber = Schema.decodeUnknownSync(EntryNumber);

const makeEntry = (
  id: number,
  kind: string,
  model: NonNullable<EntryRecord["model"]>,
  edits?: NonNullable<EntryRecord["edits"]>,
) => {
  const base = {
    id: idFromNumber(id),
    conversationId: ROOT_CONVERSATION_ID,
    kind,
    model,
  } satisfies EntryRecord;

  return edits === undefined ? base : ({ ...base, edits } satisfies EntryRecord);
};

describe("session memory projection", () => {
  it("keeps automation instructions out of owner goal checkpoints", () => {
    const entry = makeEntry(1, "raiden.automation-follow", [
      { role: "user", content: PARENT_TAG + "Read status", timestamp: 1 },
    ]);

    expect(projectEntry(entry, 1)).toEqual([]);
  });

  it("excludes pi.system, pi.compaction, thinking, aborted/error/deferred, and memory tools", () => {
    const entries: ReadonlyArray<EntryRecord> = [
      makeEntry(1, "pi.system", [{ role: "system", content: "sys", timestamp: 1 }]),
      makeEntry(2, "pi.compaction", [
        { role: "user", content: [{ type: "text", text: "old summary" }], timestamp: 2 },
      ]),
      makeEntry(3, "pi.assistant", [
        {
          role: "assistant",
          stopReason: "aborted",
          content: [{ type: "text", text: "aborted text" }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "claude-haiku-4-5",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          timestamp: 3,
        },
      ]),
      makeEntry(4, "pi.assistant", [
        {
          role: "assistant",
          stopReason: "stop",
          content: [
            { type: "thinking", thinking: "secret thought" },
            { type: "text", text: "visible reply" },
            { type: "toolCall", id: "c1", name: "memory_recall", arguments: { query: "x" } },
            { type: "toolCall", id: "c2", name: "read", arguments: { path: "a.ts" } },
          ],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "claude-haiku-4-5",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          timestamp: 4,
        },
      ]),
      makeEntry(5, "pi.tool-result", [
        {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "memory_recall",
          content: [{ type: "text", text: "memory dump" }],
          isError: false,
          timestamp: 5,
        },
      ]),
      makeEntry(6, "pi.tool-result", [
        {
          role: "toolResult",
          toolCallId: "c2",
          toolName: "read",
          content: [{ type: "text", text: "file body" }],
          isError: false,
          timestamp: 6,
        },
      ]),
    ];

    const delta = projectBatch(
      entries,
      0,
      0,
      () => undefined,
      () => undefined,
      () => 0,
    );

    expect(delta.upsert.map((item) => [item.entryId, item.kind, item.text])).toEqual([
      [4, "assistant", "visible reply"],
      [4, "tool_call", 'read(path="a.ts")'],
      [6, "tool_result", "file body"],
    ]);
  });

  it("preserves provenance for owner, parent, child report, and box events", () => {
    const entries: ReadonlyArray<EntryRecord> = [
      makeEntry(1, "pi.user", [
        { role: "user", content: [{ type: "text", text: "keep cache intact" }], timestamp: 10 },
      ]),
      makeEntry(2, "pi.user", [
        {
          role: "user",
          content: [{ type: "text", text: `${PARENT_TAG}brief\n${OWNER_TAG}owner wins` }],
          timestamp: 20,
        },
      ]),
      makeEntry(3, CHILD_REPORT, [
        { role: "user", content: [{ type: "text", text: "child done" }], timestamp: 30 },
      ]),
      makeEntry(4, BOX_EVENTS, [
        { role: "user", content: [{ type: "text", text: "box event" }], timestamp: 40 },
      ]),
    ];

    const delta = projectBatch(
      entries,
      0,
      0,
      () => undefined,
      () => undefined,
      () => 0,
    );

    expect(delta.upsert.map((item) => [item.entryId, item.origin, item.kind])).toEqual([
      [1, "owner", "user"],
      [2, "parent", "user"],
      [3, "child", "report"],
      [4, "box", "box_event"],
    ]);
  });

  it("handles edits (omit/replace), missing tool results, truncation flags, and pi.reset scoping", () => {
    const entries: ReadonlyArray<EntryRecord> = [
      makeEntry(1, "pi.user", [{ role: "user", content: "first", timestamp: 1 }]),
      makeEntry(2, "pi.tool-result", [
        {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "exec",
          content: [{ type: "text", text: "Tool result unavailable" }],
          isError: true,
          details: { reason: "missing_result" },
          timestamp: 2,
        },
      ]),
      makeEntry(
        3,
        "pi.user",
        [{ role: "user", content: "edit entry", timestamp: 3 }],
        [
          {
            target: idFromNumber(1),
            action: "replace",
            messages: [{ role: "user", content: "revised", timestamp: 3 }],
          },
          { target: idFromNumber(2), action: "omit" },
        ],
      ),
      makeEntry(4, "pi.reset", [{ role: "user", content: "handoff", timestamp: 4 }]),
      makeEntry(5, "pi.user", [{ role: "user", content: "after reset", timestamp: 5 }]),
    ];

    const delta = projectBatch(
      entries,
      0,
      0,
      () => undefined,
      () => undefined,
      () => 0,
    );

    expect(delta.scopeStartId).toBe(4);
    expect(delta.invalidateFromEntryId).toBe(1);
    expect(delta.omittedEntryIds).toEqual([2]);
    expect(delta.replacedEntries).toHaveLength(1);
    expect(delta.replacedEntries[0]?.items[0]?.text).toBe("revised");
    expect(delta.upsert.find((item) => item.entryId === 2)?.text).toContain(
      "[missing tool result]",
    );
    expect(delta.upsert.find((item) => item.entryId === 5)?.scopeStartId).toBe(4);
  });

  it("never produces items from omitted entries or excluded kinds (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom(
              "pi.user",
              "pi.system",
              "pi.compaction",
              CHILD_REPORT,
              BOX_EVENTS,
            ),
            text: fc.string({ minLength: 1, maxLength: 40 }),
            omit: fc.boolean(),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (rows) => {
          for (const [index, row] of rows.entries()) {
            const entry = makeEntry(index + 1, row.kind, [
              { role: "user", content: row.text, timestamp: index + 1 },
            ]);

            const items = projectEntry(
              entry,
              0,
              row.omit ? { target: idFromNumber(index + 1), action: "omit" } : undefined,
            );

            if (row.omit || row.kind === "pi.system" || row.kind === "pi.compaction") {
              expect(items).toEqual([]);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
