import { Result, Schema } from "effect";
import { CreateSession, Listing, SessionId } from "../protocol/home.ts";
import type { Row } from "../protocol/home.ts";
import { MCP_VERSION, MCP_VERSIONS } from "../protocol/mcp.ts";
import type { SessionTool } from "../protocol/mcp.ts";
import { IdempotencyKey, Snapshot } from "../protocol/session.ts";
import { MCP } from "../session/words.ts";
import type { McpCall } from "./client.ts";
import { CODE_TIMEOUT_MS, codemodeFor } from "./codemode.ts";

export type Inner = (request: Request) => Promise<Response>;

export type Owner = {
  readonly tools: () => Promise<ReadonlyArray<SessionTool>>;
  readonly call: McpCall;
};

const MAX_CODE = 64 * 1024;

const RUN_CODE = "run_code";

const Code = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_CODE)).annotate({
  description:
    "The body of an async JavaScript function. Top-level await and return work. Call tools as `await tools.<name>(args)`; each resolves to the tool's text. console.log and text() add to the output.",
});

type ToolResult = {
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly isError?: true;
};

const Message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Json),
});

const messageOf = Schema.decodeUnknownResult(Schema.fromJsonString(Message));

const initializeOf = Schema.decodeUnknownResult(Schema.Struct({ protocolVersion: Schema.String }));

const callOf = Schema.decodeUnknownResult(
  Schema.Struct({ name: Schema.String, arguments: Schema.optionalKey(Schema.Json) }),
);

const listingOf = Schema.decodeUnknownResult(Schema.fromJsonString(Listing));

const snapshotOf = Schema.decodeUnknownResult(Schema.fromJsonString(Snapshot));

const DEFAULT_LAST = 10;

const SEARCHED = ["title", "prompt", "repo"] as const;

const text = (value: string) => ({ content: [{ type: "text", text: value }] }) satisfies ToolResult;

const failure = (value: string) =>
  ({ content: [{ type: "text", text: value }], isError: true }) satisfies ToolResult;

const unreadable = failure("raiden sent a reply this server could not read.");

const rpc = <Body extends object>(id: string | number, body: Body) =>
  Response.json({ jsonrpc: "2.0", id, ...body });

const brief = (row: Row) => ({
  id: row.id,
  title: row.title ?? row.prompt,
  repo: row.repo,
  status: row.ui._tag,
  kind: row.kind ?? "session",
  updated: row.updated,
});

const matches = (row: Row, search: string | undefined) => {
  const needle = search?.trim().toLowerCase() ?? "";

  return (
    needle === "" || SEARCHED.some((field) => (row[field] ?? "").toLowerCase().includes(needle))
  );
};

export const sessionIdFor = async (key: string) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));

  return `mcp-${Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32)}`;
};

const tool = <S extends Schema.ConstraintDecoder<unknown>>(
  name: string,
  description: string,
  input: S,
  readOnly: boolean,
  run: (args: S["Type"]) => Promise<ToolResult>,
) => ({
  definition: {
    name,
    description,
    inputSchema: Schema.toJsonSchemaDocument(input).schema,
    annotations: { readOnlyHint: readOnly },
  },
  call: async (args: Schema.Json | undefined) => {
    const decoded = Schema.decodeUnknownResult(input)(args ?? {});

    return Result.isFailure(decoded) ? failure(decoded.failure.message) : run(decoded.success);
  },
});

const MAX_KEY = 256 - MCP.length;

const keyed = (key: string) => `${MCP}${key}`;

const Key = Schema.optionalKey(IdempotencyKey.check(Schema.isMaxLength(MAX_KEY))).annotate({
  description:
    "An idempotency key you choose. Repeating the call with the same key and arguments returns the first call's result instead of acting again.",
});

const Text = CreateSession.fields.text;

