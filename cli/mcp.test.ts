import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { expect, it } from "vitest";
import { localServers } from "./mcp.ts";

const resultOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      mcp: Schema.Literal("result"),
      id: Schema.Literal("one"),
      result: Schema.Json,
    }),
  ),
);

const example = `
import readline from "node:readline";
for await (const line of readline.createInterface({input:process.stdin})) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize"
    ? {protocolVersion:"2025-11-25", capabilities:{tools:{}},serverInfo:{name:"echo",version:"1"}}
    : method === "tools/list"
      ? {tools:[{name:"echo", inputSchema:{type:"object"}}]}
      : method === "tools/call"
        ? {content:[{type:"text",text:params.arguments.echo ?? process.env.TEST_SECRET}]}
        : undefined;
  console.log(JSON.stringify({jsonrpc:"2.0",id,...(result ? {result} : {error:{code:-32601,message:"Unsupported"}})}));
}
`;

it("only starts configured stdio servers and keeps environment values local", async () => {
  const dir = await mkdtemp(join(tmpdir(), "raiden-mcp-"));
  const path = join(dir, "config.json");

  const entry = {
    command: process.execPath,
    args: ["--input-type=module", "-e", example],
    env: { TEST_SECRET: "private-stdio-value" },
  };

  const tool = { name: "echo", description: "Echo", inputSchema: { type: "object" } };

  const send = async (server: string, call?: Schema.Json) => {
    const answer = Promise.withResolvers<string>();
    const runner = localServers(path, answer.resolve);

    try {
      expect(runner.receive(JSON.stringify({ mcp: "request", id: "one", server, call }))).toBe(
        true,
      );
      const encoded = await answer.promise;
      expect(encoded).not.toContain("private-stdio-value");

      return resultOf(encoded).result;
    } finally {
      runner.close();
    }
  };

  try {
    await writeFile(path, JSON.stringify({ mcpServers: { demo: entry } }));
    expect(await send("unknown")).toMatchObject({ ok: false });
    expect(await send("demo")).toMatchObject({ ok: true, tools: [{ name: "echo" }] });
    expect(await send("demo", { tool, args: { echo: "hello" } })).toMatchObject({
      ok: true,
      text: "hello",
    });
    expect(await send("demo", { tool, args: {} })).toMatchObject({ ok: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
