import { once } from "node:events";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openBridge } from "./bridge.ts";

const TOKEN = "sk-ant-oat01-bridge-test";

const Address = Schema.Struct({ port: Schema.Number });

const Failed = Schema.Struct({
  type: Schema.String,
  reason: Schema.String,
  error: Schema.Struct({ stopReason: Schema.String, provider: Schema.String }),
});

const failedOf = Schema.decodeUnknownSync(Schema.fromJsonString(Failed));

const asking = (model: string) =>
  JSON.stringify({
    model: { id: model },
    context: { messages: [{ role: "user", content: "a private question", timestamp: 1 }] },
    options: { apiKey: TOKEN },
  });

describe("Claude bridge", () => {
  const bridge = openBridge({ executable: "/nonexistent/claude" });

  let base = "";

  beforeAll(async () => {
    bridge.server.listen(0, "127.0.0.1");
    await once(bridge.server, "listening");

    const { port } = Schema.decodeUnknownSync(Address)(bridge.server.address());

    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => bridge.close());

  const post = async (body: string) => fetch(`${base}/stream`, { method: "POST", body });

  it("answers health and nothing else", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/stream`)).status).toBe(404);
    expect((await fetch(`${base}/other`, { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("refuses a request it cannot read without echoing it", async () => {
    const broken = await post('{"context":"a private question"}');

    expect(broken.status).toBe(400);
    expect(await broken.text()).toBe("The Claude bridge could not read the request.");

    const unknown = await post(asking("claude-nothing"));

    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toBe("The Claude bridge has no such model.");
  });

  it("streams a failed Claude Code start as one error event without the token or the prompt", async () => {
    const response = await post(asking("claude-haiku-4-5"));

    expect(response.headers.get("content-type")).toBe("application/x-ndjson");

    const body = await response.text();

    expect(body.trim().split("\n")).toHaveLength(1);
    expect(failedOf(body)).toEqual({
      type: "error",
      reason: "error",
      error: { stopReason: "error", provider: "claude" },
    });
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain("a private question");
  });
});
