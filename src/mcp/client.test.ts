import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { addServer, openMcp, syncServer } from "../home/mcp.ts";
import { OWNER } from "../home/object.ts";
import { openVault } from "../home/vault.ts";
import { McpServers } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { callTool, eventData, replyFor } from "./client.ts";
import { proxyCall } from "./proxy.ts";

const ORIGIN = "https://raiden.test";

const SERVER_URL = `${ORIGIN}/mcp`;

const CANARY = "canary-mcp-token-only-the-proxy-sends";

const serversOf = Schema.decodeUnknownSync(Schema.fromJsonString(McpServers));

const Refusal = Schema.Struct({ error: Schema.String });

const refusalOf = Schema.decodeUnknownSync(Schema.fromJsonString(Refusal));

const home = () => env.Home.getByName(OWNER);

const raiden = (seen: Array<string>) => {
  const fetch: Fetch = async (input, init) => {
    seen.push(new Headers(init.headers).get("authorization") ?? "");

    return SELF.fetch(input, init);
  };

  return fetch;
};

const refusing = (status: number) => {
  const fetch: Fetch = async (_, init) =>
    new Response(`denied ${new Headers(init.headers).get("authorization") ?? "anonymous"}`, {
      status,
    });

  return fetch;
};

const inHome = async (run: (sql: SqlStorage) => Promise<Response>) =>
  runInDurableObject(home(), async (_, state) => {
    const response = await run(state.storage.sql);

    return { status: response.status, text: await response.text() };
  });

const add = async (fetch: Fetch, body: Schema.Json) =>
  inHome(async (sql) => addServer(fetch, openMcp(sql), openVault(sql), JSON.stringify(body)));

const sync = async (fetch: Fetch, name: string) =>
  inHome(async (sql) => syncServer(fetch, openMcp(sql), openVault(sql), name));

