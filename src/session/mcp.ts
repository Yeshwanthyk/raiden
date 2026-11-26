import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import type { Failed, McpCall, McpCalled } from "../mcp/client.ts";
import { toolName } from "../protocol/mcp.ts";
import type { SessionTool } from "../protocol/mcp.ts";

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
      callers: ["tools"],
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

export const MCP_NAMESPACE = {
  name: "mcp",
  description:
    "Tools of the owner's MCP servers, named mcp__<server>__<tool>. Call them from a codemode script; each call reaches the remote server.",
};

export const createMcpExtension = (tools: ReadonlyArray<SessionTool>, call: McpCall) =>
  ({
    name: "mcp",
    namespace: MCP_NAMESPACE,
    tools: createMcpTools(tools, call),
  }) satisfies Extension;
