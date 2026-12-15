import { createInlineCodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
import type { CodemodeResult, CodemodeTool } from "@earendil-works/pi-codemode/cloudflare";
import { renderDeclarations } from "@earendil-works/pi-codemode/declarations";
import { Option, Schema } from "effect";
import { toolName } from "../protocol/mcp.ts";
import type { SessionTool } from "../protocol/mcp.ts";
import { MAX_BYTES } from "./client.ts";
import type { McpCall } from "./client.ts";

const CODE_TIMEOUT_MS = 120_000;

const CALL_LIMIT = 32;

export const codeLimits = `${CALL_LIMIT} tool calls, ${MAX_BYTES} UTF-8 bytes of serialized output, and ${CODE_TIMEOUT_MS / 1000} seconds`;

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
  let remaining = CALL_LIMIT;

  const options: NonNullable<Parameters<typeof createInlineCodemodeSandbox>[0]> = {
    tools: tools.map((tool) => ({
      ...tool,
      execute: (args, context) => {
        if (remaining === 0) {
          throw new Error(`Exceeded the ${CALL_LIMIT} tool call limit`);
        }

        remaining -= 1;

        return tool.execute(args, context);
      },
    })),
    timeoutMs: CODE_TIMEOUT_MS,
  };

  if (interruptBudget !== undefined) {
    options.interruptBudget = interruptBudget;
  }

  const sandbox = createInlineCodemodeSandbox(options);

  try {
    const result = await sandbox.execute(code);
    const output = printed(result);

    const text = JSON.stringify(
      result.ok
        ? { value: result.value ?? null, output }
        : { error: `${result.error.kind}: ${result.error.message}`, output },
    );

    return new TextEncoder().encode(text).byteLength <= MAX_BYTES
      ? { ok: result.ok, text }
      : {
          ok: false,
          text: JSON.stringify({
            error: `Exceeded the ${MAX_BYTES} byte output limit`,
            output: [],
          }),
        };
  } finally {
    await sandbox.close();
  }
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
