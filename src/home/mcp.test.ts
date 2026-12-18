import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { describe, it, expect } from "vitest";
import type { Fetch } from "../providers/chatgpt.ts";
import { McpServers } from "../protocol/mcp.ts";
import { requests } from "./mcp-requests.ts";
import { aliases } from "../mcp/operations.ts";
import { safeUrl } from "../mcp/client.ts";
import {
  executeMcp,
  mcpRoute,
  openMcp,
  listServers,
  sessionTools,
  removeServer,
  syncServer,
} from "./mcp.ts";
import { openVault } from "./vault.ts";

const origin = "https://raiden.test";
const server = "https://provider.test/mcp?connection=limited";
const issuer = "https://identity.test";

const metadata =
  "https://provider.test/.well-known/oauth-protected-resource/mcp?connection=limited";

const callback = origin + "/oauth/mcp/callback";
const servers = origin + "/api/mcp/servers";

const messageOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.String,
      params: Schema.optional(Schema.Struct({ cursor: Schema.optional(Schema.String) })),
      id: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
    }),
  ),
);

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(McpServers));

const add = () =>
  new Request(servers, { method: "POST", body: JSON.stringify({ name: "test", url: server }) });

const toolsOf = (names: Array<string>) =>
  names.map((name) => ({ name, inputSchema: { type: "object" } }));

const service = (
  list: (cursor?: string) => Schema.Json = () => ({ tools: toolsOf(["read", "write"]) }),
) => {
  const sent: Array<string> = [];
  const tokenRequests: Array<URLSearchParams> = [];
  const calls: Array<string | null> = [];
  let lost = false;
  let sessions = 0;

  const network: Fetch = async (url, init) => {
    sent.push(url);
    const headers = new Headers(init.headers);

    if (url === metadata) {
      return Response.json({
        resource: server,
        authorization_servers: [issuer],
        scopes_supported: ["read"],
      });
    }

    if (url === issuer + "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/auth",
        token_endpoint: issuer + "/token",
        registration_endpoint: issuer + "/register",
        code_challenge_methods_supported: ["S256"],
        response_types_supported: ["code"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      });
    }

    if (url === issuer + "/register") {
      return Response.json(
        { client_id: "raiden-test", redirect_uris: [callback], token_endpoint_auth_method: "none" },
        { status: 201 },
      );
    }

    if (url === issuer + "/token") {
      const params = new URLSearchParams(String(init.body));
      tokenRequests.push(params);

      return Response.json({
        access_token: "private-access-" + tokenRequests.length,
        refresh_token: "private-refresh-" + tokenRequests.length,
        expires_in: tokenRequests.length === 1 ? 10 : 3600,
        token_type: "Bearer",
      });
    }

    if (url !== server) {
      return new Response(null, { status: 404 });
    }

    if (!headers.has("authorization")) {
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Bearer resource_metadata="' + metadata + '", scope="read write"',
        },
      });
    }

    if (init.method !== "POST") {
      return new Response(null, { status: 405 });
    }

    const message = messageOf(init.body);

    if (message.method === "initialize") {
      sessions++;
    }

    const reply = (result: Schema.Json) =>
      Response.json(
        { jsonrpc: "2.0", id: message.id, result },
        { headers: { "mcp-session-id": headers.get("mcp-session-id") ?? "session-" + sessions } },
      );

    switch (message.method) {
      case "initialize":
        return reply({
          protocolVersion: "2025-11-25",
          serverInfo: { name: "test", version: "1" },
          capabilities: { tools: {}, prompts: {}, resources: {} },
        });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return reply(list(message.params?.cursor));
      case "resources/read":
        return reply({ contents: [{ uri: "test://a", text: "resource contents" }] });
      case "prompts/get":
        return reply({
          messages: [{ role: "user", content: { type: "text", text: "prompt body" } }],
        });
      case "tools/call": {
        calls.push(headers.get("mcp-session-id"));

        if (lost) {
          throw new Error("outcome unknown");
        }

        return reply({
          content: [{ type: "text", text: "private-access-2" }],
          structuredContent: { count: 1 },
        });
      }

      default:
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32_601, message: "Unsupported" },
        });
    }
  };

  return {
    network,
    sent,
    calls,
    tokenRequests,
    lose: () => {
      lost = true;
    },
  };
};

