import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { MCP_HOST } from "../../tools/model/mcp.ts";
import { OWNER } from "../home/object.ts";
import { MCP_VERSION } from "../protocol/mcp.ts";
import { Snapshot } from "../protocol/session.ts";
import { Ui } from "../session/state.ts";
import { sessionIdFor } from "./server.ts";

const ORIGIN = "https://raiden.test";

const Rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.String, Schema.Number, Schema.Null]),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});

const rpcOf = Schema.decodeUnknownSync(Schema.fromJsonString(Rpc));

const ToolText = Schema.Struct({
  content: Schema.Tuple([Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })]),
  isError: Schema.optionalKey(Schema.Literal(true)),
});

const toolTextOf = Schema.decodeUnknownSync(ToolText);

const Listed = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      inputSchema: Schema.Struct({ type: Schema.Literal("object") }),
    }),
  ),
});

const listedOf = Schema.decodeUnknownSync(Listed);

const Brief = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  repo: Schema.NullOr(Schema.String),
  status: Schema.String,
  kind: Schema.String,
  updated: Schema.Number,
});

const briefsOf = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Brief)));

const snapshotOf = Schema.decodeUnknownSync(Schema.fromJsonString(Snapshot));

const Ran = Schema.Struct({ value: Schema.Json, output: Schema.Array(Schema.String) });

const ranOf = Schema.decodeUnknownSync(Schema.fromJsonString(Ran));

const callsOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ a: Schema.Number, b: Schema.Number }))),
);

const fixtureCalls = async () =>
  runInDurableObject(env.Session.getByName("fixture"), async () =>
    callsOf(await (await fetch(`https://${MCP_HOST}/calls?suite=server`)).text()),
  );

const addServer = async (name: string) => {
  const added = await SELF.fetch(`${ORIGIN}/api/mcp/servers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, url: `https://${MCP_HOST}/mcp?suite=server` }),
  });

  expect(added.status).toBe(200);
  await added.text();
};

const post = async (body: string, headers: Record<string, string> = {}) =>
  SELF.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

const rpc = async (method: string, params: Schema.Json) => {
  const response = await post(JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }));

  expect(response.status).toBe(200);

  return rpcOf(await response.text());
};

const callTool = async (name: string, args: Schema.Json) =>
  toolTextOf((await rpc("tools/call", { name, arguments: args })).result);

const seed = async (id: string, title: string | null, updated: number) =>
  runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, 'acme/widget', 'Fix the flaky test', ?, 0, ?, ?)",
      id,
      title,
      JSON.stringify(Ui.cases.new.make({})),
      updated,
    );
  });

describe("MCP server", () => {
  it("answers only POST", async () => {
    const response = await SELF.fetch(`${ORIGIN}/mcp`);

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("refuses a body that isn't JSON-RPC", async () => {
    const response = await post("not json");

    expect(response.status).toBe(400);
    expect(rpcOf(await response.text()).error?.code).toBe(-32_600);
  });

  it("accepts a notification with no reply", async () => {
    const response = await post(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );

    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("refuses a page on another origin", async () => {
    const response = await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), {
      Origin: "https://elsewhere.test",
    });

    expect(response.status).toBe(403);
  });

  it("negotiates the protocol version", async () => {
    expect((await rpc("initialize", { protocolVersion: "2025-03-26" })).result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "raiden" },
    });
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).result).toMatchObject({
      protocolVersion: MCP_VERSION,
    });
  });

  it("lists its tools with object input schemas", async () => {
    const listed = listedOf((await rpc("tools/list", {})).result);

    expect(listed.tools.map((tool) => tool.name)).toStrictEqual([
      "list_sessions",
      "create_session",
      "read_session",
      "send_message",
      "get_diff",
      "run_code",
    ]);
  });

  it("names unknown methods and tools", async () => {
    expect((await rpc("resources/list", {})).error).toStrictEqual({
      code: -32_601,
      message: "Method not found: resources/list",
    });
    expect((await rpc("tools/call", { name: "drop_tables" })).error).toStrictEqual({
      code: -32_602,
      message: "Unknown tool",
    });
  });

  it("reports bad tool arguments as a tool error", async () => {
    const result = await callTool("read_session", { id: "a/b" });

    expect(result.isError).toBe(true);
  });

  it("creates and lists a project-free session once across omitted and null repo retries", async () => {
    const request = { key: "no-project", text: "Write a project-free plan" };
    const id = await sessionIdFor(request.key);
    const first = await callTool("create_session", request);
    expect(first.content[0].text).toBe(JSON.stringify({ id, accepted: true }));
    const again = await callTool("create_session", { ...request, repo: null });
    expect(again.content[0].text).toBe(JSON.stringify({ id, accepted: false }));
    const conflict = await callTool("create_session", { ...request, repo: "acme/app" });
    expect(conflict.isError).toBe(true);
    const listing = await callTool("list_sessions", { search: "project-free plan" });
    expect(briefsOf(listing.content[0].text)).toMatchObject([{ id, repo: null, kind: "session" }]);
  });

  it("lists sessions newest first and filters by search", async () => {
    await seed("mcp-list-old", "Older work", 1);
    await seed("mcp-list-new", null, 2);

    const all = briefsOf((await callTool("list_sessions", {})).content[0].text);

    const ids = all.map((brief) => brief.id);

    expect(ids.indexOf("mcp-list-new")).toBeLessThan(ids.indexOf("mcp-list-old"));
    expect(all.find((brief) => brief.id === "mcp-list-new")).toStrictEqual({
      id: "mcp-list-new",
      title: "Fix the flaky test",
      repo: "acme/widget",
      status: "new",
      kind: "session",
      updated: 2,
    });

    const searched = briefsOf(
      (await callTool("list_sessions", { search: "OLDER" })).content[0].text,
    );

    expect(searched.map((brief) => brief.id)).toStrictEqual(["mcp-list-old"]);
  });

  it("reads a session through its snapshot route", async () => {
    const result = await callTool("read_session", { id: "mcp-read", last: 5 });

    expect(result.isError).toBeUndefined();

    const snapshot = snapshotOf(result.content[0].text);

    expect(snapshot).toMatchObject({ session: "mcp-read", busy: false, lines: [] });
  });

  it("derives a stable session id from an idempotency key", async () => {
    const id = await sessionIdFor("one key");

    expect(id).toMatch(/^mcp-[0-9a-f]{32}$/u);
    expect(await sessionIdFor("one key")).toBe(id);
    expect(await sessionIdFor("another key")).not.toBe(id);
  });
});