export const mcp = async (request: Request, inner: Inner, owner: Owner) => {
  const { origin } = new URL(request.url);

  const api = async (
    method: string,
    path: string,
    body: Schema.Json | undefined,
    key: string | undefined,
  ) => {
    const headers = new Headers();

    if (body !== undefined) {
      headers.set("content-type", "application/json");
    }

    if (key !== undefined) {
      headers.set("idempotency-key", key);
    }

    const response = await inner(
      new Request(`${origin}${path}`, {
        method,
        headers,
        body: body === undefined ? null : JSON.stringify(body),
      }),
    );

    return { ok: response.ok, text: await response.text() };
  };

  const passThrough = async (
    method: string,
    path: string,
    body: Schema.Json | undefined,
    key: string | undefined,
  ) => {
    const reply = await api(method, path, body, key);

    return reply.ok ? text(reply.text) : failure(reply.text);
  };

  const tools = [
    tool(
      "list_sessions",
      "List raiden's coding sessions, newest first. `search` matches titles, prompts and repositories.",
      Schema.Struct({ search: Schema.optionalKey(Schema.String) }),
      true,
      async ({ search }) => {
        const reply = await api("GET", "/api/sessions", undefined, undefined);

        if (!reply.ok) {
          return failure(reply.text);
        }

        const listing = listingOf(reply.text);

        return Result.isFailure(listing)
          ? unreadable
          : text(
              JSON.stringify(
                listing.success.sessions
                  .filter((row) => matches(row, search))
                  .map(brief)
                  .toSorted((left, right) => right.updated - left.updated),
              ),
            );
      },
    ),
    tool(
      "create_session",
      "Start a raiden coding session on a GitHub repository (owner/repo) with a prompt. Follow it with read_session.",
      Schema.Struct({ repo: CreateSession.fields.repo, text: Text, key: Key }),
      false,
      async ({ repo, text: prompt, key }) => {
        const id = key === undefined ? `mcp-${crypto.randomUUID()}` : await sessionIdFor(key);

        return passThrough("POST", "/api/sessions", { id, repo, text: prompt }, keyed(key ?? id));
      },
    ),
    tool(
      "read_session",
      "Read a session's state and its last transcript lines. `busy: true` means the agent is still working.",
      Schema.Struct({
        id: SessionId,
        last: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
        ).annotate({
          description: `How many transcript lines to show, 1 to 50; default ${DEFAULT_LAST}.`,
        }),
      }),
      true,
      async ({ id, last }) => {
        const reply = await api("GET", `/api/sessions/${id}/snapshot`, undefined, undefined);

        if (!reply.ok) {
          return failure(reply.text);
        }

        const snapshot = snapshotOf(reply.text);

        return Result.isFailure(snapshot)
          ? unreadable
          : text(
              JSON.stringify({
                ...snapshot.success,
                lines: snapshot.success.lines.slice(-(last ?? DEFAULT_LAST)),
              }),
            );
      },
    ),
    tool(
      "send_message",
      "Send the session's agent another message. A busy agent takes it after its current turn.",
      Schema.Struct({ id: SessionId, text: Text, key: Key }),
      false,
      async ({ id, text: message, key }) =>
        passThrough(
          "POST",
          `/api/sessions/${id}/messages`,
          { text: message },
          keyed(key ?? crypto.randomUUID()),
        ),
    ),
    tool(
      "get_diff",
      "Read the session's uncommitted and committed changes as a unified diff.",
      Schema.Struct({ id: SessionId }),
      true,
      async ({ id }) => passThrough("GET", `/api/sessions/${id}/changes`, undefined, undefined),
    ),
    tool(
      "ship_pr",
      "Push the session's branch and open, or update, its GitHub pull request.",
      Schema.Struct({ id: SessionId, key: Key }),
      false,
      async ({ id, key }) =>
        passThrough("POST", `/api/sessions/${id}/ship`, {}, key ?? crypto.randomUUID()),
    ),
  ];

  const coding = async () => {
    const code = codemodeFor(await owner.tools().catch(() => []), owner.call);

    return tool(
      RUN_CODE,
      `Run a JavaScript script in a sandbox that calls the owner's MCP server tools. Fan calls out with Promise.all, filter and join their results in the script, and return only what you need. The script has no network or timers and ends after ${CODE_TIMEOUT_MS / 1000} seconds. Its tools:\n\n${code.declarations}`,
      Schema.Struct({ code: Code }),
      false,
      async (args) => {
        const ran = await code.run(args.code);

        return ran.ok ? text(ran.text) : failure(ran.text);
      },
    );
  };

  if (request.method !== "POST") {
    return new Response("Use POST.", { status: 405, headers: { allow: "POST" } });
  }

  const message = messageOf(await request.text());

  if (Result.isFailure(message)) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32_600, message: "Invalid request" } },
      { status: 400 },
    );
  }

  const { id, method, params } = message.success;

  if (id === undefined || method === undefined) {
    return new Response(null, { status: 202 });
  }

  if (method === "initialize") {
    const asked = initializeOf(params);

    const protocolVersion = MCP_VERSIONS.find(
      (version) => Result.isSuccess(asked) && version === asked.success.protocolVersion,
    );

    return rpc(id, {
      result: {
        protocolVersion: protocolVersion ?? MCP_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "raiden", version: "1" },
      },
    });
  }

  if (method === "ping") {
    return rpc(id, { result: {} });
  }

  if (method === "tools/list") {
    return rpc(id, {
      result: { tools: [...tools, await coding()].map((entry) => entry.definition) },
    });
  }

  if (method === "tools/call") {
    const call = callOf(params);

    const found = Result.isFailure(call)
      ? undefined
      : (tools.find((entry) => entry.definition.name === call.success.name) ??
        (call.success.name === RUN_CODE ? await coding() : undefined));

    if (Result.isFailure(call) || found === undefined) {
      return rpc(id, { error: { code: -32_602, message: "Unknown tool" } });
    }

    return rpc(id, { result: await found.call(call.success.arguments) });
  }

  return rpc(id, { error: { code: -32_601, message: `Method not found: ${method}` } });
};