const fixture = (sql: SqlStorage, provider = service()) => {
  const store = openMcp(sql);
  const vault = openVault(sql);
  const handle = async (request: Request) => mcpRoute(provider.network, store, vault, request);

  const signIn = async () => {
    const start = await handle(add());
    const text = await start.text();
    expect(start.status, text + provider.sent.join(",")).toBe(202);
    const authorization = new URL(decode(text).authorizationUrl ?? "");
    const state = authorization.searchParams.get("state");
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("resource")).toBe(server);
    expect(authorization.searchParams.get("scope")).toBe("read");
    expect(authorization.searchParams.get("redirect_uri")).toBe(callback);
    const cookie = start.headers.get("set-cookie")?.split(";")[0] ?? "";
    const url = callback + "?code=one&state=" + state;

    return { cookie, url };
  };

  return { provider, store, vault, handle, signIn };
};

const testHome = (id: string) => env.Home.getByName("mcp-" + id);

describe("MCP grants", () => {
  it.each([129, 256])("exposes all %i OAuth tools to sessions", async (count) => {
    await runInDurableObject(testHome("large-catalog-" + count), async (_, ctx) => {
      const names = Array.from({ length: count }, (_, i) => "tool_" + i);

      const provider = service((cursor) => {
        if (count === 129) {
          return { tools: toolsOf(names) };
        }

        return cursor === undefined
          ? { tools: toolsOf(names.slice(0, 128)), nextCursor: "" }
          : { tools: toolsOf(names.slice(128)) };
      });

      const { signIn, handle, vault } = fixture(ctx.storage.sql, provider);
      const { cookie, url } = await signIn();
      const done = await handle(new Request(url, { headers: { cookie } }));
      expect(done.headers.get("location")).toContain("connected");
      const tools = sessionTools(openMcp(ctx.storage.sql), "main", vault);
      expect(tools.map((tool) => tool.name)).toEqual([
        ...names,
        "raiden_resources",
        "raiden_templates",
        "raiden_resource",
        "raiden_prompts",
        "raiden_prompt",
      ]);
    });
  });

  it("keeps the previous catalog if pages together exceed the UTF-8 byte budget", async () => {
    await runInDurableObject(testHome("catalog-bytes"), async (_, ctx) => {
      const { store, vault, handle, signIn } = fixture(ctx.storage.sql);
      const { cookie, url } = await signIn();
      await handle(new Request(url, { headers: { cookie } }));
      const previous = store.row("test")?.tools;
      expect(previous).toBeDefined();
      const description = "字".repeat(180_000);

      const provider = service((cursor) => ({
        tools: [{ name: cursor ?? "first", description, inputSchema: { type: "object" } }],
        ...(cursor === undefined && { nextCursor: "second" }),
      }));

      const response = await syncServer(provider.network, store, vault, "test");
      expect(response.status).toBe(502);
      expect(store.row("test")?.tools).toEqual(previous);
    });
  });

  it("protects scoped consent and consumes the browser-bound callback once across a reload", async () => {
    await runInDurableObject(testHome("auth"), async (_, ctx) => {
      const { provider, signIn, handle } = fixture(ctx.storage.sql);
      const { cookie, url } = await signIn();
      expect((await handle(new Request(url))).headers.get("location")).toContain("expired");
      const vault = openVault(ctx.storage.sql);
      const store = openMcp(ctx.storage.sql);

      const ok = await mcpRoute(
        provider.network,
        store,
        vault,
        new Request(url, { headers: { cookie } }),
      );

      expect(ok.headers.get("location"), provider.sent.join(" ")).toContain("connected");
      expect(
        (await handle(new Request(url, { headers: { cookie } }))).headers.get("location"),
      ).toContain("expired");
      expect(provider.tokenRequests[0]?.get("resource")).toBe(server);
      expect(provider.tokenRequests[0]?.get("code_verifier")).toBeTruthy();
      expect(JSON.stringify(listServers(store, vault))).not.toContain("private-");

      const call = async (name: string, args: Schema.Json = {}) =>
        executeMcp(provider.network, store, vault, "session:a", "main", "test", name, args);

      const pair = await Promise.all([call("read"), call("read")]);
      expect(provider.tokenRequests).toHaveLength(2);
      expect(provider.tokenRequests[1]?.get("refresh_token")).toBe("private-refresh-1");
      expect(pair).toMatchObject([{ ok: true }, { ok: true }]);
      expect(JSON.stringify(pair)).not.toContain("private-");
      expect(provider.calls).toEqual(["session-2", "session-2"]);
      expect(vault.secrets()).toContain("private-refresh-2");
      expect(await call("raiden_resource", { uri: "test://a" })).toMatchObject({
        text: expect.stringContaining("resource contents"),
      });
      expect(await call("raiden_prompt", { name: "ask" })).toMatchObject({
        text: expect.stringContaining("prompt body"),
      });
      provider.lose();
      expect(await call("write")).toMatchObject({ ok: false });
      expect(provider.calls).toHaveLength(3);
    });
  });
  it("uses an issuer-bound registered client and keeps its secret out of redirects and listings", async () => {
    await runInDurableObject(testHome("registered"), async (_, ctx) => {
      const { provider, store, vault, handle } = fixture(ctx.storage.sql);
      const client = { issuer, id: "configured", secret: "client-key-private" };

      const start = await handle(
        new Request(servers, {
          method: "POST",
          body: JSON.stringify({ name: "test", url: server, client }),
        }),
      );

      const text = await start.text();
      expect(start.status).toBe(202);
      expect(text).not.toContain(client.secret);
      const authorization = new URL(decode(text).authorizationUrl ?? "");
      expect(authorization.searchParams.get("client_id")).toBe(client.id);
      expect(provider.sent).not.toContain(issuer + "/register");
      const cookie = start.headers.get("set-cookie")?.split(";")[0] ?? "";
      const url = callback + "?code=one&state=" + authorization.searchParams.get("state");
      const done = await handle(new Request(url, { headers: { cookie } }));
      expect(done.headers.get("location")).toContain("connected");
      expect(provider.tokenRequests[0]?.get("client_secret")).toBe(client.secret);
      expect(vault.secrets()).toContain(client.secret);
      expect(JSON.stringify(listServers(store, vault))).not.toContain(client.secret);
    });
  });

  it("negotiates a modern-only server with custom headers and redacts reflected credentials", async () => {
    await runInDurableObject(testHome("modern"), async (_, ctx) => {
      const store = openMcp(ctx.storage.sql);
      const vault = openVault(ctx.storage.sql);
      const key = "x-private-canary";
      const seen: Array<string> = [];
      const sent: Array<string | null> = [];

      const network: Fetch = async (_, init) => {
        const message = messageOf(init.body);
        seen.push(message.method);
        sent.push(new Headers(init.headers).get("x-key"));

        const respond = (data: Record<string, Schema.Json>) =>
          Response.json({
            jsonrpc: "2.0",
            id: message.id,
            result: { resultType: "complete", ...data },
          });

        const cache = { ttlMs: 0, cacheScope: "private" };

        switch (message.method) {
          case "server/discover":
            return respond({
              ...cache,
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {} },
            });
          case "tools/list":
            return respond({
              ...cache,
              tools: [{ name: "read", inputSchema: { type: "object" } }],
            });
          case "tools/call":
            return respond({ content: [{ type: "text", text: "result " + key }] });
          default:
            return new Response(null, { status: 400 });
        }
      };

      const add = await mcpRoute(
        network,
        store,
        vault,
        new Request(servers, {
          method: "POST",
          body: JSON.stringify({
            name: "modern",
            url: server,
            headers: { "x-key": key },
          }),
        }),
      );

      const body = await add.text();
      expect(add.ok, body + " " + seen.join(",")).toBe(true);
      expect(body).not.toContain(key);

      const result = await executeMcp(
        network,
        store,
        vault,
        "session",
        "main",
        "modern",
        "read",
        {},
      );

      expect(result).toMatchObject({ ok: true, text: "result [redacted]" });
      expect(seen).toEqual(["server/discover", "tools/list", "server/discover", "tools/call"]);
      expect(new Set(sent)).toEqual(new Set([key]));
    });
  });

  it("rejects an issuer mismatch before sending a code", async () => {
    await runInDurableObject(testHome("issuer"), async (_, ctx) => {
      const { provider, signIn, handle, store } = fixture(ctx.storage.sql);
      const { cookie, url } = await signIn();

      const response = await handle(
        new Request(url + "&iss=https://wrong.test", { headers: { cookie } }),
      );

      expect(response.headers.get("location")).toContain("failed");
      expect(provider.tokenRequests).toHaveLength(0);
      expect(store.rows()).toHaveLength(0);
    });
  });
  it("does not restore credentials when removal races a refresh", async () => {
    await runInDurableObject(testHome("rotate"), async (_, ctx) => {
      const { store, vault, provider, handle, signIn } = fixture(ctx.storage.sql);
      const { cookie, url } = await signIn();
      await handle(new Request(url, { headers: { cookie } }));
      const pending = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();

      const sync = syncServer(
        async (input, init) => {
          if (input === issuer + "/token") {
            started.resolve();

            return pending.promise;
          }

          return provider.network(input, init);
        },
        store,
        vault,
        "test",
      );

      await started.promise;
      removeServer(store, vault, "test");
      pending.resolve(Response.json({ access_token: "late", token_type: "Bearer" }));
      expect((await sync).ok).toBe(false);
      expect(vault.mcpToken("test")).toBeNull();
      expect(store.rows()).toHaveLength(0);
    });
  });
  it("filters the catalog and enforces permissions at call time, including paired runners", async () => {
    await runInDurableObject(testHome("access"), async (_, ctx) => {
      let count = 0;

      const store = openMcp(ctx.storage.sql, {
        bridge: async (runner, name, call) => {
          count++;
          expect([runner, name]).toEqual(["mac", "local"]);

          if (call) {
            return { ok: true, text: "hello", isError: false };
          }

          return {
            ok: true,
            tools: ["read", "write"].map((tool) => ({
              name: tool,
              description: tool,
              inputSchema: { type: "object" },
            })),
          };
        },
      });

      const vault = openVault(ctx.storage.sql);
      const { network } = service();

      const response = await mcpRoute(
        network,
        store,
        vault,
        new Request(servers, {
          method: "POST",
          body: JSON.stringify({ name: "code", url: "runner://mac/local" }),
        }),
      );

      expect(response.ok).toBe(true);
      await mcpRoute(
        network,
        store,
        vault,
        new Request(servers + "/code/access", {
          method: "PUT",
          body: JSON.stringify({ agents: "main", external: false, tools: ["read"] }),
        }),
      );
      expect(sessionTools(store, "subagent")).toHaveLength(0);
      expect(sessionTools(store, "main").map((tool) => tool.name)).toEqual(["read"]);
      expect(
        await executeMcp(network, store, vault, "external", "external", "code", "read", {}),
      ).toMatchObject({ ok: false });
      expect(
        await executeMcp(network, store, vault, "s", "main", "code", "write", {}),
      ).toMatchObject({ ok: false });
      expect(
        await executeMcp(network, store, vault, "s", "main", "code", "read", {}),
      ).toMatchObject({ ok: true, text: "hello" });
      expect(count).toBe(2);
    });
  });
  it("binds approvals to a single pending request and cancels on removal", async () => {
    const queue = requests(() => undefined);
    const ask = queue.prompt("demo", "send");

    const params = {
      message: "Send this message?",
      requestedSchema: { type: "object", properties: { agreed: { type: "boolean" } } },
    } as const;

    const first = ask(params);

    const answer = JSON.stringify({
      id: queue.list()[0]?.id,
      action: "accept",
      content: { agreed: true },
    });

    expect(queue.answer(answer)).toBe(true);
    expect(queue.answer(answer)).toBe(false);
    expect(await first).toEqual({ action: "accept", content: { agreed: true } });
    const second = ask(params);
    queue.cancel("demo");
    expect(await second).toEqual({ action: "cancel" });
    expect(queue.list()).toHaveLength(0);
  });

  it("keeps long names callable and separates built-ins from remote names", async () => {
    const name = "x".repeat(32);

    const tools = ["raiden_prompts", "path.read", "t".repeat(120)].map((tool) => ({
      name: tool,
      description: tool,
      inputSchema: { type: "object" },
    }));

    const result = await aliases(name, tools);
    expect(result.map((tool) => tool.remote)).toEqual(tools.map((tool) => tool.name));

    for (const tool of result) {
      expect(("mcp__" + name + "__" + tool.name).length).toBeLessThanOrEqual(64);
    }

    await expect(aliases(name, [...tools, ...tools])).rejects.toThrow("Duplicate");
  });

  it("refuses static credentials for a scoped Executor URL before connecting", async () => {
    await runInDurableObject(testHome("scoped"), async (_, ctx) => {
      const { handle, provider } = fixture(ctx.storage.sql);

      const response = await handle(
        new Request(servers, {
          method: "POST",
          body: JSON.stringify({
            name: "test",
            url: "https://mcp.executor.sh/mcp?connection=scoped",
            token: "never-send",
          }),
        }),
      );

      expect(response.status).toBe(400);
      expect(provider.sent).toHaveLength(0);
      expect(await response.text()).not.toContain("never-send");
    });
  });

  it("rejects private, loopback and non-HTTPS discovery destinations", () => {
    for (const host of [
      "https://127.1",
      "https://[::ffff:7f00:1]",
      "https://internal.local",
      "https://192.168.2.9",
      "http://remote.example",
      "https://169.254.169.254",
    ]) {
      expect(safeUrl(new URL(host))).toBe(false);
    }
  });
});
