import { env, runInDurableObject } from "cloudflare:test";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { Predicate, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { BOX_EVENTS, CHILD_REPORT } from "../../protocol/conversation.ts";
import { buildDeterministicCheckpoint } from "./checkpoint.ts";
import { projectBatch } from "./project.ts";
import { openMemoryStore } from "./store.ts";

const EntryNumber = Schema.declare(
  (value: unknown): value is EntryId =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0,
);

const entryIdOf = Schema.decodeUnknownSync(EntryNumber);

const makeEntry = (
  id: number,
  kind: string,
  model: NonNullable<EntryRecord["model"]>,
  edits?: NonNullable<EntryRecord["edits"]>,
) => {
  const base = {
    id: entryIdOf(id),
    conversationId: ROOT_CONVERSATION_ID,
    kind,
    model,
  } satisfies EntryRecord;

  return edits === undefined ? base : ({ ...base, edits } satisfies EntryRecord);
};

describe("session memory SQLite store (DO contract)", () => {
  it("persists items, searches with origin filtering, invalidates checkpoints on edit, scopes on reset, and resets on fork", async () => {
    const stub = env.Session.getByName(`memory-store-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      const batch1: ReadonlyArray<EntryRecord> = [
        makeEntry(1, "pi.user", [
          { role: "user", content: "Never break prompt caching on normal turns", timestamp: 1000 },
        ]),
        makeEntry(2, CHILD_REPORT, [
          { role: "user", content: "Subagent report: ECONNREFUSED on port 5173", timestamp: 2000 },
        ]),
        makeEntry(3, BOX_EVENTS, [
          { role: "user", content: "Box event: migration finished", timestamp: 3000 },
        ]),
      ];

      const delta1 = projectBatch(
        batch1,
        0,
        0,
        () => undefined,
        () => undefined,
        () => 0,
      );

      store.applyDelta(delta1);

      expect(store.state()).toMatchObject({ cursorEntryId: 3, scopeStartId: 0, retries: 0 });

      const ownerHits = store.recall({ query: "prompt caching", origin: "owner" });

      expect(ownerHits).toHaveLength(1);
      expect(ownerHits[0]).toMatchObject({ entryId: 1, origin: "owner", ts: 1000 });

      const childHits = store.recall({ query: "ECONNREFUSED", origin: "child" });

      expect(childHits).toHaveLength(1);
      expect(childHits[0]).toMatchObject({ entryId: 2, origin: "child", kind: "report" });

      expect(store.recall({ query: "ECONNREFUSED", origin: "owner" })).toEqual([]);

      const built = buildDeterministicCheckpoint({
        items: store.checkpointPage(0, { entryId: 4, part: 0 }, 400),
        scopeStartId: 0,
        firstKeptId: 4,
        maxTokens: 1000,
      });

      expect(built).toBeDefined();

      if (built !== undefined) {
        store.putCheckpoint(0, 4, built.body, built.tokens, 4000);
      }

      expect(store.getCheckpoint(0, 4)).toBeDefined();

      const batch2: ReadonlyArray<EntryRecord> = [
        makeEntry(
          4,
          "pi.user",
          [{ role: "user", content: "edit", timestamp: 5000 }],
          [{ target: entryIdOf(2), action: "omit" }],
        ),
      ];

      const delta2 = projectBatch(
        batch2,
        0,
        3,
        (id) => store.entryMeta(id)?.kind,
        (id) => store.entryMeta(id)?.scope_start_id,
        (id) => store.entryMeta(id)?.revision ?? 0,
      );

      store.applyDelta(delta2);

      expect(store.recall({ query: "ECONNREFUSED" })).toEqual([]);
      expect(store.getCheckpoint(0, 4)).toBeUndefined();

      const batch3: ReadonlyArray<EntryRecord> = [
        makeEntry(5, "pi.reset", [{ role: "user", content: "fresh scope", timestamp: 6000 }]),
        makeEntry(6, "pi.user", [{ role: "user", content: "after reset item", timestamp: 7000 }]),
      ];

      const delta3 = projectBatch(
        batch3,
        0,
        4,
        (id) => store.entryMeta(id)?.kind,
        (id) => store.entryMeta(id)?.scope_start_id,
        (id) => store.entryMeta(id)?.revision ?? 0,
      );

      store.applyDelta(delta3);

      expect(store.state().scopeStartId).toBe(5);
      expect(store.recall({ query: "prompt caching" })).toEqual([]);
      expect(store.recall({ query: "after reset" })).toHaveLength(1);

      store.resetForFork();
      expect(store.state()).toMatchObject({ cursorEntryId: 0, scopeStartId: 0 });
      expect(store.recall({ query: "after reset" })).toEqual([]);
    });
  });
});
