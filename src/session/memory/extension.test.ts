import { env, runInDurableObject } from "cloudflare:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { CHILD_REPORT } from "../../protocol/conversation.ts";
import { importEntries, readEntries } from "../fork.ts";
import {
  createMemoryExtension,
  indexMemoryStep,
  MEMORY_PREAMBLE,
  runBeforeCompact,
} from "./extension.ts";
import { openMemoryStore } from "./store.ts";
import { runMemoryRecall, runMemoryZoom } from "./tools.ts";

describe("session memory extension e2e (DO SQLite + PiHarness)", () => {
  it("proves M1 (zero system patches), M2 (cold fallback + warm checkpoint), M5 (provenance), M6 (compaction recall/zoom), and M7 (fork locality)", async () => {
    const stub = env.Session.getByName(`memory-e2e-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      const storage = new MemoryStorage();

      const registry = createRegistry();

      const harness = await Harness.open(
        storage,
        { models: createModels(), registry },
        BACKGROUND_CONTEXT,
      );

      const conversation = await harness.root(BACKGROUND_CONTEXT);

      const ext = createMemoryExtension({
        store,
        conversation: async () => conversation,
      });

      registry.install({
        name: "memory-test",
        sections: [{ key: "preamble", render: () => MEMORY_PREAMBLE, tag: false }],
        tools: [...ext.tools],
        hooks: ext.hooks,
      });

      const placed = await conversation.commit(async (tx) => {
        const e1 = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [
            {
              role: "user",
              content: [{ type: "text", text: "Owner rule: never break prompt cache prefix" }],
              timestamp: 1000,
            },
          ],
        });

        const e2 = await tx.appendEntry(conversation.id, {
          kind: "pi.assistant",
          model: [
            {
              role: "assistant",
              stopReason: "stop",
              content: [{ type: "text", text: "Understood, keeping static preamble and tools." }],
              api: "anthropic-messages",
              provider: "anthropic",
              model: "claude-haiku-4-5",
              usage: {
                input: 10,
                output: 10,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 20,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              timestamp: 2000,
            },
          ],
        });

        const e3 = await tx.appendEntry(conversation.id, {
          kind: CHILD_REPORT,
          model: [
            {
              role: "user",
              content: [{ type: "text", text: "Child report: saw ECONNRESET in proxy test" }],
              timestamp: 3000,
            },
          ],
        });

        const e4 = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [
            {
              role: "user",
              content: [{ type: "text", text: "Latest kept turn after compaction cut" }],
              timestamp: 4000,
            },
          ],
        });

        return { e1: e1.id, e2: e2.id, e3: e3.id, e4: e4.id };
      }, BACKGROUND_CONTEXT);

      const coldResult = runBeforeCompact(store, Number(placed.e4));

      expect(coldResult).toBeUndefined();

      const indexed = await indexMemoryStep(store, conversation);

      expect(indexed).toEqual({ indexed: 4, hasMore: false });

      const systemEntriesBefore = (await readEntries(conversation)).filter(
        (entry) => entry.kind === "pi.system",
      );

      expect(systemEntriesBefore).toHaveLength(0);

      const warmResult = runBeforeCompact(store, Number(placed.e4));

      expect(warmResult?.kind).toBe("summary");
      expect(runBeforeCompact(store, Number(placed.e4))).toEqual(warmResult);
      expect(warmResult?.summary ?? "").toContain(`[#${placed.e1}]`);
      expect(warmResult?.summary ?? "").toContain(`[#${placed.e3}]`);
      expect(warmResult?.summary ?? "").not.toContain(`[#${placed.e4}]`);

      const toolHost = {
        recall: async (query: Parameters<typeof store.recall>[0]) => store.recall(query),
        readEntries: async (entryId: number, radius: number) => {
          const all: ReadonlyArray<EntryRecord> = await readEntries(conversation);

          const entries = all.filter(
            (entry) => Number(entry.id) >= entryId - radius && Number(entry.id) <= entryId + radius,
          );

          return { scopeStartId: store.state().scopeStartId, entries, omitted: new Set<number>() };
        },
      };

      const recallOwner = await runMemoryRecall(toolHost, {
        query: "prompt cache",
        origin: "owner",
      });

      expect(recallOwner.isError).toBe(false);

      const recallText = recallOwner.output
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");

      expect(recallText).toContain(`[#${placed.e1}]`);
      expect(recallText).toContain("owner/user");

      const zoomChild = await runMemoryZoom(toolHost, {
        entryId: Number(placed.e3),
        context: 1,
      });

      expect(zoomChild.isError).toBe(false);

      const zoomText = zoomChild.output
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");

      expect(zoomText).toContain("child/report");
      expect(zoomText).toContain("ECONNRESET");
      expect(zoomText).toContain("Surrounding entries:");

      const forkedEntries = await readEntries(conversation, Number(placed.e3));

      const forkStorage = new MemoryStorage();

      const forkHarness = await Harness.open(
        forkStorage,
        { models: createModels(), registry },
        BACKGROUND_CONTEXT,
      );

      const forkConv = await forkHarness.root(BACKGROUND_CONTEXT);

      await forkConv.commit(
        async (tx) => importEntries(tx, forkConv.id, forkedEntries),
        BACKGROUND_CONTEXT,
      );

      store.resetForFork();
      await indexMemoryStep(store, forkConv);

      const forkHits = store.recall({ query: "ECONNRESET", origin: "child" });

      expect(forkHits).toHaveLength(1);

      const localEntryIds = new Set((await readEntries(forkConv)).map((entry) => Number(entry.id)));

      expect(forkHits[0] !== undefined && localEntryIds.has(forkHits[0].entryId)).toBe(true);

      await harness.close(BACKGROUND_CONTEXT);
      await forkHarness.close(BACKGROUND_CONTEXT);
    });
  });
});
