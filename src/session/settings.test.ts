import { env, runInDurableObject } from "cloudflare:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import type { Conversation, HarnessSettings } from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { createAI } from "agents/models/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { providers } from "../providers/catalog.ts";
import { OFFER } from "../providers/contract.ts";
import { readEntries } from "./fork.ts";
import { createMemoryExtension } from "./memory/extension.ts";
import { openMemoryStore } from "./memory/store.ts";
import { COMPACT_AT_TOKENS, compactionSettings } from "./settings.ts";

const catalog = () => {
  const models = createModels();

  models.setProvider(createAI({ binding: env.AI }).provider);

  for (const provider of providers(async () => null)) {
    models.setProvider(provider);
  }

  return models;
};

const thresholds = (
  { compaction }: ReturnType<typeof compactionSettings>,
  model: { readonly provider: string; readonly id: string; readonly contextWindow: number },
) => {
  const policy = { ...compaction, ...compaction.modelOverrides[`${model.provider}/${model.id}`] };

  const blocking = model.contextWindow - policy.reserveTokens;

  return { background: blocking - policy.backgroundTokens, blocking };
};

const PROVIDER = "scripted";

const MILLION = "window-1000000";

const WINDOWS = [1_000_000, 400_000, 200_000, 32_768];

type Request = { readonly model: string; readonly text: string; readonly summarizes: boolean };

type Reply = Pick<AssistantMessage, "content" | "stopReason"> & { readonly tokens?: number };

const TEXT_REPLY: Reply = { content: [{ type: "text", text: "Done." }], stopReason: "stop" };