const listed = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/mcp/servers`);

  expect(response.status).toBe(200);

  const text = await response.text();

  expect(text).not.toContain(CANARY);

  return serversOf(text);
};

const api = async (method: string, path: string, body: Schema.Json | undefined) => {
  const response = await SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? null : JSON.stringify(body),
  });

  return { status: response.status, text: await response.text() };
};

const tables = async (session: string) =>
  runInDurableObject(env.Session.getByName(session), (_, state) =>
    state.storage.sql
      .exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'",
      )
      .toArray()
      .map((row) =>
        JSON.stringify(state.storage.sql.exec(`SELECT * FROM "${String(row.name)}"`).toArray()),
      )
      .join("\n"),
  );

describe("MCP client", () => {
  it("reads JSON-RPC replies from JSON and from SSE", () => {
    const reply = '{"jsonrpc":"2.0","id":3,"result":{"ok":true}}';

    expect(eventData(`event: message\ndata: ${reply}\n\ndata: \n\n`)).toStrictEqual([reply]);
    expect(
      replyFor(`id: 1\r\ndata: ${reply}\r\n\r\n`, "text/event-stream", 3)?.result,
    ).toStrictEqual({
      ok: true,
    });
    expect(replyFor(reply, "application/json", 3)?.result).toStrictEqual({ ok: true });
    expect(replyFor(reply, "application/json", 4)).toBeUndefined();
  });

  it("adds a server after listing its tools and sends its token on every request", async () => {
    const seen: Array<string> = [];

    const added = await add(raiden(seen), { name: "self", url: SERVER_URL, token: CANARY });

    expect(added.status).toBe(200);
    expect(added.text).not.toContain(CANARY);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen)).toStrictEqual(new Set([`Bearer ${CANARY}`]));

    const { servers } = await listed();

    const self = servers.find((server) => server.name === "self");

    expect(self).toMatchObject({ url: SERVER_URL, error: null, hasToken: true });
    expect(self?.tools.map((tool) => tool.name)).toContain("list_sessions");

    const tools = await home().mcpTools();

    expect(tools.find((tool) => tool.name === "read_session")).toMatchObject({
      server: "self",
      inputSchema: { type: "object" },
    });
  });

  it("refuses bad names, bad URLs and duplicates before reaching the server", async () => {
    await add(raiden([]), { name: "dupe", url: SERVER_URL });

    const tries = [
      [{ name: "Bad Name", url: SERVER_URL }, 400],
      [{ name: "plain", url: "http://example.com/mcp" }, 400],
      [{ name: "creds", url: "https://user:pass@example.com/mcp" }, 400],
      [{ name: "ftp", url: "ftp://example.com/mcp" }, 400],
      [{ name: "dupe", url: SERVER_URL }, 409],
    ] as const;

    for (const [body, status] of tries) {
      const answer = await api("POST", "/api/mcp/servers", body);

      expect(answer.status, JSON.stringify(body)).toBe(status);
    }
  });

  it("writes nothing when the server refuses the connection, and redacts the token", async () => {
    const answer = await add(refusing(401), { name: "denied", url: SERVER_URL, token: CANARY });

    expect(answer.status).toBe(422);
    expect(refusalOf(answer.text).error).toContain("[redacted]");
    expect(answer.text).not.toContain(CANARY);
    expect((await listed()).servers.map((server) => server.name)).not.toContain("denied");
    expect(await home().mcpForProxy("denied", "list_sessions")).toBeNull();
  });

  it("keeps the old tools and records the error when a refresh fails", async () => {
    await add(raiden([]), { name: "flaky", url: SERVER_URL });

    const failed = await sync(refusing(503), "flaky");

    expect(failed.status).toBe(502);

    const flaky = (await listed()).servers.find((server) => server.name === "flaky");

    expect(flaky?.error).toContain("503");
    expect(flaky?.tools.length).toBe(7);

    expect((await sync(raiden([]), "flaky")).status).toBe(200);
    expect((await listed()).servers.find((server) => server.name === "flaky")?.error).toBeNull();
    expect((await sync(raiden([]), "missing")).status).toBe(404);
  });

  it("removes a server and its token", async () => {
    await add(raiden([]), { name: "gone", url: SERVER_URL, token: CANARY });

    const removed = await api("DELETE", "/api/mcp/servers/gone", undefined);

    expect(removed.status).toBe(200);
    expect(serversOf(removed.text).servers.map((server) => server.name)).not.toContain("gone");
    expect(await home().mcpForProxy("gone", "list_sessions")).toBeNull();
  });

  it("calls a known tool through the proxy and refuses unknown ones", async () => {
    await add(raiden([]), { name: "calls", url: SERVER_URL, token: CANARY });

    const target = await home().mcpForProxy("calls", "list_sessions");

    expect(target).toStrictEqual({ url: SERVER_URL, token: CANARY });
    expect(await home().mcpForProxy("calls", "drop_tables")).toBeNull();

    const seen: Array<string> = [];

    const called = await proxyCall(raiden(seen), target, "list_sessions", {});

    expect(called).toMatchObject({ ok: true, isError: false });
    expect(seen.every((header) => header === `Bearer ${CANARY}`)).toBe(true);

    expect(await proxyCall(raiden([]), null, "drop_tables", {})).toStrictEqual({
      ok: false,
      reason: "raiden has no MCP tool named drop_tables.",
    });

    const failed = await callTool(raiden([]), { url: SERVER_URL, token: CANARY }, "read_session", {
      id: "a/b",
    });

    expect(failed).toMatchObject({ ok: true, isError: true });
  });

  it("refuses MCP proxy calls without a session and for unknown servers", async () => {
    const answers = await runInDurableObject(
      env.Session.getByName("mcp-proxy"),
      async (_, state) => [
        await state.exports.McpProxy({ props: {} }).call("calls", "list_sessions", {}),
        await state.exports
          .McpProxy({ props: { session: "mcp-proxy" } })
          .call("nobody", "list_sessions", {}),
      ],
    );

    expect(answers).toStrictEqual([
      { ok: false, reason: "Only a session calls MCP tools." },
      { ok: false, reason: "raiden has no MCP tool named list_sessions." },
    ]);
  });

  it("never stores an MCP token in a session", async () => {
    await add(raiden([]), { name: "canary", url: SERVER_URL, token: CANARY });

    const snapshot = await SELF.fetch(`${ORIGIN}/api/sessions/mcp-canary/snapshot`);

    expect(snapshot.status).toBe(200);
    expect(await tables("mcp-canary")).not.toContain(CANARY);
  });
});
