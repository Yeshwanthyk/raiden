import { Option, Schema } from "effect";

export const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export const MCP_VERSION = MCP_VERSIONS[0];

export const MCP_TOOL_PREFIX = "mcp__";

export const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/u;

export const McpServerName = Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,32}$/u));

export const JsonSchemaObject = Schema.Record(Schema.String, Schema.Json);

export type JsonSchemaObject = typeof JsonSchemaObject.Type;

export const McpTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: JsonSchemaObject,
});

export type McpTool = typeof McpTool.Type;

export const McpServer = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  error: Schema.NullOr(Schema.String),
  updated: Schema.Number,
  hasToken: Schema.Boolean,
});

export type McpServer = typeof McpServer.Type;

export const McpServers = Schema.Struct({ servers: Schema.Array(McpServer) });

export type McpServers = typeof McpServers.Type;

export const AddMcpServer = Schema.Struct({
  name: McpServerName,
  url: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(2048)),
  token: Schema.optional(
    Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(4096)),
  ),
});

export type AddMcpServer = typeof AddMcpServer.Type;

export const SessionTool = Schema.Struct({
  server: Schema.String,
  name: Schema.String,
  description: Schema.String,
  inputSchema: JsonSchemaObject,
});

export type SessionTool = typeof SessionTool.Type;

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const serverUrl = (text: string) =>
  Option.filter(
    Option.fromNullOr(URL.parse(text)),
    (url) =>
      url.username === "" &&
      url.password === "" &&
      (url.protocol === "https:" || (url.protocol === "http:" && LOCAL.has(url.hostname))),
  ).pipe(Option.map((url) => url.toString()));

export const toolName = (server: string, tool: string) => `${MCP_TOOL_PREFIX}${server}__${tool}`;

export const MCP_SERVERS_PATH = /^\/api\/mcp\/servers(?:\/([a-z0-9_-]{1,32})(\/sync)?)?$/u;
