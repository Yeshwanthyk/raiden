import type { Client } from "@modelcontextprotocol/client";
import { Schema } from "effect";
import { JsonSchemaObject, toolName, TOOL_NAME } from "../protocol/mcp.ts";
import type { McpTool } from "../protocol/mcp.ts";

export const MAX_BYTES = 1 << 20;
export const MAX_TOOLS = 128;
export const TIMEOUT_MS = 30_000;
const objectOf = Schema.decodeUnknownSync(JsonSchemaObject);
const argsOf = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.String));
const cursor = { cursor: { type: "string" } };

const extra = (
  operation: NonNullable<McpTool["operation"]>,
  description: string,
  properties: JsonSchemaObject,
  required: Array<string> = [],
) =>
  ({
    name: "raiden_" + operation,
    description,
    inputSchema: { type: "object", properties, required },
    operation,
  }) satisfies McpTool;

export const catalog = async (client: Client) => {
  const caps = client.getServerCapabilities();
  const tools: Array<McpTool> = [];

  if (caps?.tools) {
    let next: string | undefined;

    for (let page = 0; page < 10; page += 1) {
      const listed = await client.listTools(next ? { cursor: next } : {}, { timeout: TIMEOUT_MS });

      for (const item of listed.tools) {
        const tool: McpTool = {
          name: item.name,
          description: item.description ?? item.name,
          inputSchema: objectOf(item.inputSchema),
        };

        tools.push(item.annotations?.readOnlyHint === true ? { ...tool, readOnly: true } : tool);

        if (tools.length > MAX_TOOLS) {
          throw new Error("Too many MCP tools");
        }
      }

      next = listed.nextCursor;

      if (!next) {
        break;
      }
    }

    if (next) {
      throw new Error("Too many MCP pages");
    }
  }

  if (caps?.resources) {
    tools.push(
      extra("resources", "List available resources", cursor),
      extra("templates", "List resource templates", cursor),
      extra("resource", "Read a resource by URI", { uri: { type: "string" } }, ["uri"]),
    );
  }

  if (caps?.prompts) {
    tools.push(
      extra("prompts", "List available prompts", cursor),
      extra(
        "prompt",
        "Get a prompt by name",
        {
          name: { type: "string" },
          arguments: { type: "object", additionalProperties: { type: "string" } },
        },
        ["name"],
      ),
    );
  }

  if (JSON.stringify(tools).length > MAX_BYTES) {
    throw new Error("MCP catalog too large");
  }

  return tools;
};

export const aliases = async (server: string, tools: ReadonlyArray<McpTool>) => {
  const used = new Set<string>();

  return Promise.all(
    tools.map(async (tool) => {
      let name = tool.name;

      if (
        !name ||
        name.includes("__") ||
        name.startsWith("_") ||
        (!tool.operation && name.startsWith("raiden_")) ||
        !TOOL_NAME.test(toolName(server, name))
      ) {
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name));

        const suffix = Array.from(new Uint8Array(hash).slice(0, 6), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");

        name =
          "t_" +
          name.replaceAll(/[^a-z0-9]+/giu, "_").slice(0, 64 - toolName(server, "").length - 15) +
          "_" +
          suffix;
      }

      if (used.has(name)) {
        throw new Error("Duplicate MCP tool");
      }

      used.add(name);

      return name === tool.name ? tool : { ...tool, name, remote: tool.name };
    }),
  );
};

export const invoke = async (
  client: Client,
  tool: Pick<McpTool, "name" | "remote" | "operation">,
  args: Schema.Json,
) => {
  const params = objectOf(args);
  const page = Schema.is(Schema.String)(params.cursor) ? { cursor: params.cursor } : {};
  const options = { timeout: 110_000 };

  const run = async () => {
    switch (tool.operation) {
      case "resources":
        return client.listResources(page, options);
      case "templates":
        return client.listResourceTemplates(page, options);
      case "resource":
        return client.readResource(
          { uri: Schema.decodeUnknownSync(Schema.String)(params.uri) },
          options,
        );
      case "prompts":
        return client.listPrompts(page, options);
      case "prompt":
        return client.getPrompt(
          {
            name: Schema.decodeUnknownSync(Schema.String)(params.name),
            arguments: argsOf(params.arguments ?? {}),
          },
          options,
        );
      default:
        return undefined;
    }
  };

  const other = await run();

  if (other !== undefined) {
    return { text: JSON.stringify(other), isError: false };
  }

  const reply = await client.callTool(
    { name: tool.remote ?? tool.name, arguments: params },
    options,
  );

  const parts = reply.content.map((part) =>
    part.type === "text" ? part.text : JSON.stringify(part),
  );

  if (reply.structuredContent !== undefined) {
    parts.push(JSON.stringify(reply.structuredContent));
  }

  return { text: parts.join("\n"), isError: reply.isError === true };
};
