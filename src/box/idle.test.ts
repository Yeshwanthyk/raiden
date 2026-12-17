import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { arm, comeBack, IDLE_MS, losesFiles, navigates, PULL_RETRIES, shared } from "./idle.ts";

const NOW = 1_800_000_000_000;

const TOP = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };

const ask = (method: string, headers: Readonly<Record<string, string>>) =>
  new Request("https://preview.raiden.test/", { method, headers });

const fail = async () => {
  throw new Error("no");
};

describe("Box idle alarm", () => {
  it("is due only once the Box has been unused for the whole limit and runs nothing", () => {
    expect(comeBack({ now: NOW, lastUsed: NOW - IDLE_MS, busy: 0 })).toStrictEqual(Option.none());
    expect(comeBack({ now: NOW, lastUsed: 0, busy: 0 })).toStrictEqual(Option.none());
    expect(comeBack({ now: NOW, lastUsed: NOW - IDLE_MS + 1, busy: 0 })).toStrictEqual(
      Option.some(NOW + 1),
    );
    expect(comeBack({ now: NOW, lastUsed: NOW, busy: 0 })).toStrictEqual(
      Option.some(NOW + IDLE_MS),
    );
  });

  it("waits a whole limit more while a command or a server start runs, however old its start", () => {
    for (const lastUsed of [0, NOW - IDLE_MS, NOW - 1]) {
      expect(comeBack({ now: NOW, lastUsed, busy: 1 })).toStrictEqual(Option.some(NOW + IDLE_MS));
    }
  });

  it("is set once and never moved by later work", async () => {
    const stub = env.Box.getByName("box_idle_arm");

    const alarms = await runInDurableObject(stub, async (_, { storage }) => {
      const started = Date.now();

      await arm(storage, started + IDLE_MS);

      const first = await storage.getAlarm();

      await arm(storage, started + IDLE_MS * 3);

      const second = await storage.getAlarm();

      await storage.deleteAlarm();

      return { started, first, second };
    });

    expect(alarms.first).toBe(alarms.started + IDLE_MS);
    expect(alarms.second).toBe(alarms.first);
  });

  it("gives up on unsaved files only after its retries", () => {
    expect(PULL_RETRIES).toBe(3);
    expect([0, 1, 2, 3, 4].map(losesFiles)).toStrictEqual([false, false, false, true, true]);
  });
});

describe("Box restart on open", () => {
  it("is asked for only by a GET that navigates the top page", () => {
    expect(navigates(ask("GET", TOP))).toBe(true);
    expect(navigates(ask("POST", TOP))).toBe(false);
    expect(navigates(ask("HEAD", TOP))).toBe(false);
    expect(navigates(ask("GET", { "Sec-Fetch-Mode": "navigate" }))).toBe(false);
    expect(navigates(ask("GET", { ...TOP, "Sec-Fetch-Dest": "iframe" }))).toBe(false);
    expect(navigates(ask("GET", {}))).toBe(false);
    expect(navigates(ask("GET", { "Sec-Fetch-Mode": "cors" }))).toBe(false);
    expect(navigates(ask("GET", { "Sec-Fetch-Mode": "no-cors" }))).toBe(false);
    expect(
      navigates(ask("GET", { "Sec-Fetch-Mode": "websocket", "Sec-Fetch-Dest": "document" })),
    ).toBe(false);
    expect(navigates(ask("GET", { ...TOP, Upgrade: "websocket" }))).toBe(false);
  });

  it("runs one start per port for everyone who asks while it runs, then starts afresh", async () => {
    const running = new Map<number, Promise<number>>();

    const gate = Promise.withResolvers<number>();

    let starts = 0;

    const start = async () => {
      starts += 1;

      return gate.promise;
    };

    const first = [
      shared(running, 5173, start),
      shared(running, 5173, start),
      shared(running, 5173, start),
    ];

    expect(starts).toBe(1);

    const other = shared(running, 5174, start);

    expect(starts).toBe(2);

    gate.resolve(7);

    expect(await Promise.all([...first, other])).toStrictEqual([7, 7, 7, 7]);
    expect(running.size).toBe(0);
    expect(await shared(running, 5173, start)).toBe(7);
    expect(starts).toBe(3);
  });

  it("never lets an old completion release a replacement start", async () => {
    const running = new Map<number, Promise<number>>();
    const old = Promise.withResolvers<number>();
    const next = Promise.withResolvers<number>();
    const first = shared(running, 5173, async () => old.promise);
    running.delete(5173);
    const second = shared(running, 5173, async () => next.promise);
    old.resolve(1);
    await first;
    const third = shared(running, 5173, async () => 3);
    next.resolve(2);
    expect(await Promise.all([second, third])).toEqual([2, 2]);
  });

  it("forgets a start that failed", async () => {
    const running = new Map<number, Promise<number>>();

    const asked = [shared(running, 5173, fail), shared(running, 5173, fail)];

    expect((await Promise.allSettled(asked)).map((each) => each.status)).toStrictEqual([
      "rejected",
      "rejected",
    ]);
    expect(running.size).toBe(0);
  });
});
