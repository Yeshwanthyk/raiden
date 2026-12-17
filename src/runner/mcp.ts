import { Schema } from "effect";
import { McpServerName, McpTool } from "../protocol/mcp.ts";

export const LocalMcp = Schema.Struct({
  mcp: Schema.Literal("request"),
  id: Schema.String,
  server: McpServerName,
  call: Schema.optionalKey(Schema.Struct({ tool: McpTool, args: Schema.Json })),
});

export type LocalMcp = typeof LocalMcp.Type;

export const LocalReply = Schema.Struct({
  mcp: Schema.Literal("result"),
  id: Schema.String,
  result: Schema.Union([
    Schema.Struct({ ok: Schema.Literal(false), reason: Schema.String }),
    Schema.Struct({ ok: Schema.Literal(true), tools: Schema.Array(McpTool) }),
    Schema.Struct({ ok: Schema.Literal(true), text: Schema.String, isError: Schema.Boolean }),
  ]),
});

export type LocalReply = typeof LocalReply.Type;

export const localRequest = Schema.decodeUnknownOption(Schema.fromJsonString(LocalMcp));
export const localReply = Schema.decodeUnknownOption(Schema.fromJsonString(LocalReply));

export type Bridge = (
  runner: string,
  server: string,
  call?: LocalMcp["call"],
) => Promise<LocalReply["result"]>;
