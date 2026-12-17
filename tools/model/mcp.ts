import { Option, Schema } from "effect";

export const MCP_HOST = "mcp.raiden.test";

const Rpc = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      arguments: Schema.optionalKey(Schema.Struct({ a: Schema.Number, b: Schema.Number })),
    }),
  ),
});

const rpcOf = Schema.decodeUnknownOption(Schema.fromJsonString(Rpc));

const ADD = {
  name: "add",
  description: "Add two numbers.",
  inputSchema: {
    type: "object",
    properties: { a: { type: "number" }, b: { type: "number" } },
    required: ["a", "b"],
  },
};

type Call = { readonly a: number; readonly b: number };

const callsBySuite = new Map<string, Array<Call>>();

const reply = (id: string | number, result: Schema.Json) =>
  Response.json({ jsonrpc: "2.0", id, result });

const answer = (rpc: typeof Rpc.Type, calls: Array<Call>, suite: string) => {
  if (rpc.id === undefined) {
    return new Response(null, { status: 202 });
  }

  if (rpc.method === "initialize") {
    return reply(rpc.id, {
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    });
  }

  if (rpc.method === "tools/list") {
    if (suite.startsWith("feed-")) {
      return reply(rpc.id, {
        tools: [{ ...ADD, name: "read", annotations: { readOnlyHint: true } }, ADD],
      });
    }

    return reply(rpc.id, { tools: [ADD] });
  }

  if (rpc.method === "tools/call" && rpc.params?.name === "read" && suite.startsWith("feed-")) {
    return reply(rpc.id, {
      content: [{ type: "text", text: JSON.stringify({ id: 42, revision: calls.length }) }],
    });
  }

  const args = rpc.params?.arguments;

  if (rpc.method !== "tools/call" || rpc.params?.name !== "add" || args === undefined) {
    return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32_601, message: "No" } });
  }

  calls.push(args);

  return reply(rpc.id, {
    content: [{ type: "text", text: JSON.stringify({ sum: args.a + args.b }) }],
  });
};

export const mcpServer = (url: URL, method: string, body: ArrayBuffer) => {
  if (url.host !== MCP_HOST) {
    return undefined;
  }

  const suite = url.searchParams.get("suite") ?? "";

  const calls = callsBySuite.get(suite) ?? [];

  callsBySuite.set(suite, calls);

  if (method === "GET" && url.pathname === "/calls") {
    return Response.json(calls);
  }

  return Option.match(rpcOf(new TextDecoder().decode(body)), {
    onNone: () => new Response("Bad request", { status: 400 }),
    onSome: (rpc) => answer(rpc, calls, suite),
  });
};