const scripted = (reply: (turn: number) => Reply = () => TEXT_REPLY) => {
  const requests: Array<Request> = [];

  const models = createModels();

  const stream = (model: { readonly id: string }, context: TranscriptContext) => {
    const text = JSON.stringify(context.messages);

    const { tokens = Math.ceil(text.length / 4), ...said } = reply(requests.length + 1);

    requests.push({
      model: model.id,
      text,
      summarizes: text.includes("context summarization assistant"),
    });

    const message = {
      ...said,
      role: "assistant",
      api: "anthropic-messages",
      provider: PROVIDER,
      model: model.id,
      usage: {
        input: tokens,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: tokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: Date.now(),
    } satisfies AssistantMessage;

    const out = createAssistantMessageEventStream();

    out.push({
      type: "done",
      reason: said.stopReason === "toolUse" ? "toolUse" : "stop",
      message,
    });

    return out;
  };

  models.setProvider(
    createProvider({
      id: PROVIDER,
      name: "Scripted",
      auth: { apiKey: { name: "Scripted", resolve: async () => ({ auth: { apiKey: "none" } }) } },
      models: WINDOWS.map((contextWindow) => ({
        provider: PROVIDER,
        id: `window-${contextWindow}`,
        name: `Window ${contextWindow}`,
        api: "anthropic-messages",
        baseUrl: "http://127.0.0.1",
        reasoning: false,
        input: ["text"],
        contextWindow,
        maxTokens: 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
      api: { stream, streamSimple: stream },
    }),
  );

  return { models, requests };
};

const wordsOf = (tokens: number) => "word ".repeat((tokens * 4) / 5);

type Opened = {
  readonly conversation: Conversation;
  readonly requests: ReadonlyArray<Request>;
  readonly ask: (content: string) => Promise<string>;
  readonly compactions: () => Promise<number>;
};

type Session = {
  readonly history?: (conversation: Conversation) => Promise<void>;
  readonly reply?: (turn: number) => Reply;
  readonly settings?: HarnessSettings;
};

const awake = async (
  { history, reply, settings }: Session,
  use: (session: Opened) => Promise<void>,
) =>
  runInDurableObject(
    env.Session.getByName(`settings-${crypto.randomUUID()}`),
    async (_instance, state) => {
      const { models, requests } = scripted(reply);

      const stored = async () =>
        openDurableObjectSqliteStorage(state.storage, { prefix: "settings_" });

      const registry = createRegistry();

      const before = await Harness.open(await stored(), { models, registry }, BACKGROUND_CONTEXT);

      const past = await before.root(BACKGROUND_CONTEXT);

      await past.configure({ model: { provider: PROVIDER, modelId: MILLION } }, BACKGROUND_CONTEXT);
      await history?.(past);
      await before.close(BACKGROUND_CONTEXT);

      const harness = await Harness.open(
        await stored(),
        { models, registry, settings: settings ?? compactionSettings(models) },
        BACKGROUND_CONTEXT,
      );

      const conversation = await harness.root(BACKGROUND_CONTEXT);

      const memory = createMemoryExtension({
        store: openMemoryStore(state.storage.sql),
        conversation: async () => conversation,
      });

      registry.install({
        name: "scripted",
        hooks: memory.hooks,
        tools: [
          {
            name: "container",
            description: "Prints a log as long as Pi lets a tool return.",
            parameters: { type: "object", properties: {} },
            execute: async () => ({
              output: [{ type: "text", text: wordsOf(20_000) }],
              isError: false,
            }),
          },
        ],
      });

      await use({
        conversation,
        requests,
        ask: async (content) => {
          const submission = await conversation.submit(
            { type: "input", content },
            BACKGROUND_CONTEXT,
          );

          const { status } = await submission.wait(BACKGROUND_CONTEXT);

          await conversation.waitForIdle(BACKGROUND_CONTEXT);

          return status;
        },
        compactions: async () =>
          (await readEntries(conversation)).filter((entry) => entry.kind === "pi.compaction")
            .length,
      });

      await harness.close(BACKGROUND_CONTEXT);
    },
  );

const longHistory = async (conversation: Conversation) =>
  conversation.commit(async (tx) => {
    for (let turn = 1; turn <= 60; turn += 1) {
      await tx.appendEntry(conversation.id, {
        kind: "pi.user",
        model: [{ role: "user", content: `Request ${turn}: ${wordsOf(10_000)}`, timestamp: turn }],
      });
      await tx.appendEntry(conversation.id, {
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: [{ type: "text", text: `Answer ${turn}` }],
            stopReason: "stop",
            api: "anthropic-messages",
            provider: PROVIDER,
            model: MILLION,
            usage: {
              input: 10,
              output: 10,
              cacheRead: turn * 10_000 - 20,
              cacheWrite: 0,
              totalTokens: turn * 10_000,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            timestamp: turn,
          },
        ],
      });
    }
  }, BACKGROUND_CONTEXT);

describe("where a session compacts", () => {
  it("is 150k tokens for every catalog model, or Pi's own earlier threshold", () => {
    const models = catalog();

    const settings = compactionSettings(models);

    const table = models.getModels().map((model) => ({
      model: `${model.provider}/${model.id}`,
      window: model.contextWindow,
      ...thresholds(settings, model),
    }));

    expect(COMPACT_AT_TOKENS).toBe(150_000);

    for (const row of table) {
      const byDefault = { background: row.window - 49_152, blocking: row.window - 16_384 };

      expect(row, row.model).toMatchObject(
        byDefault.background <= 150_000 ? byDefault : { background: 150_000, blocking: 182_768 },
      );
    }

    const named = new Set(table.map(({ model }) => model));

    expect(
      OFFER.flatMap(({ provider, models: offer }) =>
        offer.map(({ id }) => `${provider}/${id}`).filter((id) => !named.has(id)),
      ),
    ).toEqual([]);
  });

  it("reaches the harness a Session opens", async () => {
    const open = vi.spyOn(Harness, "open");

    await env.Session.getByName(`settings-wired-${crypto.randomUUID()}`).summary("Wired");

    expect(open.mock.calls[0]?.[1].settings).toEqual(compactionSettings(catalog()));
    open.mockRestore();
  });

  it.each([
    { reported: 149_990, placed: 0 },
    { reported: 150_001, placed: 1 },
  ])("places $placed compactions after $reported reported tokens", async ({ reported, placed }) => {
    await awake(
      { reply: (turn) => (turn === 2 ? { ...TEXT_REPLY, tokens: reported } : TEXT_REPLY) },
      async ({ ask, compactions, requests }) => {
        await ask("Original request");
        await ask(wordsOf(25_000));
        expect(await compactions()).toBe(0);

        expect(await ask("Next")).toBe("done");
        expect(await compactions()).toBe(placed);
        expect(requests[2]?.text).toContain("Original request");
        expect(requests).toHaveLength(3);
      },
    );
  });

  it("holds the request back once usage is a background allowance past the target", async () => {
    await awake(
      { reply: (turn) => (turn === 2 ? { ...TEXT_REPLY, tokens: 182_769 } : TEXT_REPLY) },
      async ({ ask, compactions, requests }) => {
        await ask("Original request");
        await ask(wordsOf(25_000));

        expect(await ask("Next")).toBe("done");
        expect(await compactions()).toBe(1);
        expect(requests[2]?.text).toContain("Source-linked session checkpoint");
      },
    );
  });

  it.each(WINDOWS)(
    "compacts a stored 600k-token session once when it wakes on a %i window",
    async (window) => {
      await awake(
        { history: longHistory },
        async ({ ask, compactions, conversation, requests }) => {
          await conversation.configure(
            { model: { provider: PROVIDER, modelId: `window-${window}` } },
            BACKGROUND_CONTEXT,
          );

          for (const next of ["Carry on", "And then", "Finish"]) {
            expect(await ask(next)).toBe("done");
            expect(await compactions()).toBe(1);
          }

          expect(requests).toHaveLength(3);
          expect(requests.some(({ summarizes }) => summarizes)).toBe(false);

          for (const { text } of requests) {
            expect(text).toContain("Request 1:");
            expect(text).toContain("Request 60:");
            expect(text.length / 4).toBeLessThan(40_000);
          }
        },
      );
    },
  );

  it("sends a single message larger than the target and compacts it away once", async () => {
    await awake({}, async ({ ask, compactions, requests }) => {
      expect(await ask(wordsOf(200_000))).toBe("done");
      expect(await ask("Next")).toBe("done");
      expect(await compactions()).toBe(0);

      expect(await ask(wordsOf(25_000))).toBe("done");
      expect(await ask("Next")).toBe("done");
      expect(await ask("Next")).toBe("done");
      expect(await compactions()).toBe(1);
      expect(requests).toHaveLength(5);
    });
  });

  it("compacts inside one long turn from the memory index, without a paid summary", async () => {
    const calls = 14;

    await awake(
      {
        reply: (turn) =>
          turn <= calls
            ? {
                content: [
                  { type: "toolCall", id: `call-${turn}`, name: "container", arguments: {} },
                ],
                stopReason: "toolUse",
              }
            : TEXT_REPLY,
      },
      async ({ ask, compactions, requests }) => {
        expect(await ask("Print the logs")).toBe("done");
        expect(await compactions()).toBe(1);
        expect(requests.some(({ summarizes }) => summarizes)).toBe(false);
        expect(requests).toHaveLength(calls + 1);
        expect(requests.at(-1)?.text).toContain("Print the logs");
      },
    );
  });
});
