import { Option, Schema } from "effect";

export const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_VERSION = MCP_VERSIONS[0];
export const MCP_TOOL_PREFIX = "mcp__";
export const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
export const McpServerName = Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,32}$/u));
export const JsonSchemaObject = Schema.Record(Schema.String, Schema.Json);

export type JsonSchemaObject = typeof JsonSchemaObject.Type;

export const McpOperation = Schema.Literals([
  "tool",
  "resources",
  "resource",
  "templates",
  "prompts",
  "prompt",
]);

export const McpTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: JsonSchemaObject,
  readOnly: Schema.optionalKey(Schema.Boolean),
  remote: Schema.optionalKey(Schema.String),
  operation: Schema.optionalKey(McpOperation),
});

export type McpTool = typeof McpTool.Type;

export const McpAccess = Schema.Struct({
  agents: Schema.Literals(["all", "main", "none"]),
  external: Schema.Boolean,
  tools: Schema.NullOr(Schema.Array(Schema.String.check(Schema.isPattern(TOOL_NAME)))),
});

export type McpAccess = typeof McpAccess.Type;

export const McpRequest = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  tool: Schema.String,
  message: Schema.String,
  expires: Schema.Number,
  url: Schema.optionalKey(Schema.String),
  fields: Schema.optionalKey(JsonSchemaObject),
});

export type McpRequest = typeof McpRequest.Type;

export const McpAnswer = Schema.Struct({
  id: Schema.String,
  action: Schema.Literals(["accept", "decline", "cancel"]),
  content: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Boolean, Schema.Number, Schema.Array(Schema.String)]),
    ),
  ),
});

export type McpAnswer = typeof McpAnswer.Type;

export const McpServer = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  error: Schema.NullOr(Schema.String),
  updated: Schema.Number,
  hasToken: Schema.Boolean,
  access: Schema.optionalKey(McpAccess),
  oauth: Schema.optionalKey(Schema.Boolean),
  needsAuth: Schema.optionalKey(Schema.Boolean),
});

export type McpServer = typeof McpServer.Type;

export const McpServers = Schema.Struct({
  servers: Schema.Array(McpServer),
  authorizationUrl: Schema.optionalKey(Schema.String),
  requests: Schema.optionalKey(Schema.Array(McpRequest)),
});

export type McpServers = typeof McpServers.Type;

const secret = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(4096),
  Schema.isPattern(/^[^\r\n]+$/u),
);

export const McpHeaders = Schema.Record(Schema.String, secret);

export const McpClient = Schema.Struct({
  id: secret,
  secret: Schema.optional(secret),
  issuer: secret,
});

export const AddMcpServer = Schema.Struct({
  name: McpServerName,
  url: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(2048)),
  token: Schema.optional(secret),
  headers: Schema.optional(McpHeaders),
  client: Schema.optional(McpClient),
  sse: Schema.optional(Schema.Boolean),
  access: Schema.optional(McpAccess),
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
export const runnerUrl = /^runner:\/\/([a-z0-9][a-z0-9-]{0,31})\/([a-z0-9_-]{1,32})$/u;

export const serverUrl = (text: string) =>
  runnerUrl.test(text)
    ? Option.some(text)
    : Option.filter(
        Option.fromNullOr(URL.parse(text)),
        (url) =>
          url.username === "" &&
          url.password === "" &&
          url.hash === "" &&
          (url.protocol === "https:" || (url.protocol === "http:" && LOCAL.has(url.hostname))),
      ).pipe(Option.map((url) => url.toString()));

export const toolName = (server: string, tool: string) => `${MCP_TOOL_PREFIX}${server}__${tool}`;

export const MCP_SERVERS_PATH =
  /^\/api\/mcp\/servers(?:\/([a-z0-9_-]{1,32})(\/(?:sync|access|authorize))?)?$/u;

export const MCP_CALLBACK = "/oauth/mcp/callback";
export const MCP_ANSWER = "/api/mcp/answer";
export const MCP_METADATA = "/oauth/mcp/client.json";
