import { Option, Schema } from "effect";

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

const Asked = Schema.Struct({ messages: Schema.Array(Message) });

const askedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Asked));

type Message = typeof Message.Type;

type Wire = Schema.Json;

const frame = (type: string, data: Readonly<Record<string, Wire>>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

const USAGE = { input_tokens: 1, output_tokens: 1 };

const message = (block: Wire, delta: Wire, stop: string) =>
  [
    frame("message_start", {
      message: {
        id: "msg_scripted",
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
    frame("message_delta", { delta: { stop_reason: stop }, usage: USAGE }),
    frame("message_stop", {}),
  ].join("");

const said = (text: string) =>
  message({ type: "text", text: "" }, { type: "text_delta", text }, "end_turn");

const called = (id: string, name: string, input: string) =>
  message(
    { type: "tool_use", id, name, input: {} },
    { type: "input_json_delta", partial_json: input },
    "tool_use",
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

let calls = 0;

const CALL = /^call (?<tool>\S+) (?<input>\{.*\})$/mu;

const HOLD = /^hold (?<id>\S+)$/mu;

const answer = async (text: string) => {
  const waiting = HOLD.exec(text)?.groups?.["id"];

  if (waiting !== undefined) {
    await hold(`/release/${waiting}`);
  }

  const call = CALL.exec(text)?.groups;

  if (call !== undefined) {
    calls += 1;

    return called(`toolu_${calls}`, call["tool"] ?? "", call["input"] ?? "{}");
  }

  return said(
    text === "" ? "Answer: after the call" : `Answer: ${text.trim().split("\n").at(-1) ?? ""}`,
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

const passed = async ({ url, method, headers, body }: Call) =>
  fetch(url, {
    method,
    headers: Array.from(headers, ([name, value]) => [name, value] as const),
    body: body.byteLength === 0 ? null : body,
    redirect: "manual",
  });

export const scripted = async (call: Call) => {
  const url = new URL(call.url);

  if (url.host === RELEASE_HOST) {
    return release(url.pathname);
  }

  if (url.host !== MODEL_HOST) {
    return passed(call);
  }

  const asked = Option.getOrThrow(askedOf(new TextDecoder().decode(call.body)));

  const text = textOf(asked.messages.findLast((each) => each.role === "user")?.content ?? "");

  return /^fail$/mu.test(text)
    ? Response.json(REFUSED, { status: 400 })
    : new Response(await answer(text), { headers: { "content-type": "text/event-stream" } });
};
