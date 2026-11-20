import { SELF } from "cloudflare:test";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://raiden.test";

const ping = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/ping`, { method: "POST" });

  return response.json();
};

const Snapshot = Schema.Struct({
  _tag: Schema.Literal("snapshot"),
  view: Schema.Record(Schema.String, Schema.Unknown),
  rev: Schema.Number,
});

const decodeSnapshot = Schema.decodeUnknownSync(Schema.fromJsonString(Snapshot));

const firstFrame = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  expect(response.status).toBe(101);

  if (!socket) {
    throw new Error("The Session answered without a WebSocket.");
  }

  const frame = new Promise<string>((resolve) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
  });

  socket.accept();

  const data = await frame;

  socket.close();

  return decodeSnapshot(data);
};

const post = (session: string, headers: Record<string, string>, body: string) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, { method: "POST", headers, body });

describe("Session", () => {
  it("answers a ping over HTTP from the object getByName names, counting in its SQLite", async () => {
    expect(await ping("alpha")).toStrictEqual({ type: "pong", session: "alpha", pings: 1 });
    expect(await ping("alpha")).toStrictEqual({ type: "pong", session: "alpha", pings: 2 });
    expect(await ping("beta")).toStrictEqual({ type: "pong", session: "beta", pings: 1 });
  });

  it("opens the live socket with a snapshot frame at rev 0", async () => {
    const frame = await firstFrame("gamma");

    expect(frame.rev).toBe(0);
    expect(Object.keys(frame.view)).toContain("entries");
  });

  it("refuses a submit without a usable Idempotency-Key or text", async () => {
    const body = JSON.stringify({ text: "hello" });

    expect((await post("epsilon", { "content-type": "application/json" }, body)).status).toBe(400);
    expect((await post("epsilon", { "idempotency-key": "  " }, body)).status).toBe(400);
    expect((await post("epsilon", { "idempotency-key": "k1" }, "{}")).status).toBe(400);
    expect((await post("epsilon", { "idempotency-key": "k1" }, "nope")).status).toBe(400);
  });

  it("refuses a live request that isn't a WebSocket upgrade", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/sessions/delta/live`);

    expect(response.status).toBe(426);
  });
});