describe("run_code", () => {
  it("declares the owner's MCP tools in its description", async () => {
    await addServer("listed");

    const listed = listedOf((await rpc("tools/list", {})).result);

    expect(listed.tools.find((tool) => tool.name === "run_code")?.description).toMatch(
      /mcp__listed__add\(args: \{\s*a: number;\s*b: number;?\s*\}\)/u,
    );
  });

  it("runs a script that fans out to an MCP server and returns only its result", async () => {
    await addServer("ext");

    const before = (await fixtureCalls()).length;

    const result = await callTool("run_code", {
      code: "const sums = await Promise.all([[1, 2], [3, 4]].map(([a, b]) => tools.mcp__ext__add({ a, b }))); console.log(sums.length); return sums.map((text) => JSON.parse(text).sum);",
    });

    expect(result.isError).toBeUndefined();
    expect(ranOf(result.content[0].text)).toStrictEqual({ value: [3, 7], output: ["2"] });
    expect((await fixtureCalls()).slice(before)).toStrictEqual(
      expect.arrayContaining([
        { a: 1, b: 2 },
        { a: 3, b: 4 },
      ]),
    );
  });

  it("raises a failing MCP call in the script, where it can be caught", async () => {
    await addServer("strict");

    const result = await callTool("run_code", {
      code: 'try { await tools.mcp__strict__add({ a: "one", b: 1 }); return "no error"; } catch (error) { return `caught: ${error.message}`; }',
    });

    expect(result.isError).toBeUndefined();
    expect(ranOf(result.content[0].text).value).toMatch(/^caught: .*400/u);
  });

  it("bounds serialized output in bytes, including console messages", async () => {
    const result = await callTool("run_code", {
      code: 'console.log("界".repeat(200000)); return "界".repeat(200000);',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("output limit");
    expect(result.content[0].text.length).toBeLessThan(200);
  });

  it("stops dispatching after the tool budget and starts the next run fresh", async () => {
    await addServer("budget");

    const before = (await fixtureCalls()).length;
    const call = "tools.mcp__budget__add({ a: 1, b: 2 })";

    const result = await callTool("run_code", {
      code: `for (let i = 0; i < 33; i++) await ${call};`,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("tool call limit");
    expect((await fixtureCalls()).length - before).toBe(32);
    expect((await callTool("run_code", { code: `return await ${call};` })).isError).toBeUndefined();
  });

  it("ends a script that computes forever as a tool error", async () => {
    const result = await callTool("run_code", { code: "while (true) {}" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("timeout: Execution exceeded its interrupt budget");
  });

  it("refuses an empty script", async () => {
    expect((await callTool("run_code", { code: "" })).isError).toBe(true);
  });
});
