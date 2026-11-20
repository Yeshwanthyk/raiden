import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { decodeListFrame } from "../protocol/client.ts";
import { ListFrame } from "../protocol/home.ts";
import type { Listing, Refused, Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import { LIST_READ_ONLY, OWNER } from "./object.ts";

const ORIGIN = "https://raiden.test";

const home = () => env.Home.getByName(OWNER);

const create = (id: string, repo: string, key: string | undefined, text = "Fix the flaky test") =>
  SELF.fetch(`${ORIGIN}/api/sessions`, {
    method: "POST",
    headers: key === undefined ? {} : { "idempotency-key": key },
    body: JSON.stringify({ id, repo, text }),
  });

const listing = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions`);

  const body: Listing = await response.json();

  return body;
};

const refusal = async (response: Response) => {
  const body: Refused = await response.json();

  return body.error._tag;
};

const project = (headers: Record<string, string>) =>
  SELF.fetch(`${ORIGIN}/api/projects`, {
    method: "POST",
    headers,
    body: JSON.stringify({ repo: "acme/empty" }),
  });

const rowIn = async (id: string) => (await listing()).sessions.find((row) => row.id === id);

const seed = (id: string) =>
  runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, 'acme/seeded', 'Seeded', NULL, 0, ?, 0)",
      id,
      JSON.stringify(Ui.cases.new.make({})),
    );
  });

const listen = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/live`, { headers: { Upgrade: "websocket" } });

  const socket = response.webSocket;

  expect(response.status).toBe(101);

  if (!socket) {
    throw new Error("Home answered without a WebSocket.");
  }

  const seen: Array<ListFrame> = [];

  const waiting = new Set<(frame: ListFrame) => void>();

  socket.addEventListener("message", (event) => {
    const frame = decodeListFrame(String(event.data));

    if (Option.isSome(frame)) {
      seen.push(frame.value);

      for (const wake of waiting) {
        wake(frame.value);
      }
    }
  });

  const closed = new Promise<CloseEvent>((resolve) => {
    socket.addEventListener("close", resolve, { once: true });
  });

  socket.accept();

  const row = (match: (row: Row) => boolean) => {
    const hit = (frame: ListFrame) =>
      ListFrame.guards.row(frame) && match(frame.row) ? frame.row : undefined;

    return new Promise<Row>((resolve) => {
      const held = seen.map(hit).find((found) => found !== undefined);

      if (held !== undefined) {
        resolve(held);

        return;
      }

      const wake = (frame: ListFrame) => {
        const found = hit(frame);

        if (found !== undefined) {
          waiting.delete(wake);
          resolve(found);
        }
      };

      waiting.add(wake);
    });
  };

  return { socket, closed, row };
};

