import { env, runInDurableObject } from "cloudflare:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { CHILD_REPORT } from "../../protocol/conversation.ts";
import { importEntries, readEntries } from "../fork.ts";
import { condenseItem } from "./checkpoint.ts";
import {
  createMemoryExtension,
  indexMemoryStep,
  MEMORY_PREAMBLE,
  readMemoryEntries,
  runBeforeCompact,
} from "./extension.ts";
import type { MemoryItem } from "./project.ts";
import { openMemoryStore } from "./store.ts";
import { runMemoryRecall, runMemoryZoom } from "./tools.ts";

const textOf = (result: Awaited<ReturnType<typeof runMemoryZoom>>) =>
  result.output.map((part) => part.text).join("\n");

const compactingModels = (contextWindow = 200_000) => {
  const models = createModels();

  models.setProvider(
    createProvider({
      id: "memory-test",
      name: "Memory test",
      auth: { apiKey: { name: "Memory test", resolve: async () => undefined } },
      models: [
        {
          provider: "memory-test",
          id: "memory-test-model",
          name: "Memory test model",
          api: "anthropic-messages",
          baseUrl: "http://127.0.0.1",
          reasoning: false,
          input: ["text"],
          contextWindow,
          maxTokens: 8192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
      api: {
        stream: () => {
          throw new Error("The compaction test never streams.");
        },
        streamSimple: () => {
          throw new Error("The compaction test never streams.");
        },
      },
    }),
  );

  return models;
};

const stepMessage = (step: number) =>
  ({
    role: "assistant",
    stopReason: "stop",
    content: [{ type: "text", text: `Step ${step}` }],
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
    timestamp: step * 1000,
  }) satisfies AssistantMessage;

const itemOf = (entryId: number, part: number) =>
  ({
    entryId,
    part,
    scopeStartId: 0,
    origin: "owner",
    kind: "user",
    toolName: null,
    callId: null,
    ts: 1000,
    text: "Original request",
    truncated: false,
    attachments: [],
    revision: 0,
  }) satisfies MemoryItem;

const toolItem = (
  entryId: number,
  part: number,
  kind: "tool_call" | "tool_result",
  toolName: string,
  text: string,
) =>
  ({
    ...itemOf(entryId, part),
    origin: kind === "tool_call" ? "assistant" : "tool",
    kind,
    toolName,
    callId: `call-${part}`,
    text,
  }) satisfies MemoryItem;

const editOf = (part: number, path: string) =>
  toolItem(2, part, "tool_call", "edit", `edit(path="${path}")`);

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

  it("keeps the newest owner correction across 450 entries and rebuilds a warm cache that lost it", async () => {
    const stub = env.Session.getByName(`memory-window-${crypto.randomUUID()}`);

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

      const placed = await conversation.commit(async (tx) => {
        const first = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [
            {
              role: "user",
              content: [{ type: "text", text: "Owner constraint: keep the cache prefix stable" }],
              timestamp: 1000,
            },
          ],
        });

        for (let step = 2; step <= 449; step += 1) {
          await tx.appendEntry(conversation.id, {
            kind: "pi.assistant",
            model: [stepMessage(step)],
          });
        }

        const last = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [
            {
              role: "user",
              content: [{ type: "text", text: "Final owner correction: the newest rule wins" }],
              timestamp: 450_000,
            },
          ],
        });

        return { first: first.id, last: last.id };
      }, BACKGROUND_CONTEXT);

      for (;;) {
        const stepped = await indexMemoryStep(store, conversation);

        if (!stepped.hasMore) {
          break;
        }
      }

      const built = runBeforeCompact(store, Number(placed.last) + 1);

      expect(built?.kind).toBe("summary");
      expect(built?.summary ?? "").toContain(`[#${placed.first}]`);
      expect(built?.summary ?? "").toContain(`[#${placed.last}]`);

      store.putCheckpoint(
        0,
        Number(placed.last) + 1,
        `- [#${placed.first}] (owner) Owner constraint: keep the cache prefix stable`,
        20,
        1,
      );

      const rebuilt = runBeforeCompact(store, Number(placed.last) + 1);

      expect(rebuilt?.summary ?? "").toContain(`[#${placed.last}]`);
      expect(runBeforeCompact(store, Number(placed.last) + 1)).toEqual(rebuilt);

      await harness.close(BACKGROUND_CONTEXT);
    });
  });

  it("reads every part of an entry with more parts than a page", async () => {
    const stub = env.Session.getByName(`memory-parts-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      store.applyDelta({
        scopeStartId: 0,
        cursorEntryId: 2,
        upsert: [
          itemOf(1, 0),
          editOf(0, "src/first.ts"),
          ...Array.from({ length: 899 }, (_, index) => editOf(index + 1, "src/again.ts")),
        ],
        omittedEntryIds: [],
        replacedEntries: [],
        edits: [],
        invalidateFromEntryId: null,
      });

      const summary = runBeforeCompact(store, 3)?.summary;

      expect(summary).toContain("[#1] (owner) Original request");
      expect(summary).toContain("src/first.ts");
      expect(summary).toContain("src/again.ts");
    });
  });

  it("pages newest first through every row a checkpoint can use, once", async () => {
    const stub = env.Session.getByName(`memory-pages-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      const rows = Array.from({ length: 12 }, (_, index) => [
        itemOf(index + 1, 0),
        toolItem(index + 1, 1, "tool_call", "edit", "edit()"),
        toolItem(index + 1, 2, "tool_call", "read", "read()"),
        toolItem(index + 1, 3, "tool_result", "edit", "Edited."),
        toolItem(index + 1, 4, "tool_result", "read", "[tool error] no"),
        toolItem(index + 1, 5, "tool_result", "container", "[exit 0]"),
      ]).flat();

      store.applyDelta({
        scopeStartId: 0,
        cursorEntryId: 12,
        upsert: rows,
        omittedEntryIds: [],
        replacedEntries: [],
        edits: [],
        invalidateFromEntryId: null,
      });

      const paged: Array<MemoryItem> = [];

      let before = { entryId: 12, part: 0 };

      for (;;) {
        const page = store.checkpointPage(0, before, 3);

        const oldest = page.at(-1);

        if (oldest === undefined) {
          break;
        }

        paged.push(...page);
        before = oldest;
      }

      expect(paged).toEqual(
        rows.filter((item) => item.entryId < 12 && condenseItem(item) !== undefined).toReversed(),
      );
    });
  });

  it("keeps the request, early changes and size through three compactions in a row", async () => {
    const stub = env.Session.getByName(`memory-repeat-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      const registry = createRegistry();

      const harness = await Harness.open(
        new MemoryStorage(),
        { models: compactingModels(), registry },
        BACKGROUND_CONTEXT,
      );

      const conversation = await harness.root(BACKGROUND_CONTEXT);

      const ext = createMemoryExtension({ store, conversation: async () => conversation });

      registry.install({ name: "memory-test", tools: [...ext.tools], hooks: ext.hooks });

      await conversation.configure(
        {
          model: { provider: "memory-test", modelId: "memory-test-model" },
          compaction: { keepRecentTokens: 1 },
        },
        BACKGROUND_CONTEXT,
      );

      const summaries: Array<string> = [];

      for (const round of [1, 2, 3]) {
        await conversation.commit(async (tx) => {
          for (let turn = 1; turn <= 150; turn += 1) {
            const callId = `call-${round}-${turn}`;

            const change = turn === 1;

            const toolName = change ? "write" : "container";

            await tx.appendEntry(conversation.id, {
              kind: "pi.user",
              model: [
                {
                  role: "user",
                  content:
                    round === 1 && turn === 1
                      ? "Original request: port the parser"
                      : `Round ${round} message ${turn} ${"detail ".repeat(60)}`,
                  timestamp: 1000,
                },
              ],
            });
            await tx.appendEntry(conversation.id, {
              kind: "pi.assistant",
              model: [
                {
                  ...stepMessage(turn),
                  stopReason: "toolUse",
                  content: [
                    {
                      type: "toolCall",
                      id: callId,
                      name: toolName,
                      arguments: change
                        ? { path: `src/round-${round}.ts`, content: "x".repeat(5000) }
                        : { command: `pnpm test round-${round}` },
                    },
                  ],
                },
              ],
            });
            await tx.appendEntry(conversation.id, {
              kind: "pi.tool-result",
              model: [
                {
                  role: "toolResult",
                  toolCallId: callId,
                  toolName,
                  content: [
                    { type: "text", text: change ? "Wrote." : `${"log ".repeat(500)}\n[exit 0]` },
                  ],
                  isError: false,
                  timestamp: 1000,
                },
              ],
            });
          }

          await tx.appendEntry(conversation.id, {
            kind: "pi.user",
            model: [{ role: "user", content: `Kept turn ${round}`, timestamp: 1000 }],
          });
        }, BACKGROUND_CONTEXT);

        while ((await indexMemoryStep(store, conversation)).hasMore) {
          continue;
        }

        await conversation.compact(undefined, BACKGROUND_CONTEXT);
        await conversation.waitForIdle(BACKGROUND_CONTEXT);

        const placed = (await readEntries(conversation)).findLast(
          (entry) => entry.kind === "pi.compaction",
        );

        summaries.push(JSON.stringify(placed?.model));
      }

      expect(new Set(summaries).size).toBe(3);

      for (const [index, summary] of summaries.entries()) {
        const round = index + 1;

        expect(summary).toContain("Original request: port the parser");
        expect(summary).toContain(`Round ${round} message 150`);
        expect(summary).toContain("src/round-1.ts");
        expect(summary).toContain(`src/round-${round}.ts`);
        expect(summary).toContain("pnpm test round-1 => exit 0");
        expect(summary).toContain(`pnpm test round-${round} => exit 0`);
        expect(summary.length).toBeLessThan(4096 * 4 + 1000);
        expect(summary.split("Source-linked session checkpoint")).toHaveLength(2);
      }

      await harness.close(BACKGROUND_CONTEXT);
    });
  });

  it("shrinks the checkpoint for a model with a small context window", async () => {
    const stub = env.Session.getByName(`memory-small-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      const registry = createRegistry();

      const harness = await Harness.open(
        new MemoryStorage(),
        { models: compactingModels(32_768), registry },
        BACKGROUND_CONTEXT,
      );

      const conversation = await harness.root(BACKGROUND_CONTEXT);

      const ext = createMemoryExtension({ store, conversation: async () => conversation });

      registry.install({ name: "memory-test", tools: [...ext.tools], hooks: ext.hooks });

      await conversation.configure(
        {
          model: { provider: "memory-test", modelId: "memory-test-model" },
          compaction: { keepRecentTokens: 1 },
        },
        BACKGROUND_CONTEXT,
      );

      await conversation.commit(async (tx) => {
        for (let turn = 1; turn <= 60; turn += 1) {
          await tx.appendEntry(conversation.id, {
            kind: "pi.user",
            model: [
              {
                role: "user",
                content: `Owner message ${turn} ${"detail ".repeat(60)}`,
                timestamp: 1000,
              },
            ],
          });
        }
      }, BACKGROUND_CONTEXT);

      await indexMemoryStep(store, conversation);
      await conversation.compact(undefined, BACKGROUND_CONTEXT);
      await conversation.waitForIdle(BACKGROUND_CONTEXT);

      const placed = (await readEntries(conversation)).findLast(
        (entry) => entry.kind === "pi.compaction",
      );

      const summary = JSON.stringify(placed?.model);

      expect(summary).toContain("Owner message 1 ");
      expect(summary).toContain("Owner message 59 ");
      expect(summary.length).toBeLessThan(1024 * 4 + 1000);

      await harness.close(BACKGROUND_CONTEXT);
    });
  });

  it("zooms the latest effective view: far omissions, replacements, context, and pagination", async () => {
    const stub = env.Session.getByName(`memory-zoom-${crypto.randomUUID()}`);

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

      const replacement = "Replacement line ".repeat(80);

      const placed = await conversation.commit(async (tx) => {
        const omitted = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Original secret line", timestamp: 1000 }],
        });

        const neighbor = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Neighbor context line", timestamp: 2000 }],
        });

        const replaced = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Original replaced line", timestamp: 3000 }],
        });

        const plain = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Verbatim line", timestamp: 4000 }],
        });

        await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "edit carrier", timestamp: 5000 }],
          edits: [
            { target: omitted.id, action: "omit" },
            {
              target: replaced.id,
              action: "replace",
              messages: [{ role: "user", content: replacement, timestamp: 3000 }],
            },
          ],
        });

        return {
          omitted: omitted.id,
          neighbor: neighbor.id,
          replaced: replaced.id,
          plain: plain.id,
        };
      }, BACKGROUND_CONTEXT);

      const host = {
        recall: (query: Parameters<typeof store.recall>[0]) => Promise.resolve(store.recall(query)),
        readEntries: (entryId: number, radius: number) =>
          readMemoryEntries({ store, conversation: async () => conversation }, entryId, radius),
      };

      const omittedZoom = await runMemoryZoom(host, {
        entryId: Number(placed.omitted),
        context: 1,
      });

      expect(omittedZoom.isError).toBe(true);
      expect(textOf(omittedZoom)).toContain("omitted");

      const replacedZoom = await runMemoryZoom(host, { entryId: Number(placed.replaced) });

      expect(replacedZoom.isError).toBe(false);
      expect(textOf(replacedZoom)).toContain("Replacement line");
      expect(textOf(replacedZoom)).not.toContain("Original replaced line");

      const contextZoom = await runMemoryZoom(host, {
        entryId: Number(placed.neighbor),
        context: 1,
      });

      expect(contextZoom.isError).toBe(false);
      expect(textOf(contextZoom)).toContain("Neighbor context line");
      expect(textOf(contextZoom)).toContain("Replacement line");
      expect(textOf(contextZoom)).not.toContain("Original secret line");
      expect(textOf(contextZoom)).not.toContain("Original replaced line");

      const verbatimZoom = await runMemoryZoom(host, { entryId: Number(placed.plain) });

      expect(verbatimZoom.isError).toBe(false);
      expect(textOf(verbatimZoom)).toContain("Verbatim line");

      let offset = 0;

      let paged = "";

      for (;;) {
        const page = await runMemoryZoom(host, {
          entryId: Number(placed.replaced),
          offset,
          maxBytes: 512,
        });

        expect(page.isError).toBe(false);

        const text = textOf(page);

        const separator = text.lastIndexOf("\n\n[bytes ");

        paged += separator === -1 ? text : text.slice(0, separator);

        const next = /pass offset=(\d+) for more/u.exec(text);

        if (next === null) {
          break;
        }

        offset = Number(next[1]);
      }

      expect(paged.split("Replacement line").length - 1).toBe(80);

      await harness.close(BACKGROUND_CONTEXT);
    });
  });

  it("keeps edited entries hidden when a real compaction advances the head", async () => {
    const stub = env.Session.getByName(`memory-compact-${crypto.randomUUID()}`);

    await runInDurableObject(stub, async (_instance, state) => {
      const store = openMemoryStore(state.storage.sql);

      const storage = new MemoryStorage();

      const registry = createRegistry();

      const harness = await Harness.open(
        storage,
        { models: compactingModels(), registry },
        BACKGROUND_CONTEXT,
      );

      const conversation = await harness.root(BACKGROUND_CONTEXT);

      const ext = createMemoryExtension({ store, conversation: async () => conversation });

      registry.install({
        name: "memory-test",
        sections: [{ key: "preamble", render: () => MEMORY_PREAMBLE, tag: false }],
        tools: [...ext.tools],
        hooks: ext.hooks,
      });

      const placed = await conversation.commit(async (tx) => {
        const secret = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Original secret line", timestamp: 1000 }],
        });

        const replaced = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Original replaced line", timestamp: 2000 }],
        });

        const verbatim = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Verbatim old line", timestamp: 3000 }],
        });

        await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Edit carrier", timestamp: 4000 }],
          edits: [
            { target: secret.id, action: "omit" },
            {
              target: replaced.id,
              action: "replace",
              messages: [{ role: "user", content: "Compacted replacement line", timestamp: 2000 }],
            },
          ],
        });

        const kept = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Kept turn after compaction", timestamp: 5000 }],
        });

        return { secret: secret.id, replaced: replaced.id, verbatim: verbatim.id, kept: kept.id };
      }, BACKGROUND_CONTEXT);

      for (;;) {
        const stepped = await indexMemoryStep(store, conversation);

        if (!stepped.hasMore) {
          break;
        }
      }

      await conversation.configure(
        {
          model: { provider: "memory-test", modelId: "memory-test-model" },
          compaction: { keepRecentTokens: 1 },
        },
        BACKGROUND_CONTEXT,
      );

      await conversation.compact(undefined, BACKGROUND_CONTEXT);
      await conversation.waitForIdle(BACKGROUND_CONTEXT);

      const entries = await readEntries(conversation);

      const compaction = entries.find(
        (entry) => entry.kind === "pi.compaction" && Number(entry.head) === Number(placed.kept),
      );

      expect(compaction).toBeDefined();

      const host = {
        recall: (query: Parameters<typeof store.recall>[0]) => Promise.resolve(store.recall(query)),
        readEntries: (entryId: number, radius: number) =>
          readMemoryEntries({ store, conversation: async () => conversation }, entryId, radius),
      };

      const secretZoom = await runMemoryZoom(host, { entryId: Number(placed.secret), context: 1 });

      expect(secretZoom.isError).toBe(true);
      expect(textOf(secretZoom)).toContain("omitted");

      const replacedZoom = await runMemoryZoom(host, { entryId: Number(placed.replaced) });

      expect(replacedZoom.isError).toBe(false);
      expect(textOf(replacedZoom)).toContain("Compacted replacement line");
      expect(textOf(replacedZoom)).not.toContain("Original replaced line");

      const verbatimZoom = await runMemoryZoom(host, { entryId: Number(placed.verbatim) });

      expect(verbatimZoom.isError).toBe(false);
      expect(textOf(verbatimZoom)).toContain("Verbatim old line");

      await conversation.commit(async (tx) => {
        await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Late edit carrier", timestamp: 6000 }],
          edits: [
            {
              target: placed.verbatim,
              action: "replace",
              messages: [{ role: "user", content: "Late replacement line", timestamp: 3000 }],
            },
          ],
        });
      }, BACKGROUND_CONTEXT);

      const lateZoom = await runMemoryZoom(host, { entryId: Number(placed.verbatim) });

      expect(lateZoom.isError).toBe(false);
      expect(textOf(lateZoom)).toContain("Late replacement line");
      expect(textOf(lateZoom)).not.toContain("Verbatim old line");

      await harness.close(BACKGROUND_CONTEXT);
    });
  });

  it("keeps edited entries hidden after a self head marker advances past them", async () => {
    const stub = env.Session.getByName(`memory-self-head-${crypto.randomUUID()}`);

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

      const placed = await conversation.commit(async (tx) => {
        const secret = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Self head secret", timestamp: 1000 }],
        });

        await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Omit carrier", timestamp: 2000 }],
          edits: [{ target: secret.id, action: "omit" }],
        });

        const replaced = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Self head original", timestamp: 3000 }],
        });

        const verbatim = await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Self head verbatim", timestamp: 4000 }],
        });

        await tx.appendEntry(conversation.id, {
          kind: "pi.user",
          model: [{ role: "user", content: "Replace carrier", timestamp: 5000 }],
          edits: [
            {
              target: replaced.id,
              action: "replace",
              messages: [{ role: "user", content: "Self head replacement", timestamp: 3000 }],
            },
          ],
        });

        await tx.appendEntry(conversation.id, {
          kind: "pi.compaction",
          head: "self",
          model: [{ role: "user", content: "Self head summary", timestamp: 6000 }],
        });

        return { secret: secret.id, replaced: replaced.id, verbatim: verbatim.id };
      }, BACKGROUND_CONTEXT);

      const host = {
        recall: (query: Parameters<typeof store.recall>[0]) => Promise.resolve(store.recall(query)),
        readEntries: (entryId: number, radius: number) =>
          readMemoryEntries({ store, conversation: async () => conversation }, entryId, radius),
      };

      const secretZoom = await runMemoryZoom(host, { entryId: Number(placed.secret), context: 2 });

      expect(secretZoom.isError).toBe(true);
      expect(textOf(secretZoom)).toContain("omitted");

      const replacedZoom = await runMemoryZoom(host, {
        entryId: Number(placed.replaced),
        context: 2,
      });

      expect(replacedZoom.isError).toBe(false);
      expect(textOf(replacedZoom)).toContain("Self head replacement");
      expect(textOf(replacedZoom)).not.toContain("Self head original");
      expect(textOf(replacedZoom)).toContain("Self head verbatim");
      expect(textOf(replacedZoom)).not.toContain("Self head secret");

      const verbatimZoom = await runMemoryZoom(host, {
        entryId: Number(placed.verbatim),
        context: 2,
      });

      expect(verbatimZoom.isError).toBe(false);
      expect(textOf(verbatimZoom)).toContain("Self head verbatim");
      expect(textOf(verbatimZoom)).toContain("Self head replacement");
      expect(textOf(verbatimZoom)).not.toContain("Self head original");
      expect(textOf(verbatimZoom)).not.toContain("Self head secret");

      await harness.close(BACKGROUND_CONTEXT);
    });
  });
});
