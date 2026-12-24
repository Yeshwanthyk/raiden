import { env } from "cloudflare:workers";
import type { AssistantMessage, AssistantMessageEvent, FetchFunction } from "@earendil-works/pi-ai";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { Effect, Layer, Result } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openEdge } from "../../core/edge.ts";
import { bridgesOf } from "../bridges.ts";
import { testCall } from "../catalog.ts";
import { billed, lines, remoteClaudeApi } from "./remote.ts";
import { refusedToken } from "./vendor.ts";
import {
  CLAUDE_API,
  CLAUDE_BILLING,
  CLAUDE_SILENCE_MS,
  CLAUDE_STREAM,
  emptyAnswer,
  failedAnswer,
  silent,
  wireOf,
} from "./wire.ts";
import type { ClaudeEvent, ClaudeLine } from "./wire.ts";

const edge = openEdge(Layer.empty);

const TOKEN = "sk-ant-oat01-not-a-real-token";

const { compat: _compat, ...MODEL } = ANTHROPIC_MODELS["claude-haiku-4-5"];

const HAIKU = { ...MODEL, api: CLAUDE_API, provider: "claude" };

const CONTEXT = normalizeContext({
  messages: [{ role: "user", content: "Say hi.", timestamp: 1 }],
});

const TEXT = { type: "text", text: "hello world" } as const;

const CALL = {
  type: "toolCall",
  id: "toolu_1",
  name: "read",
  arguments: { path: "README.md" },
} as const;

const TURNED_AWAY = "Failed to authenticate. API Error: 401 OAuth access token is invalid.";

const CREDITS = "API Error: 400 You're out of extra usage.";

const answered = (reason: "stop" | "toolUse", content: AssistantMessage["content"]) =>
  ({ ...emptyAnswer(HAIKU, reason), content }) satisfies AssistantMessage;

const finished = (reason: "stop" | "toolUse", content: AssistantMessage["content"]) =>
  ({ type: "done", reason, message: answered(reason, content) }) satisfies ClaudeEvent;

const ndjson = (events: ReadonlyArray<ClaudeEvent>) =>
  events.map((event) => `${JSON.stringify(event)}\n`).join("");

const streamed = (events: ReadonlyArray<ClaudeEvent>) => new Response(ndjson(events));

const failing = (message: string) => async () => streamed([failedAnswer(HAIKU, "error", message)]);

const collect = async (
  bridge: FetchFunction,
  signal = new AbortController().signal,
  silenceMs?: number,
) => {
  const seen: Array<AssistantMessageEvent> = [];

  for await (const event of remoteClaudeApi(bridge, silenceMs).streamSimple(HAIKU, CONTEXT, {
    apiKey: TOKEN,
    sessionId: "session-1",
    signal,
  })) {
    seen.push(event);
  }

  return seen;
};

const failureOf = async (bridge: FetchFunction, signal?: AbortSignal, silenceMs?: number) => {
  const last = (await collect(bridge, signal, silenceMs)).at(-1);

  return last?.type === "error" ? last.error : undefined;
};

const outcome = async (bridge: FetchFunction) => {
  const tested = await edge.runPromise(
    Effect.result(testCall("claude", TOKEN, { claude: bridge })),
  );

  return Result.isSuccess(tested) ? tested.success : tested.failure._tag;
};

