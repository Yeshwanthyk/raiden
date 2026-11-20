import { SELF } from "cloudflare:test";
import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { decodeFrame } from "../protocol/client.ts";
import { READ_ONLY } from "./object.ts";

const ORIGIN = "https://raiden.test";

const ping = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/ping`, { method: "POST" });

  return response.json();
};

const open = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  expect(response.status).toBe(101);

  if (!socket) {
    throw new Error("The Session answered without a WebSocket.");
  }

  const first = new Promise<string>((resolve) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
  });

  const closed = new Promise<CloseEvent>((resolve) => {
    socket.addEventListener("close", resolve, { once: true });
  });

  socket.accept();

  return { socket, frame: Option.getOrThrow(decodeFrame(await first)), closed };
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
    const { socket, frame } = await open("gamma");

    expect(frame._tag).toBe("snapshot");
    expect(frame.rev).toBe(0);
    socket.close();
  });

  it("closes the live socket with 1008 when the client sends a frame", async () => {
    const { socket, closed } = await open("zeta");

    socket.send("hello");

    const event = await closed;

    expect(event.code).toBe(1008);
    expect(event.reason).toBe(READ_ONLY);
  });

  it("refuses a live upgrade from a foreign Origin", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/sessions/eta/live`, {
      headers: { Upgrade: "websocket", Origin: "https://elsewhere.test" },
    });

    expect(response.status).toBe(403);
  });

  it("accepts a submit once per Idempotency-Key", async () => {
    const headers = { "content-type": "application/json", "idempotency-key": "once-1" };
    const body = JSON.stringify({ text: "hello" });
    const first = await post("theta", headers, body);
    const again = await post("theta", headers, body);

    expect(first.status).toBe(202);
    expect(await first.json()).toStrictEqual({ operationId: "once-1", accepted: true });
    expect(again.status).toBe(202);
    expect(await again.json()).toStrictEqual({ operationId: "once-1", accepted: false });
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