describe("Home", () => {
  it("creates a session once per Idempotency-Key and begins it again on a retry", async () => {
    const first = await create("create-1", "acme/web", "create-key-1");

    expect(first.status).toBe(202);
    expect(await first.json()).toStrictEqual({ id: "create-1", accepted: true });

    const again = await create("create-1", "acme/web", "create-key-1");

    expect(again.status).toBe(202);
    expect(await again.json()).toStrictEqual({ id: "create-1", accepted: false });

    const row = await rowIn("create-1");

    expect(row?.repo).toBe("acme/web");
    expect(row?.prompt).toBe("Fix the flaky test");
    expect((await listing()).projects).toContain("acme/web");
  });

  it("starts the first turn on a retry when the row was written but begin never ran", async () => {
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES ('crash-1', 'acme/web', 'Fix the flaky test', NULL, 0, ?, 0)",
        JSON.stringify(Ui.cases.new.make({})),
      );
      state.storage.sql.exec("INSERT INTO creates (id, key) VALUES ('crash-1', 'crash-key-1')");
    });

    const retry = await create("crash-1", "acme/web", "crash-key-1");

    expect(retry.status).toBe(202);
    expect(await retry.json()).toStrictEqual({ id: "crash-1", accepted: true });
  });

  it("refuses a different key or repo on an existing id with Conflict", async () => {
    expect((await create("conflict-1", "acme/web", "conflict-key-1")).status).toBe(202);

    const otherKey = await create("conflict-1", "acme/web", "conflict-key-2");

    expect(otherKey.status).toBe(409);
    expect(await refusal(otherKey)).toBe("Conflict");

    const otherRepo = await create("conflict-1", "acme/api", "conflict-key-1");

    expect(otherRepo.status).toBe(409);
    expect(await refusal(otherRepo)).toBe("Conflict");
  });

  it("refuses a create without a key or with a bad body, with a typed error", async () => {
    const keyless = await create("bad-1", "acme/web", undefined);

    expect(keyless.status).toBe(400);
    expect(await refusal(keyless)).toBe("NoKey");

    const badRepo = await create("bad-1", "not a repo", "bad-key-1");

    expect(badRepo.status).toBe(400);
    expect(await refusal(badRepo)).toBe("BadBody");

    const badId = await create("bad id!", "acme/web", "bad-key-2");

    expect(badId.status).toBe(400);
    expect(await refusal(badId)).toBe("BadBody");
    expect(await rowIn("bad-1")).toBeUndefined();
  });

  it("creates a project once per repo", async () => {
    expect((await project({})).status).toBe(400);
    expect(await (await project({ "idempotency-key": "project-1" })).json()).toStrictEqual({
      repo: "acme/empty",
    });
    expect((await project({ "idempotency-key": "project-1" })).status).toBe(200);
    expect((await listing()).projects.filter((repo) => repo === "acme/empty")).toHaveLength(1);
  });

  it("keeps the stored row when a stale or repeated publish arrives", async () => {
    await seed("stale-1");

    const settled = Ui.cases.settled.make({});

    const running = Ui.cases.running_turn.make({});

    expect(await home().publish("stale-1", { rev: 3, ui: settled })).toStrictEqual({
      known: true,
      titled: false,
    });
    await home().publish("stale-1", { rev: 2, ui: running });
    await home().publish("stale-1", { rev: 3, ui: running });

    const row = await rowIn("stale-1");

    expect(row?.rev).toBe(3);
    expect(row?.ui).toStrictEqual(settled);
    expect(await home().publish("missing-1", { rev: 1, ui: settled })).toStrictEqual({
      known: false,
      titled: false,
    });
  });

  it("sets a title once and pushes it to the list socket", async () => {
    await seed("title-1");

    const list = await listen();

    expect(await home().title("title-1", "Fix flaky test")).toBe(true);
    expect((await list.row((row) => row.id === "title-1")).title).toBe("Fix flaky test");
    expect(await home().title("title-1", "Something else")).toBe(false);
    expect((await rowIn("title-1"))?.title).toBe("Fix flaky test");
    expect(
      await home().publish("title-1", { rev: 1, ui: Ui.cases.settled.make({}) }),
    ).toMatchObject({ titled: true });
    list.socket.close();
  });

  it("pushes a new row to the list socket when a session is created", async () => {
    const list = await listen();

    expect((await create("live-1", "acme/web", "live-key-1")).status).toBe(202);

    const row = await list.row((row) => row.id === "live-1" && row.rev === 0);

    expect(row.repo).toBe("acme/web");
    expect(row.prompt).toBe("Fix the flaky test");
    expect(row.title).toBeNull();
    list.socket.close();
  });

  it("re-pushes an unacked published row when the Session wakes", async () => {
    const list = await listen();

    expect((await create("ack-1", "acme/web", "ack-key-1")).status).toBe(202);

    const done = await list.row(
      (row) => row.id === "ack-1" && (Ui.guards.error(row.ui) || Ui.guards.settled(row.ui)),
    );

    list.socket.close();

    const session = env.Session.getByName("ack-1");

    await runInDurableObject(session, (_, state) => {
      state.storage.sql.exec("UPDATE published SET acked = 0");
    });
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("UPDATE sessions SET rev = 0 WHERE id = 'ack-1'");
    });
    await evictDurableObject(session);

    const after = await listen();

    await SELF.fetch(`${ORIGIN}/api/sessions/ack-1/ping`, { method: "POST" });

    const repushed = await after.row((row) => row.id === "ack-1" && row.rev === done.rev);

    expect(repushed.ui).toStrictEqual(done.ui);
    expect((await rowIn("ack-1"))?.rev).toBe(done.rev);
    after.socket.close();
  });

  it("refuses a list request that isn't a WebSocket upgrade", async () => {
    expect((await SELF.fetch(`${ORIGIN}/api/live`)).status).toBe(426);
  });

  it("closes the list socket with 1008 when the client sends a frame", async () => {
    const list = await listen();

    list.socket.send("hello");

    const event = await list.closed;

    expect(event.code).toBe(1008);
    expect(event.reason).toBe(LIST_READ_ONLY);
  });
});