describe("Claude bridge", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("streams a text answer, building the partial itself", async () => {
    const requests: Array<Request> = [];

    const events = await collect(async (input, init) => {
      requests.push(new Request(input, init));

      return streamed([
        { type: "start" },
        { type: "text_start", contentIndex: 0 },
        { type: "text_delta", contentIndex: 0, delta: "hello " },
        { type: "text_delta", contentIndex: 0, delta: "world" },
        { type: "text_end", contentIndex: 0, content: "hello world" },
        finished("stop", [TEXT]),
      ]);
    });

    expect(events.map((event) => event.type)).toEqual([
      "start",
      "text_start",
      "text_delta",
      "text_delta",
      "text_end",
      "done",
    ]);

    const end = events[4];

    expect(end?.type === "text_end" && end.partial.content).toEqual([TEXT]);

    const last = events.at(-1);

    expect(last?.type === "done" && last.message).toMatchObject({
      provider: "claude",
      model: "claude-haiku-4-5",
      stopReason: "stop",
      content: [TEXT],
    });
    expect(requests.map((request) => request.url)).toEqual([CLAUDE_STREAM]);
    expect(await requests[0]?.json()).toMatchObject({
      model: { id: "claude-haiku-4-5" },
      context: { messages: CONTEXT.messages },
      options: { apiKey: TOKEN, sessionId: "session-1" },
    });
  });

  it("streams a tool call with its arguments as they arrive", async () => {
    const events = await collect(async () =>
      streamed([
        { type: "start" },
        { type: "toolcall_start", contentIndex: 0, id: "toolu_1", name: "read" },
        { type: "toolcall_delta", contentIndex: 0, delta: '{"path":"READ' },
        { type: "toolcall_delta", contentIndex: 0, delta: 'ME.md"}' },
        { type: "toolcall_end", contentIndex: 0, toolCall: CALL },
        finished("toolUse", [CALL]),
      ]),
    );

    const ended = events.find((event) => event.type === "toolcall_end");

    expect(ended?.type === "toolcall_end" && ended.partial.content).toEqual([CALL]);

    const last = events.at(-1);

    expect(last?.type === "done" && last.reason).toBe("toolUse");
    expect(last?.type === "done" && last.message.content).toEqual([CALL]);
  });

  it("sends every event without its partial and reads it back", async () => {
    const partial = answered("toolUse", [TEXT, CALL]);

    const sent = [
      { type: "start", partial },
      { type: "text_start", contentIndex: 0, partial },
      { type: "text_delta", contentIndex: 0, delta: "hello world", partial },
      { type: "text_end", contentIndex: 0, content: "hello world", partial },
      { type: "toolcall_start", contentIndex: 1, partial },
      { type: "toolcall_delta", contentIndex: 1, delta: '{"path":"README.md"}', partial },
      { type: "toolcall_end", contentIndex: 1, toolCall: CALL, partial },
      { type: "done", reason: "toolUse", message: partial },
    ] satisfies ReadonlyArray<AssistantMessageEvent>;

    const wire = sent.map((event) => wireOf(event));

    expect(wire.some((event) => "partial" in event)).toBe(false);

    const events = await collect(async () => streamed(wire));

    expect(events.map((event) => event.type)).toEqual(sent.map((event) => event.type));

    const end = events.find((event) => event.type === "toolcall_end");

    expect(end?.type === "toolcall_end" && end.partial.content).toEqual([TEXT, CALL]);
  });

  it("reads events split anywhere across chunks", async () => {
    const chunks = new ReadableStream<string>({
      start(controller) {
        for (const character of '{"a":1}\n\n{"b":2}\n{"c":3}') {
          controller.enqueue(character);
        }

        controller.close();
      },
    });

    const read: Array<string> = [];

    for await (const line of chunks.pipeThrough(lines())) {
      read.push(line);
    }

    expect(read).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });

  it("passes the bridge's own error through", async () => {
    expect(await failureOf(failing("API Error: 529 Overloaded"))).toMatchObject({
      stopReason: "error",
      errorMessage: "API Error: 529 Overloaded",
    });
  });

  it("calls an early end, a bad line and a lost connection retryable failures", async () => {
    const cut = await failureOf(async () => streamed([{ type: "start" }]));

    const garbled = await failureOf(async () => new Response('{"type":"nope"}\n'));

    const skipped = await failureOf(async () =>
      streamed([{ type: "start" }, { type: "text_start", contentIndex: 3 }]),
    );

    const lost = await failureOf(async () => {
      throw new TypeError("network connection lost");
    });

    expect(cut?.errorMessage).toBe("fetch failed: the Claude bridge ended early");
    expect(garbled?.errorMessage).toMatch(/^fetch failed: /u);
    expect(skipped?.errorMessage).toContain("content block 3 out of order");
    expect(lost?.errorMessage).toBe("fetch failed: network connection lost");
    expect(
      [cut, garbled, skipped, lost].map(
        (message) => message !== undefined && isRetryableAssistantError(message),
      ),
    ).toEqual([true, true, true, true]);
  });

  it("stops as aborted and hands the abort to the bridge request", async () => {
    const abort = new AbortController();
    const cancelled: Array<string> = [];

    const error = await failureOf(async (_input, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            cancelled.push("bridge");
            controller.error(new Error("aborted"));
          });
          controller.enqueue(new TextEncoder().encode(ndjson([{ type: "start" }])));
          queueMicrotask(() => abort.abort());
        },
      });

      return new Response(body);
    }, abort.signal);

    expect(error).toMatchObject({
      stopReason: "aborted",
      errorMessage: "The request was aborted.",
    });
    expect(cancelled).toEqual(["bridge"]);
  });

  it("ends a request that goes silent with a reason, stops the bridge, and does not retry", async () => {
    const stopped: Array<string> = [];

    const unanswered = await failureOf(
      async (_input, init) =>
        new Promise<Response>(() => {
          init?.signal?.addEventListener("abort", () => {
            stopped.push("unanswered");
          });
        }),
      undefined,
      50,
    );

    const cut = await failureOf(
      async (_input, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener("abort", () => {
                stopped.push("cut");
              });
              controller.enqueue(new TextEncoder().encode(ndjson([{ type: "start" }])));
            },
          }),
        ),
      undefined,
      50,
    );

    expect([unanswered?.errorMessage, cut?.errorMessage]).toEqual([
      silent("The Claude container", 50),
      silent("The Claude container", 50),
    ]);
    expect(silent("Claude", CLAUDE_SILENCE_MS)).toBe(
      "Claude went silent: nothing arrived for 90 seconds, so raiden stopped this request. Retry, or switch models.",
    );
    expect(
      [unanswered, cut].map(
        (message) => message !== undefined && isRetryableAssistantError(message),
      ),
    ).toEqual([false, false]);
    expect(stopped).toEqual(["unanswered", "cut"]);
  });

  it("leaves a live answer alone however long it takes", async () => {
    vi.useFakeTimers();

    const started = Date.now();

    const sent = [
      { type: "start" },
      ...Array.from({ length: 10 }, () => ({ type: "alive" }) as const),
      { type: "text_start", contentIndex: 0 },
      ...Array.from(
        { length: 10 },
        () => ({ type: "text_delta", contentIndex: 0, delta: "." }) as const,
      ),
      { type: "text_end", contentIndex: 0, content: ".........." },
      finished("stop", [TEXT]),
    ] satisfies ReadonlyArray<ClaudeLine>;

    const events = await collect(
      async () => {
        const left = sent.map((line) => new TextEncoder().encode(`${JSON.stringify(line)}\n`));

        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              const next = left.shift();

              if (next === undefined) {
                controller.close();

                return;
              }

              await vi.advanceTimersByTimeAsync(300);
              controller.enqueue(next);
            },
          }),
        );
      },
      undefined,
      400,
    );

    expect(Date.now() - started).toBeGreaterThan(800);
    expect(events.at(-1)?.type).toBe("done");
    expect(events.map((event) => event.type)).not.toContain("alive");
  });

  it("rewrites a usage-credit rejection into a billing error that is not retried", async () => {
    const error = await failureOf(failing(CREDITS));

    expect(error?.errorMessage).toMatch(/^Claude Code billing: .*Original error: API Error: 400/u);
    expect(error !== undefined && isRetryableAssistantError(error)).toBe(false);
    expect(billed("Third-party apps now draw from your extra usage.")).toContain(CLAUDE_BILLING);
    expect(billed(billed(CREDITS))).toBe(billed(CREDITS));
    expect(billed("API Error: 529 Overloaded")).toBe("API Error: 529 Overloaded");
  });

  it("says the deploy has no Claude container, and does not retry", async () => {
    const error = await failureOf(bridgesOf(env).claude);

    expect(error?.errorMessage).toBe("501 This deploy has no Claude container.");
    expect(error !== undefined && isRetryableAssistantError(error)).toBe(false);
  });
});

