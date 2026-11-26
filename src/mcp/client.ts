import { Option, Schema } from "effect";
import { JsonSchemaObject, MCP_VERSION } from "../protocol/mcp.ts";
import type { McpTool } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";

export const TIMEOUT_MS = 30_000;

export const MAX_BYTES = 1 << 20;

const MAX_PAGES = 10;

export const MAX_TOOLS = 128;

const REASON_CHARS = 200;

export type McpTarget = { readonly url: string; readonly token: string | null };

export type Failed = { readonly ok: false; readonly reason: string };

export type McpCalled =
  | { readonly ok: true; readonly text: string; readonly isError: boolean }
  | Failed;

export type McpCall = (server: string, tool: string, args: Schema.Json) => Promise<McpCalled>;

type Opened = { readonly session: string | null; readonly version: string | null };

type Outgoing = {
  readonly jsonrpc: "2.0";
  readonly id?: number;
  readonly method: string;
  readonly params?: Schema.Json;
};

const Reply = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});

const replyOf = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));

const initializedOf = Schema.decodeUnknownOption(Schema.Struct({ protocolVersion: Schema.String }));

const listedOf = Schema.decodeUnknownOption(
  Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        inputSchema: Schema.optional(JsonSchemaObject),
      }),
    ),
    nextCursor: Schema.optional(Schema.String),
  }),
);

const calledOf = Schema.decodeUnknownOption(
  Schema.Struct({
    content: Schema.Array(
      Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
    ),
    isError: Schema.optional(Schema.Boolean),
    structuredContent: Schema.optional(Schema.Json),
  }),
);

const failed = (reason: string) => ({ ok: false, reason }) satisfies Failed;

export const redact = (text: string, token: string | null) =>
  token === null || token === "" ? text : text.replaceAll(token, "[redacted]");

const bounded = async (response: Response) => {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.body?.getReader();

  if (reader === undefined) {
    return Option.some("");
  }

  const decoder = new TextDecoder();
  let size = 0;
  let text = "";

  for (;;) {
    const chunk = await reader.read();

    if (chunk.done) {
      return Option.some(text + decoder.decode());
    }

    size += chunk.value.byteLength;

    if (size > MAX_BYTES) {
      await reader.cancel();

      return Option.none<string>();
    }

    text += decoder.decode(chunk.value, { stream: true });
  }
};

export const eventData = (text: string) =>
  text.split(/\r\n\r\n|\n\n|\r\r/u).flatMap((block) => {
    const data = block
      .split(/\r\n|\r|\n/u)
      .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).replace(/^ /u, "")] : []))
      .join("\n");

    return data.trim() === "" ? [] : [data];
  });

export const replyFor = (text: string, type: string, id: number) =>
  (type.includes("text/event-stream") ? eventData(text) : [text])
    .flatMap((data) => Option.toArray(replyOf(data)))
    .find((reply) => reply.id === id);

const post = async (fetch: Fetch, target: McpTarget, opened: Opened, message: Outgoing) => {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });

  if (target.token !== null) {
    headers.set("authorization", `Bearer ${target.token}`);
  }

  if (opened.session !== null) {
    headers.set("mcp-session-id", opened.session);
  }

  if (opened.version !== null) {
    headers.set("mcp-protocol-version", opened.version);
  }

  try {
    const response = await fetch(target.url, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    return { ok: true, response } as const;
  } catch (error) {
    return failed(`raiden couldn't reach the server: ${String(error)}`);
  }
};

const request = async (
  fetch: Fetch,
  target: McpTarget,
  opened: Opened,
  message: Outgoing & { readonly id: number },
) => {
  const sent = await post(fetch, target, opened, message);

  if (!sent.ok) {
    return sent;
  }

  const { response } = sent;

  const body = await bounded(response).catch(() => Option.none<string>());

  if (Option.isNone(body)) {
    return failed(`The server's reply to ${message.method} was unreadable or over 1 MiB.`);
  }

  if (!response.ok) {
    return failed(
      `The server answered ${message.method} with ${response.status}: ${body.value.slice(0, REASON_CHARS)}`,
    );
  }

  const reply = replyFor(body.value, response.headers.get("content-type") ?? "", message.id);

  if (reply === undefined) {
    return failed(`The server's reply to ${message.method} was not JSON-RPC.`);
  }

  if (reply.error !== undefined) {
    return failed(
      `The server refused ${message.method} (${reply.error.code}): ${reply.error.message}`,
    );
  }

  return {
    ok: true,
    result: reply.result ?? null,
    session: response.headers.get("mcp-session-id"),
  } as const;
};

const open = async (fetch: Fetch, target: McpTarget) => {
  const closed = { session: null, version: null } satisfies Opened;

  const initialized = await request(fetch, target, closed, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: MCP_VERSION,
      capabilities: {},
      clientInfo: { name: "raiden", version: "1" },
    },
  });

  if (!initialized.ok) {
    return initialized;
  }

  const version = initializedOf(initialized.result);

  if (Option.isNone(version)) {
    return failed("The server's initialize result had no protocolVersion.");
  }

  const opened = {
    session: initialized.session,
    version: version.value.protocolVersion,
  } satisfies Opened;

  const notified = await post(fetch, target, opened, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });

  if (notified.ok) {
    await notified.response.body?.cancel();
  }

  return { ok: true, opened } as const;
};

const schemaOf = (input: JsonSchemaObject | undefined) =>
  input?.type === "object" ? input : { type: "object", properties: {} };

const listTools = async (fetch: Fetch, target: McpTarget, opened: Opened) => {
  const tools: Array<McpTool> = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const listed = await request(fetch, target, opened, {
      jsonrpc: "2.0",
      id: page + 2,
      method: "tools/list",
      params: cursor === undefined ? {} : { cursor },
    });

    if (!listed.ok) {
      return listed;
    }

    const result = listedOf(listed.result);

    if (Option.isNone(result)) {
      return failed("The server's tools/list result was not a list of tools.");
    }

    tools.push(
      ...result.value.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: schemaOf(tool.inputSchema),
      })),
    );

    cursor = result.value.nextCursor;

    if (cursor === undefined || tools.length >= MAX_TOOLS) {
      break;
    }
  }

  return { ok: true, tools: tools.slice(0, MAX_TOOLS) } as const;
};

export const connect = async (fetch: Fetch, target: McpTarget) => {
  const opened = await open(fetch, target);

  if (!opened.ok) {
    return failed(redact(opened.reason, target.token));
  }

  const listed = await listTools(fetch, target, opened.opened);

  return listed.ok ? listed : failed(redact(listed.reason, target.token));
};

const partText = (part: { readonly type: string; readonly text?: string | undefined }) =>
  part.type === "text" ? (part.text ?? "") : `[${part.type} content]`;

export const callTool = async (
  fetch: Fetch,
  target: McpTarget,
  name: string,
  args: Schema.Json,
) => {
  const opened = await open(fetch, target);

  if (!opened.ok) {
    return failed(redact(opened.reason, target.token));
  }

  const called = await request(fetch, target, opened.opened, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name, arguments: args },
  });

  if (!called.ok) {
    return failed(redact(called.reason, target.token));
  }

  const result = calledOf(called.result);

  if (Option.isNone(result)) {
    return failed("The server's tools/call result had no content.");
  }

  const text =
    result.value.content.length === 0 && result.value.structuredContent !== undefined
      ? JSON.stringify(result.value.structuredContent)
      : result.value.content.map(partText).join("\n");

  return {
    ok: true,
    text: redact(text, target.token),
    isError: result.value.isError === true,
  } as const;
};
