import { createInlineCodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
import type { CodemodeResult, CodemodeTool } from "@earendil-works/pi-codemode/cloudflare";
import { renderDeclarations } from "@earendil-works/pi-codemode/declarations";
import { Option, Schema } from "effect";
import { toolName } from "../protocol/mcp.ts";
import type { SessionTool } from "../protocol/mcp.ts";
import type { McpCall } from "./client.ts";

export const CODE_TIMEOUT_MS = 120_000;

const jsonOf = Schema.decodeUnknownOption(Schema.Json);

const codemodeTools = (tools: ReadonlyArray<SessionTool>, call: McpCall) =>
  tools.map((tool) => {
    const entry: CodemodeTool = {
      name: toolName(tool.server, tool.name),
      description: `[MCP ${tool.server}] ${tool.description}`,
      inputSchema: tool.inputSchema,
      execute: async (args) => {
        const called = await call(
          tool.server,
          tool.name,
          Option.getOrElse(jsonOf(args), () => ({})),
        );

        if (!called.ok) {
          throw new Error(called.reason);
        }

        if (called.isError) {
          throw new Error(called.text);
        }

        return called.text;
      },
    };

    return entry;
  });

const printed = (result: CodemodeResult) =>
  result.output.flatMap((item) => (item.type === "text" ? [item.text] : [`[${item.mimeType}]`]));

const run = async (code: string, tools: ReadonlyArray<CodemodeTool>, interruptBudget?: number) => {
  const options: NonNullable<Parameters<typeof createInlineCodemodeSandbox>[0]> = {
    tools: [...tools],
    timeoutMs: CODE_TIMEOUT_MS,
  };

  if (interruptBudget !== undefined) {
    options.interruptBudget = interruptBudget;
  }

  const sandbox = createInlineCodemodeSandbox(options);

  const result = await sandbox.execute(code);

  await sandbox.close();

  return result.ok
    ? { ok: true, text: JSON.stringify({ value: result.value ?? null, output: printed(result) }) }
    : {
        ok: false,
        text: JSON.stringify({
          error: `${result.error.kind}: ${result.error.message}`,
          output: printed(result),
        }),
      };
};

export const codemodeFor = (
  tools: ReadonlyArray<SessionTool>,
  call: McpCall,
  interruptBudget?: number,
) => {
  const entries = codemodeTools(tools, call);

  return {
    declarations: renderDeclarations({ tools: entries }),
    run: async (code: string) => run(code, entries, interruptBudget),
  };
};