describe("Claude setup token", () => {
  it("takes only a setup token, before any network call", async () => {
    const reached: Array<string> = [];

    const bridge = async () => {
      reached.push("bridge");

      return streamed([]);
    };

    const [apiKey, other] = await Promise.all(
      ["sk-ant-api03-not-a-real-key", "not-a-token"].map(async (key) =>
        edge.runPromise(Effect.result(testCall("claude", key, { claude: bridge }))),
      ),
    );

    expect(apiKey !== undefined && Result.isFailure(apiKey) && apiKey.failure.refusal).toBe(
      "Claude refused the key: that's an API key; paste the token `claude setup-token` prints (sk-ant-oat…), or use the Anthropic API key row",
    );
    expect(other !== undefined && Result.isFailure(other) && other.failure.refusal).toBe(
      "Claude refused the key: paste the token `claude setup-token` prints (sk-ant-oat…)",
    );
    expect(reached).toEqual([]);
  });

  it("keeps a token Claude Code answers with", async () => {
    expect(await outcome(async () => streamed([{ type: "start" }, finished("stop", [TEXT])]))).toBe(
      TOKEN,
    );
  });

  it("refuses a token Anthropic rejects or wants to bill to usage credits", async () => {
    expect(await outcome(failing(TURNED_AWAY))).toBe("KeyRefused");
    expect(await outcome(failing(CREDITS))).toBe("KeyRefused");
    expect(await outcome(failing(`${CLAUDE_BILLING} stopped.`))).toBe("KeyRefused");
    expect(refusedToken("Failed to authenticate. API Error: 403 Forbidden")).toBe(true);
    expect(refusedToken("403 Forbidden")).toBe(true);
  });

  it("leaves the test unfinished on an outage", async () => {
    expect(await outcome(failing("API Error: 529 Overloaded"))).toBe("TestUnfinished");
    expect(await outcome(async () => new Response("starting", { status: 503 }))).toBe(
      "TestUnfinished",
    );
    expect(
      await outcome(async () => {
        throw new TypeError("network connection lost");
      }),
    ).toBe("TestUnfinished");
    expect(refusedToken("fetch failed: 401 bytes short")).toBe(false);
  });
});
