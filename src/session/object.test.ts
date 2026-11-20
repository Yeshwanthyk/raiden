import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://raiden.test";

const ping = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/ping`, { method: "POST" });

  return response.json();
};

const live = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  expect(response.status).toBe(101);

  if (!socket) {
    throw new Error("The Session answered without a WebSocket.");
  }

  socket.accept();

  const reply = (frame: string) =>
    new Promise<string>((resolve) => {
      socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
      socket.send(frame);
    });

  return { reply, close: () => socket.close() };
};

describe("Session", () => {
  it("answers a ping over HTTP from the object getByName names, counting in its SQLite", async () => {
    expect(await ping("alpha")).toStrictEqual({ type: "pong", session: "alpha", pings: 1 });
    expect(await ping("alpha")).toStrictEqual({ type: "pong", session: "alpha", pings: 2 });
    expect(await ping("beta")).toStrictEqual({ type: "pong", session: "beta", pings: 1 });
  });

  it("answers a ping frame over its WebSocket and refuses any other frame", async () => {
    const socket = await live("gamma");

    expect(await socket.reply(JSON.stringify({ type: "ping" }))).toBe(
      JSON.stringify({ type: "pong", session: "gamma", pings: 1 }),
    );
    expect(await socket.reply("hello")).toBe(
      JSON.stringify({ type: "error", message: "raiden expects a ping frame." }),
    );
    socket.close();
  });

  it("refuses a live request that isn't a WebSocket upgrade", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/sessions/delta/live`);

    expect(response.status).toBe(426);
  });
});
