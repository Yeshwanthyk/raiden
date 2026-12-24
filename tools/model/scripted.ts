import { Option, Schema } from "effect";
import { github } from "./github.ts";
import { mcpServer } from "./mcp.ts";

const MODEL_HOST = "api.anthropic.com";

const RELEASE_HOST = "model.raiden.test";

const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
});

const Message = Schema.Struct({
  role: Schema.String,
  content: Schema.Union([Schema.String, Schema.Array(Block)]),
});

const Asked = Schema.Struct({
  messages: Schema.Array(Message),
  thread: Schema.optionalKey(
    Schema.Struct({ previous_message_id: Schema.optionalKey(Schema.String) }),
  ),
});

const askedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Asked));

type Message = typeof Message.Type;

type Wire = Schema.Json;

const frame = (type: string, data: Readonly<Record<string, Wire>>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

const USAGE = { input_tokens: 1, output_tokens: 1 };

const message = (id: string, block: Wire, delta: Wire, stop: string, withStatus = false) =>
  [
    frame("message_start", {
      message: {
        id,
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        content: [],
        usage: USAGE,
      },
    }),
    frame("content_block_start", { index: 0, content_block: block }),
    frame("content_block_delta", { index: 0, delta }),
    frame("content_block_stop", { index: 0 }),
    ...(withStatus
      ? [
          frame("content_block_start", {
            index: 1,
            content_block: {
              type: "tool_use",
              id: "second_" + id,
              name: "subagent_status",
              input: {},
            },
          }),
          frame("content_block_delta", {
            index: 1,
            delta: { type: "input_json_delta", partial_json: "{}" },
          }),
          frame("content_block_stop", { index: 1 }),
        ]
      : []),
    frame("message_delta", { delta: { stop_reason: stop }, usage: USAGE }),
    frame("message_stop", {}),
  ].join("");

const said = (id: string, text: string) =>
  message(id, { type: "text", text: "" }, { type: "text_delta", text }, "end_turn");

const called = (id: string, name: string, input: string, withStatus: boolean) =>
  message(
    id,
    { type: "tool_use", id: `tool_${id}`, name, input: {} },
    { type: "input_json_delta", partial_json: input },
    "tool_use",
    withStatus,
  );

const textOf = (content: Message["content"]) =>
  Schema.is(Schema.String)(content)
    ? content
    : content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join("\n");

const held = new Map<string, () => void>();

const released = new Set<string>();

const hold = async (path: string) =>
  new Promise<void>((resolve) => {
    if (released.has(path)) {
      resolve();
    } else {
      held.set(path, resolve);
    }
  });

const release = (path: string) => {
  released.add(path);
  held.get(path)?.();

  return new Response(null, { status: 204 });
};

type Turn = { readonly text: string; readonly round: number };

const turns = new Map<string, Turn>();

let answers = 0;

const CALL = /^(?:\+|- \S+ · )?call (?<tool>\S+) (?<input>\{.*\})$/gmu;

const HOLD = /^\+?hold (?<id>\S+)$/mu;

const turnOf = ({ messages, thread }: typeof Asked.Type) => {
  const text = textOf(messages.findLast((each) => each.role === "user")?.content ?? "");

  const before = turns.get(thread?.previous_message_id ?? "");

  if (text.startsWith("<raiden-parent/>\nFile your previous answer now")) {
    const next = [before?.text ?? "", ...messages.map((message) => textOf(message.content))]
      .join("\n")
      .match(/^retry (call .+)$/mu)?.[1];

    if (next !== undefined) {
      return { text: next, round: 0 };
    }
  }

  return text === "" && before !== undefined
    ? ({ text: before.text, round: before.round + 1 } satisfies Turn)
    : ({ text, round: 0 } satisfies Turn);
};

const answer = async (turn: Turn) => {
  const { text, round } = turn;

  const waiting = HOLD.exec(text)?.groups?.["id"];

  if (waiting !== undefined) {
    await hold(`/release/${waiting}`);
  }

  answers += 1;

  const id = `msg_${answers}`;

  turns.set(id, turn);

  const call = [...text.matchAll(CALL)][round]?.groups;

  if (call !== undefined) {
    return called(id, call["tool"] ?? "", call["input"] ?? "{}", text.includes("with-status\n"));
  }

  return said(
    id,
    round > 0 || text === ""
      ? "Answer: after the call"
      : `Answer: ${text.trim().split("\n").at(-1) ?? ""}`,
  );
};

const REFUSED = {
  type: "error",
  error: { type: "invalid_request_error", message: "The model said no." },
} as const;

type Call = {
  readonly url: string;
  readonly method: string;
  readonly headers: Iterable<readonly [string, string]>;
  readonly body: ArrayBuffer;
};

const unscripted = ({ url, method }: Call) =>
  Response.json(
    { error: `No real network in tests: ${method} ${url} has no scripted answer.` },
    { status: 421 },
  );

export const scripted = async (call: Call) => {
  const url = new URL(call.url);

  if (
    url.origin === "https://api.cloudflare.com" &&
    [
      "/client/v4/accounts/subtitle-test/ai/run/@cf/ibm-granite/granite-4.0-h-micro",
      "/client/v4/accounts/subtitle-test/ai/run/@cf/thinkingmachines/inkling-2-small",
    ].includes(url.pathname)
  ) {
    const asked = Option.getOrThrow(askedOf(new TextDecoder().decode(call.body)));
    const text = textOf(asked.messages.find((message) => message.role === "user")?.content ?? "");

    const chunk = {
      choices: [
        {
          index: 0,
          delta: { content: url.pathname.endsWith("inkling-2-small") ? "Alternate model" : text },
          finish_reason: text === "Clipped" ? "length" : "stop",
        },
      ],
    };

    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  if (url.host === "opencode.ai" && url.pathname.endsWith("/chat/completions")) {
    const credential = new Headers([...call.headers].map(([name, value]) => [name, value])).get(
      "authorization",
    );

    if (credential === "Bearer go-disabled") {
      return Response.json({ error: { message: "Model access is disabled" } }, { status: 403 });
    }

    if (credential === "Bearer go-enabled") {
      const chunk = {
        choices: [{ index: 0, delta: { content: "Hi." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
      };

      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }
  }

  if (url.host === RELEASE_HOST) {
    return release(url.pathname);
  }

  if (
    url.origin === "https://bedrock.us-west-2.amazonaws.com" &&
    url.pathname === "/foundation-models" &&
    call.method === "GET"
  ) {
    return new Headers([...call.headers].map(([name, value]) => [name, value])).get(
      "authorization",
    ) === "Bearer bedrock-fixture-only"
      ? Response.json({ modelSummaries: [] })
      : Response.json(REFUSED, { status: 403 });
  }

  if (
    url.origin === "https://bedrock-runtime.us-west-2.amazonaws.com" &&
    url.pathname === "/openai/v1/chat/completions"
  ) {
    const decoded = Schema.decodeUnknownOption(
      Schema.fromJsonString(
        Schema.Struct({
          model: Schema.Literal("openai.gpt-oss-20b-1:0"),
          stream: Schema.Literal(true),
        }),
      ),
    )(new TextDecoder().decode(call.body));

    if (
      Option.isNone(decoded) ||
      new Headers([...call.headers].map(([name, value]) => [name, value])).get("authorization") !==
        "Bearer bedrock-fixture-only"
    ) {
      return Response.json(REFUSED, { status: 403 });
    }

    const request = new TextDecoder().decode(call.body);

    if (request.includes("hold-check")) {
      await hold("/release/hold-check");
    }

    const content =
      request.includes("Prepare one item") || request.includes("scheduled read-only check")
        ? request.includes("quiet-check")
          ? "QUIET"
          : JSON.stringify({
              title: "Release blocked",
              body: "The build failed.",
              source: "release",
            })
        : "Second model";

    const chunk = {
      choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
    };

    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  if (
    url.origin === "https://bedrock-runtime.us-west-2.amazonaws.com" &&
    url.pathname === "/anthropic/v1/messages"
  ) {
    const headers = new Headers([...call.headers].map(([name, value]) => [name, value]));

    const decoded = Schema.decodeUnknownOption(
      Schema.fromJsonString(
        Schema.Struct({
          model: Schema.Literals([
            "global.anthropic.claude-sonnet-5",
            "global.anthropic.claude-sonnet-5-5",
          ]),
          stream: Schema.Literal(true),
        }),
      ),
    )(new TextDecoder().decode(call.body));

    if (
      Option.isNone(decoded) ||
      headers.get("x-api-key") !== "bedrock-fixture-only" ||
      headers.get("anthropic-version") !== "2023-06-01"
    ) {
      return Response.json(REFUSED, { status: 403 });
    }

    const asked = Option.getOrThrow(askedOf(new TextDecoder().decode(call.body)));

    return new Response(await answer(turnOf(asked)), {
      headers: { "content-type": "text/event-stream" },
    });
  }

  if (url.host !== MODEL_HOST) {
    return mcpServer(url, call.method, call.body) ?? (await github(call)) ?? unscripted(call);
  }

  const asked = Option.getOrThrow(askedOf(new TextDecoder().decode(call.body)));

  const turn = turnOf(asked);

  return turn.round === 0 && /^fail$/mu.test(turn.text)
    ? Response.json(REFUSED, { status: 400 })
    : new Response(await answer(turn), { headers: { "content-type": "text/event-stream" } });
};
