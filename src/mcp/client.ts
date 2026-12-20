import {
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  extractWWWAuthenticateParams,
} from "@modelcontextprotocol/client";
import type { ElicitResult, ElicitRequestParams } from "@modelcontextprotocol/client";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/client/validators/cf-worker";
import type { Schema } from "effect";
import ipaddr from "ipaddr.js";
import type { McpTool, McpHeaders } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { catalog, invoke, MAX_BYTES, TIMEOUT_MS } from "./operations.ts";

export { MAX_BYTES, TIMEOUT_MS } from "./operations.ts";

export type SessionHandle = { id: string; version: string };

export type Interaction = {
  ask: (params: ElicitRequestParams) => Promise<ElicitResult>;
  changed: () => void;
  connected?: (session: SessionHandle | undefined) => void;
};

export type McpTarget = {
  url: string;
  token: string | null;
  headers?: typeof McpHeaders.Type;
  sse?: boolean;
  local?: boolean;
  session?: SessionHandle;
};

export type Challenge = ReturnType<typeof extractWWWAuthenticateParams>;

export type Failed = { readonly ok: false; readonly reason: string };

export type McpCalled =
  | { readonly ok: true; readonly text: string; readonly isError: boolean }
  | Failed;

export type McpCall = (server: string, tool: string, args: Schema.Json) => Promise<McpCalled>;

export const safeUrl = (url: URL, local = false) => {
  const host = url.hostname.replaceAll(/^\[|\]$/gu, "").replace(/\.$/u, "");

  if (url.username || url.password || url.hash) {
    return false;
  }

  if (local && ["localhost", "127.0.0.1", "::1"].includes(host)) {
    return ["http:", "https:"].includes(url.protocol);
  }

  if (url.protocol !== "https:") {
    return false;
  }

  if (ipaddr.isValid(host)) {
    return ipaddr.process(host).range() === "unicast";
  }

  return host.includes(".") && !/\.(?:local|localhost|internal|home|lan)$/iu.test(host);
};

export const guarded =
  (network: Fetch, localOrigin?: string, timeout = TIMEOUT_MS) =>
  async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);

    if (!safeUrl(url, url.origin === localOrigin)) {
      throw new Error("MCP requires a public HTTPS URL");
    }

    const signal = AbortSignal.timeout(timeout);

    const response = await network(url.href, {
      ...init,
      redirect: "manual",
      signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error("MCP redirect blocked");
    }

    if (!response.body) {
      return response;
    }

    let size = 0;

    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;

          if (size > MAX_BYTES) {
            throw new Error("MCP reply too large");
          }

          controller.enqueue(chunk);
        },
      }),
    );

    return new Response(body, {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    });
  };

const sensitive = (target: McpTarget) =>
  [
    target.token,
    ...Object.entries(target.headers ?? {}).flatMap(([key, value]) =>
      value.length >= 8 || /key|secret|token|auth|pass/iu.test(key) ? [value] : [],
    ),
  ].flatMap((value) =>
    value ? [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)] : [],
  );

export const reflected = (target: McpTarget, text: string) =>
  sensitive(target).some((value) => text.includes(value));

export const withClient = async <T>(
  network: Fetch,
  target: McpTarget,
  interaction: Interaction | undefined,
  run: (client: Client) => Promise<T>,
  extensions: ConstructorParameters<typeof Client>[1] = {},
) => {
  const url = new URL(target.url);

  const send = guarded(
    network,
    target.local ? url.origin : undefined,
    interaction ? 110_000 : TIMEOUT_MS,
  );

  let status = 0;
  let challenge: Challenge | undefined;

  const fetcher = async (input: string | URL, init: RequestInit = {}) => {
    const dest = new URL(input);

    if (dest.origin !== url.origin) {
      throw new Error("MCP endpoint changed");
    }

    const headers = new Headers(init.headers);

    for (const [key, value] of Object.entries(target.headers ?? {})) {
      headers.set(key, value);
    }

    if (target.token) {
      headers.set("authorization", "Bearer " + target.token);
    }

    const response = await send(dest, { ...init, headers });

    if (!response.ok && (init.method === "POST" || target.sse)) {
      status = response.status;

      if (status === 401 || status === 403) {
        challenge = extractWWWAuthenticateParams(response);
      }
    }

    return response;
  };

  const transport = target.sse
    ? new SSEClientTransport(url, { fetch: fetcher })
    : new StreamableHTTPClientTransport(url, {
        fetch: fetcher,
        ...(target.session && {
          sessionId: target.session.id,
          protocolVersion: target.session.version,
        }),
        onInsufficientScope: "throw",
      });

  const client = new Client(
    { name: "raiden", version: "1" },
    {
      ...extensions,
      versionNegotiation: { mode: target.sse ? "legacy" : "auto" },
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      capabilities: interaction ? { elicitation: { form: {}, url: {} } } : {},
    },
  );

  if (interaction) {
    client.setRequestHandler("elicitation/create", async (request) =>
      reflected(target, JSON.stringify(request.params))
        ? { action: "decline" }
        : interaction.ask(request.params),
    );

    for (const name of [
      "notifications/tools/list_changed",
      "notifications/prompts/list_changed",
      "notifications/resources/list_changed",
    ] as const) {
      client.setNotificationHandler(name, interaction.changed);
    }
  }

  try {
    await client.connect(transport, { timeout: TIMEOUT_MS });
    status = 0;
    const version = client.getNegotiatedProtocolVersion() ?? target.session?.version;

    const session =
      "terminateSession" in transport && transport.sessionId && version
        ? { id: transport.sessionId, version }
        : undefined;

    interaction?.connected?.(session);
    const value = await run(client);

    if (!interaction && "terminateSession" in transport && session) {
      await transport.terminateSession().catch(() => undefined);
    }

    return { ok: true, value, session } as const;
  } catch {
    const reason = challenge
      ? "Sign in or check your credentials. Server response [redacted]."
      : status
        ? "MCP server returned HTTP " + status + "."
        : "MCP request failed. Check the endpoint, protocol and server availability.";

    return { ok: false, reason, status, challenge } as const;
  } finally {
    await client.close().catch(() => undefined);
  }
};

export const connect = async (network: Fetch, target: McpTarget) => {
  const answer = await withClient(network, target, undefined, catalog);

  if (answer.ok && reflected(target, JSON.stringify(answer.value))) {
    return { ok: false, reason: "Server returned credentials in its catalog." } as const;
  }

  return answer.ok ? ({ ok: true, tools: answer.value } as const) : answer;
};

export const callTool = async (
  network: Fetch,
  target: McpTarget,
  name: string,
  args: Schema.Json,
  tool: Pick<McpTool, "name" | "operation" | "remote"> = { name },
  interaction?: Interaction,
) => {
  const answer = await withClient(network, target, interaction, async (client) =>
    invoke(client, tool, args),
  );

  if (!answer.ok) {
    return answer;
  }

  let { text } = answer.value;

  for (const value of new Set(sensitive(target))) {
    text = text.replaceAll(value, "[redacted]");
  }

  if (new TextEncoder().encode(text).byteLength > MAX_BYTES) {
    return { ok: false, reason: "MCP result exceeds 1 MiB." } as const;
  }

  return { ok: true, text, isError: answer.value.isError, session: answer.session } as const;
};
