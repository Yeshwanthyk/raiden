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

const EventRpc = Schema.Struct({
  id: Rpc.fields.id,
  method: Rpc.fields.method,
  params: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
      arguments: Schema.optionalKey(
        Schema.Struct({ project: Schema.String, cursor: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
});

const eventRpcOf = Schema.decodeUnknownOption(Schema.fromJsonString(EventRpc));

const itemEvent = {
  name: "item.changed",
  delivery: ["poll", "webhook"],
  inputSchema: {
    type: "object",
    properties: { project: { type: "string" } },
    required: ["project"],
  },
  payloadSchema: { type: "object" },
};

const occurrence = {
  eventId: "upstream-one",
  name: itemEvent.name,
  timestamp: "2026-12-18T10:15:00Z",
  data: { title: "Untrusted notification text" },
};

type EventPage = {
  events: Array<typeof occurrence>;
  cursor: string;
  revision: number;
  truncated?: boolean;
};

type HistoryPage = {
  complete: boolean;
  from: number;
  through: number;
  items: ReadonlyArray<{ id: string; title: string; at: number }>;
};

const pages: Record<"core" | "gap", Map<string | null, EventPage>> = {
  core: new Map([
    [null, { events: [], cursor: "opaque+/first=", revision: 0 }],
    ["opaque+/first=", { events: [occurrence], cursor: "seen/one+", revision: 1 }],
    ["seen/one+", { events: [occurrence], cursor: "resume:gap", revision: 1 }],
    ["resume:gap", { events: [], cursor: "resume:offline", revision: 2, truncated: true }],
  ]),
  gap: new Map([
    [null, { events: [], cursor: "gap/one", revision: 0 }],
    ["gap/one", { events: [], cursor: "gap/two", revision: 1, truncated: true }],
    ["gap/two", { events: [], cursor: "gap/three", revision: 1 }],
  ]),
};

type EventFixture = {
  discoveries: number;
  revision: number;
  polls: Array<string | null>;
  reads: Array<number>;
  history: number;
  historyStart: number;
};

const eventFixtures = new Map<string, EventFixture>();

const answerEvents = (rpc: typeof EventRpc.Type, fixture: EventFixture) => {
  const { id, method, params } = rpc;

  if (id === undefined) {
    return new Response(null, { status: 202 });
  }

  const complete = (result: Record<string, Schema.Json>) =>
    reply(id, { resultType: "complete", ttlMs: 0, cacheScope: "private", ...result });

  switch (method) {
    case "server/discover":
      fixture.discoveries++;

      return complete({
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {}, extensions: { "io.modelcontextprotocol/events": {} } },
      });
    case "tools/list":
      return complete({
        tools: [
          {
            name: "read",
            inputSchema: itemEvent.inputSchema,
            annotations: { readOnlyHint: true },
          },
        ],
      });
    case "events/list":
      return complete({ events: [itemEvent] });
    case "events/subscribe":
      if (params?.name === itemEvent.name && params.arguments?.project === "core") {
        fixture.revision++;

        return complete({
          id: "subscription-" + fixture.revision,
          refreshBefore: new Date(Date.now() + 300_000).toISOString(),
          cursor: null,
        });
      }

      break;
    case "events/unsubscribe":
      return complete({});
    case "events/poll": {
      const project = params?.arguments?.project;
      let table: Map<string | null, EventPage> | undefined;

      if (project === "core" || project === "gap") {
        table = pages[project];
      }

      if (params?.name !== itemEvent.name || !table || params.cursor === undefined) {
        break;
      }

      fixture.polls.push(params.cursor);
      const page = table.get(params.cursor);

      if (page) {
        const { revision, ...result } = page;
        fixture.revision = revision;

        return complete(result);
      }

      if (project === "core" && params.cursor === "resume:offline") {
        fixture.revision = 3;

        return new Response(null, { status: 503 });
      }

      break;
    }

    case "tools/call":
      if (params?.name === "read" && params.arguments?.project === "inbox") {
        const cursor = params.arguments.cursor;

        if (!cursor) {
          fixture.revision++;
        }

        fixture.reads.push(fixture.revision);

        const data =
          fixture.revision === 1
            ? { items: [], complete: true }
            : cursor === "two"
              ? { items: [{ id: "b", title: "Second" }], complete: true }
              : {
                  items: [{ id: "a", title: fixture.revision === 2 ? "First" : "Updated" }],
                  nextCursor: "two",
                };

        return complete({ content: [{ type: "text", text: JSON.stringify(data) }] });
      }

      if (
        params?.name === "read" &&
        (params.arguments?.project === "core" || params.arguments?.project === "gap")
      ) {
        const { revision } = fixture;
        fixture.reads.push(revision);

        return complete({
          content: [{ type: "text", text: JSON.stringify({ id: 42, revision }) }],
        });
      }

      if (params?.name === "read" && params.arguments?.project === "history") {
        const step = fixture.history++;
        fixture.reads.push(step);
        const from = fixture.historyStart;
        const through = from + (step === 0 ? 1500 : 3500);
        const earlier = { id: "a", title: "Earlier", at: from + 1000 };
        const first = { id: "b", title: "First occurrence", at: from + 2000 };
        const second = { id: "c", title: "Second occurrence", at: from + 3000 };

        let data: HistoryPage;

        if (step === 0) {
          data = { complete: true, from, through, items: [earlier] };
        } else if (step === 1 || step === 2) {
          data = { complete: true, from, through, items: [earlier, first, second] };
        } else {
          data = { complete: false, from, through, items: [] };
        }

        return complete({ content: [{ type: "text", text: JSON.stringify(data) }] });
      }

      break;
  }

  return Response.json({
    jsonrpc: "2.0",
    id,
    error: { code: -32_602, message: "Unexpected event fixture request" },
  });
};

const eventServer = (url: URL, method: string, body: ArrayBuffer, suite: string) => {
  const fixture = eventFixtures.get(suite) ?? {
    discoveries: 0,
    revision: 0,
    polls: [],
    reads: [],
    history: 0,
    historyStart: Date.now() - 60_000,
  };

  eventFixtures.set(suite, fixture);

  if (method === "GET" && url.pathname === "/calls") {
    return Response.json(fixture);
  }

  return Option.match(eventRpcOf(new TextDecoder().decode(body)), {
    onNone: () => new Response("Bad request", { status: 400 }),
    onSome: (rpc) => answerEvents(rpc, fixture),
  });
};

export const mcpServer = (url: URL, method: string, body: ArrayBuffer) => {
  if (url.host !== MCP_HOST) {
    return undefined;
  }

  const suite = url.searchParams.get("suite") ?? "";

  if (suite.startsWith("events-integration-")) {
    return eventServer(url, method, body, suite);
  }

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
