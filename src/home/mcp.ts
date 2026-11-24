import { Option, Schema } from "effect";
import { connect } from "../mcp/client.ts";
import { AddMcpServer, McpTool, serverUrl, TOOL_NAME, toolName } from "../protocol/mcp.ts";
import type { McpServers, SessionTool } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { openVault } from "./vault.ts";

export type McpVault = Pick<
  ReturnType<typeof openVault>,
  "mcpToken" | "putMcpToken" | "dropMcpToken"
>;

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    url: Schema.String,
    tools: Schema.fromJsonString(Schema.Array(McpTool)),
    error: Schema.NullOr(Schema.String),
    updated: Schema.Number,
  }),
);

const addOf = Schema.decodeUnknownOption(Schema.fromJsonString(AddMcpServer));

const refuse = (error: string, status: number) => Response.json({ error }, { status });

export const openMcp = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, tools TEXT NOT NULL, error TEXT, updated INTEGER NOT NULL)",
  );

  const select = (where: string, ...bindings: ReadonlyArray<string>) =>
    sql
      .exec(`SELECT name, url, tools, error, updated FROM mcp_servers ${where}`, ...bindings)
      .toArray()
      .flatMap((raw) => Option.toArray(rowOf(raw)));

  return {
    rows: () => select("ORDER BY name"),
    row: (name: string) => select("WHERE name = ?", name)[0],
    put: (name: string, url: string, tools: ReadonlyArray<McpTool>, at: number) => {
      sql.exec(
        "INSERT OR REPLACE INTO mcp_servers (name, url, tools, error, updated) VALUES (?, ?, ?, NULL, ?)",
        name,
        url,
        JSON.stringify(tools),
        at,
      );
    },
    fail: (name: string, error: string, at: number) => {
      sql.exec("UPDATE mcp_servers SET error = ?, updated = ? WHERE name = ?", error, at, name);
    },
    drop: (name: string) => {
      sql.exec("DELETE FROM mcp_servers WHERE name = ?", name);
    },
  };
};

export type McpStore = ReturnType<typeof openMcp>;

const usable = (server: string, tools: ReadonlyArray<McpTool>) =>
  tools.filter((tool) => TOOL_NAME.test(toolName(server, tool.name)));

export const listServers = (store: McpStore, vault: McpVault) =>
  ({
    servers: store.rows().map((row) => ({
      name: row.name,
      url: row.url,
      tools: row.tools.map((tool) => ({ name: tool.name, description: tool.description })),
      error: row.error,
      updated: row.updated,
      hasToken: vault.mcpToken(row.name) !== null,
    })),
  }) satisfies McpServers;

export const addServer = async (fetch: Fetch, store: McpStore, vault: McpVault, text: string) => {
  const body = addOf(text);

  if (Option.isNone(body)) {
    return refuse(
      'The body must be {"name": <a-z, 0-9, _ or -, at most 32>, "url": <string>, "token"?: <string>}.',
      400,
    );
  }

  const { name, token } = body.value;

  const url = serverUrl(body.value.url);

  if (Option.isNone(url)) {
    return refuse("The URL must be https, or http on localhost, with no user or password.", 400);
  }

  if (store.row(name) !== undefined) {
    return refuse(`An MCP server named ${name} already exists.`, 409);
  }

  const connected = await connect(fetch, { url: url.value, token: token ?? null });

  if (!connected.ok) {
    return refuse(connected.reason, 422);
  }

  if (store.row(name) !== undefined) {
    return refuse(`An MCP server named ${name} already exists.`, 409);
  }

  store.put(name, url.value, usable(name, connected.tools), Date.now());

  if (token === undefined) {
    vault.dropMcpToken(name);
  } else {
    vault.putMcpToken(name, token);
  }

  return Response.json(listServers(store, vault));
};

export const syncServer = async (fetch: Fetch, store: McpStore, vault: McpVault, name: string) => {
  const row = store.row(name);

  if (row === undefined) {
    return refuse(`No MCP server named ${name}.`, 404);
  }

  const connected = await connect(fetch, { url: row.url, token: vault.mcpToken(name) });

  const now = store.row(name);

  if (now === undefined || now.url !== row.url) {
    return refuse(`The MCP server ${name} changed during the refresh; refresh again.`, 409);
  }

  if (!connected.ok) {
    store.fail(name, connected.reason, Date.now());

    return refuse(connected.reason, 502);
  }

  store.put(name, row.url, usable(name, connected.tools), Date.now());

  return Response.json(listServers(store, vault));
};

export const removeServer = (store: McpStore, vault: McpVault, name: string) => {
  store.drop(name);
  vault.dropMcpToken(name);

  return Response.json(listServers(store, vault));
};

export const sessionTools = (store: McpStore) =>
  store.rows().flatMap((row) =>
    row.tools.map(
      (tool) =>
        ({
          server: row.name,
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }) satisfies SessionTool,
    ),
  );

export const targetFor = (store: McpStore, vault: McpVault, server: string, tool: string) => {
  const row = store.row(server);

  return row === undefined || !row.tools.some((known) => known.name === tool)
    ? null
    : { url: row.url, token: vault.mcpToken(server) };
};
