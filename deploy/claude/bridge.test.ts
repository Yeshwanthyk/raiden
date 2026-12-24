import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const SILENCE_MS = 1000;

const Heard = Schema.Struct({
  type: Schema.String,
  error: Schema.optionalKey(Schema.Struct({ errorMessage: Schema.String })),
});

const heardOf = Schema.decodeUnknownSync(Schema.fromJsonString(Heard));

const printing = (lines: ReadonlyArray<string>, everyMs: number) => `
import { writeFileSync } from "node:fs";
const left = ${JSON.stringify(lines)};
writeFileSync(import.meta.filename + ".pid", String(process.pid));
process.stdin.resume();
const timer = setInterval(() => {
  const line = left.shift();
  if (line !== undefined) process.stdout.write(line + "\\n");
  if (left.length === 0) {
    clearInterval(timer);
    process.stdin.pause();
  }
}, ${everyMs});
`;

const asking = (model: string) =>
  JSON.stringify({
    model: { id: model },
    context: { messages: [{ role: "user", content: "a private question", timestamp: 1 }] },
    options: { apiKey: TOKEN },
  });

const answering = async (lines: ReadonlyArray<string>, everyMs: number) => {
  const directory = await mkdtemp(join(tmpdir(), "raiden-bridge-"));
  const executable = join(directory, "claude.mjs");

  await writeFile(executable, printing(lines, everyMs));

  const bridge = openBridge({ executable }, SILENCE_MS);

  bridge.server.listen(0, "127.0.0.1");
  await once(bridge.server, "listening");

  const { port } = Schema.decodeUnknownSync(Address)(bridge.server.address());

  const started = Date.now();

  const response = await fetch(`http://127.0.0.1:${port}/stream`, {
    method: "POST",
    body: asking("claude-haiku-4-5"),
  });

  const heard = (await response.text())
    .trim()
    .split("\n")
    .map((line) => heardOf(line));

  return {
    bridge,
    directory,
    took: Date.now() - started,
    pid: Number(await readFile(`${executable}.pid`, "utf8")),
    beats: heard.filter((line) => line.type === "alive").length,
    reason: heard.at(-1)?.error?.errorMessage,
  };
};

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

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

describe("Claude silence", () => {
  const opened = Promise.all([
    answering(
      Array.from({ length: 100 }, () => '{"type":"keep_alive"}'),
      50,
    ),
    answering(
      [
        ...Array.from({ length: 18 }, () => '{"type":"system","subtype":"thinking_tokens"}'),
        '{"type":"result","subtype":"success","is_error":false,"result":"answered late"}',
      ],
      120,
    ),
  ]);

  beforeAll(async () => {
    await opened;
  });

  afterAll(async () => {
    await Promise.all(
      (await opened).map(async ({ bridge, directory }) => {
        await bridge.close();
        await rm(directory, { recursive: true, force: true });
      }),
    );
  });

  it("ends a Claude Code that prints nothing but keep-alives, and stops its process", async () => {
    const [silenced] = await opened;

    expect(silenced.reason).toBe(
      "Claude went silent: nothing arrived for 1 seconds, so raiden stopped this request. Retry, or switch models.",
    );
    expect(silenced.beats).toBeGreaterThan(0);
    await expect.poll(() => alive(silenced.pid)).toBe(false);
  });

  it("waits for a Claude Code that keeps printing, however long it takes", async () => {
    const [, slow] = await opened;

    expect(slow.reason).toBe("answered late");
    expect(slow.took).toBeGreaterThan(SILENCE_MS * 2);
    await expect.poll(() => alive(slow.pid)).toBe(false);
  });
});
