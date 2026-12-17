import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Option, Schema } from "effect";
import { catalog, invoke, MAX_BYTES, TIMEOUT_MS } from "../src/mcp/operations.ts";
import { localRequest } from "../src/runner/mcp.ts";
import type { LocalMcp, LocalReply } from "../src/runner/mcp.ts";

const configOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.Record(
        Schema.String,
        Schema.Struct({
          command: Schema.NonEmptyString,
          args: Schema.optional(Schema.Array(Schema.String)),
          env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
          cwd: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
);

const failed = (reason: string) => ({ ok: false, reason }) as const;

export const localServers = (path: string | undefined, send: (text: string) => void) => {
  const running = new Set<Client>();
  let closed = false;

  const run = async (request: LocalMcp) => {
    if (!path || closed) {
      return failed("Enable RAIDEN_RUNNER_MCP on the paired runner.");
    }

    const { mcpServers } = configOf(await readFile(path, "utf8"));

    const entry = Object.hasOwn(mcpServers, request.server)
      ? mcpServers[request.server]
      : undefined;

    if (!entry || closed) {
      return failed("Server is not configured on this runner.");
    }

    if (running.size >= 16) {
      return failed("Runner MCP capacity reached.");
    }

    const client = new Client(
      { name: "raiden-runner", version: "1" },
      { versionNegotiation: { mode: "auto" } },
    );

    running.add(client);

    try {
      const transport = new StdioClientTransport({
        command: entry.command,
        args: [...(entry.args ?? [])],
        env: { ...entry.env },
        stderr: "ignore",
        ...(entry.cwd && { cwd: entry.cwd }),
      });

      await client.connect(transport, { timeout: TIMEOUT_MS });

      const result = request.call
        ? await invoke(client, request.call.tool, request.call.args)
        : { tools: await catalog(client) };

      const encoded = JSON.stringify(result);

      if (
        Object.values(entry.env ?? {}).some(
          (value) => value.length >= 8 && encoded.includes(JSON.stringify(value).slice(1, -1)),
        )
      ) {
        return failed("The MCP server returned a configured environment value.");
      }

      return { ok: true, ...result } as const;
    } finally {
      running.delete(client);
      await client.close();
    }
  };

  return {
    receive: (text: string) => {
      if (!text.includes('"mcp":"request"')) {
        return false;
      }

      const frame = localRequest(text);

      if (Option.isNone(frame)) {
        return false;
      }

      const respond = (result: LocalReply["result"]) => {
        if (closed) {
          return;
        }

        const reply = { mcp: "result", id: frame.value.id, result } satisfies LocalReply;
        const encoded = JSON.stringify(reply);
        send(
          Buffer.byteLength(encoded) > MAX_BYTES
            ? JSON.stringify({ ...reply, result: failed("Runner result exceeds 1 MiB.") })
            : encoded,
        );
      };

      void run(frame.value).then(respond, () =>
        respond(failed("Local MCP request failed. Check the configuration on the runner.")),
      );

      return true;
    },
    close: () => {
      closed = true;

      for (const client of running) {
        void client.close().catch(() => undefined);
      }
    },
  };
};
