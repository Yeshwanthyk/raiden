import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import type { Failed } from "../mcp/client.ts";
import { toolName } from "../protocol/mcp.ts";
import type { SessionTool } from "../protocol/mcp.ts";

export type McpCalled =
  | { readonly ok: true; readonly text: string; readonly isError: boolean }
  | Failed;

export type McpCall = (server: string, tool: string, args: Schema.Json) => Promise<McpCalled>;

const jsonOf = Schema.decodeUnknownOption(Schema.Json);

const resultOf = (called: McpCalled) => ({
  output: [{ type: "text" as const, text: called.ok ? called.text : called.reason }],
  isError: !called.ok || called.isError,
});

export const createMcpTools = (tools: ReadonlyArray<SessionTool>, call: McpCall) =>
  tools.map((tool) => {
    const registration: ToolRegistration = {
      name: toolName(tool.server, tool.name),
      description: `[MCP ${tool.server}] ${tool.description}`,
      parameters: tool.inputSchema,
      replay: "unsafe",
      execute: async (args) =>
        resultOf(
          await call(
            tool.server,
            tool.name,
            Option.getOrElse(jsonOf(args), () => ({})),
          ).catch(
            () => ({ ok: false, reason: "raiden couldn't reach the MCP proxy." }) satisfies Failed,
          ),
        ),
    };

    return registration;
  });
