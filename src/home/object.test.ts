import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option } from "effect";
import { describe, expect, it, vi } from "vitest";
import { decodeListFrame } from "../protocol/client.ts";
import { ListFrame } from "../protocol/home.ts";
import type { Listing, Refused, Row, ScanAnswer } from "../protocol/home.ts";
import { Event, Ui } from "../session/state.ts";
import { digest, LIST_READ_ONLY, OWNER } from "./object.ts";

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
    const body = await digest("acme/web", "Fix the flaky test");

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES ('crash-1', 'acme/web', 'Fix the flaky test', NULL, 0, ?, 0)",
        JSON.stringify(Ui.cases.new.make({})),
      );
      state.storage.sql.exec(
        "INSERT INTO creates (id, key, body) VALUES ('crash-1', 'crash-key-1', ?)",
        body,
      );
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

  it("refuses a reused key with a different body or a different id with Conflict", async () => {
    expect((await create("body-1", "acme/web", "body-key-1")).status).toBe(202);

    const otherText = await create("body-1", "acme/web", "body-key-1", "Something else");

    expect(otherText.status).toBe(409);
    expect(await refusal(otherText)).toBe("Conflict");

    const otherId = await create("body-2", "acme/web", "body-key-1");

    expect(otherId.status).toBe(409);
    expect(await refusal(otherId)).toBe("Conflict");
    expect(await rowIn("body-2")).toBeUndefined();
  });

  it("keeps only the first line of the first message, clipped, as the row's prompt", async () => {
    const text = `\n${"a".repeat(130)}\nsecond line`;

    expect((await create("prompt-1", "acme/web", "prompt-key-1", text)).status).toBe(202);
    expect((await rowIn("prompt-1"))?.prompt).toBe("a".repeat(120));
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

  it("retries a failed publish from the Session's job until the row converges", async () => {
    await seed("retry-1");

    const session = env.Session.getByName("retry-1");

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("ALTER TABLE sessions RENAME TO sessions_held");
    });
    await runInDurableObject(session, (instance) =>
      instance.begin("owner/raiden-fixture", "Say hi", "retry-key-1"),
    );

    const owed = () =>
      runInDurableObject(session, (_, state) =>
        state.storage.sql
          .exec("SELECT id FROM cf_agents_jobs ORDER BY id")
          .toArray()
          .map((job) => job.id),
      );

    const due = () =>
      runInDurableObject(session, (_, state) =>
        state.storage.sql
          .exec("SELECT time FROM cf_agents_jobs WHERE id = 'publish'")
          .toArray()
          .map((job) => Number(job.time)),
      );

    await vi.waitFor(async () => expect(await owed()).toStrictEqual(["publish"]), {
      timeout: 4000,
    });

    const [first = 0] = await due();

    await vi.waitFor(async () => expect((await due())[0]).toBeGreaterThan(first), {
      timeout: 4000,
    });

    const list = await listen();

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("ALTER TABLE sessions_held RENAME TO sessions");
    });

    const published = await runInDurableObject(session, (_, state) =>
      state.storage.sql.exec("SELECT rev, ui FROM published").one(),
    );

    const row = await list.row((row) => row.id === "retry-1" && row.rev === published.rev);

    expect(JSON.stringify(row.ui)).toBe(published.ui);
    expect(await owed()).toStrictEqual([]);
    list.socket.close();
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

  it("ends a turn whose provider has no key and shows the sign-in error", async () => {
    const id = "keyless-1";

    await seed(id);
    await runInDurableObject(env.Session.getByName(id), (_, state) => {
      for (const event of [
        Event.cases.created.make({ repo: "acme/seeded", branch: `raiden/${id}`, key: "seed" }),
        Event.cases.cloned.make({ head: "0".repeat(40), defaultBranch: "main" }),
      ]) {
        state.storage.sql.exec(
          "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
          Date.now(),
          event._tag,
          JSON.stringify(event),
        );
      }
    });
    await evictDurableObject(env.Session.getByName(id));
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-unchecked', 0)",
      );
    });

    const chosen = await SELF.fetch(`${ORIGIN}/api/sessions/${id}/model`, {
      method: "PUT",
      body: JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5" }),
    });

    expect(chosen.status).toBe(200);

    const dropped = await SELF.fetch(`${ORIGIN}/api/models/keys/anthropic`, { method: "DELETE" });

    expect(dropped.status).toBe(200);

    const { socket, row } = await listen();

    const posted = await SELF.fetch(`${ORIGIN}/api/sessions/${id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "keyless-turn" },
      body: JSON.stringify({ text: "hello" }),
    });

    expect(posted.status).toBe(202);

    const failed = await row((candidate) => candidate.id === id && Ui.guards.error(candidate.ui));

    expect(Ui.guards.error(failed.ui) && failed.ui.cause).toBe("sign_in");

    const kinds = await runInDurableObject(env.Session.getByName(id), (_, state) =>
      state.storage.sql
        .exec("SELECT kind FROM events")
        .toArray()
        .map((event) => event.kind),
    );

    expect(kinds).toContain("turn_ended");
    socket.close();
  });

  it("scans sources for stored secrets and answers only the names that hold one", async () => {
    const key = "sk-ant-api-scan-target";

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', ?, 0)",
        key,
      );
    });

    const scanned = await SELF.fetch(`${ORIGIN}/api/dev/secrets-scan`, {
      method: "POST",
      body: JSON.stringify({ sources: { frames: `{"a":"${key}"}`, bundle: "nothing here" } }),
    });

    expect(scanned.status).toBe(200);

    expect(await scanned.clone().text()).not.toContain(key);

    const answered: ScanAnswer = await scanned.json();

    expect(answered).toStrictEqual({ stored: 1, found: ["frames"] });

    const malformed = await SELF.fetch(`${ORIGIN}/api/dev/secrets-scan`, {
      method: "POST",
      body: "{}",
    });

    expect(malformed.status).toBe(400);
  });

  it("lists repos only through a stored token and checks the page", async () => {
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("DELETE FROM vault_secrets WHERE kind = 'github'");
    });

    const signedOut = await SELF.fetch(`${ORIGIN}/api/repos`);

    expect(signedOut.status).toBe(409);

    const badPage = await SELF.fetch(`${ORIGIN}/api/repos?page=0`);

    expect(badPage.status).toBe(400);
  });

  it("marks a stored GitHub token refused when GitHub answers 401", async () => {
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES ('github', 'ghp_not_a_real_token', 'active', 0)",
      );
    });

    const refused = await SELF.fetch(`${ORIGIN}/api/repos`);

    expect(refused.status).toBe(422);

    const status = await runInDurableObject(home(), (_, state) =>
      state.storage.sql.exec("SELECT status FROM vault_secrets WHERE kind = 'github'").one(),
    );

    expect(status["status"]).toBe("refused");
  });

  it("validates and applies model on create, and refuses locked or unknown models", async () => {
    const unknown = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "model-key-bad" },
      body: JSON.stringify({
        id: "model-bad",
        repo: "acme/web",
        text: "Hello",
        model: { provider: "chatgpt", model: "not-a-model" },
      }),
    });

    expect(unknown.status).toBe(400);
    expect(await refusal(unknown)).toBe("BadBody");

    const locked = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "model-key-locked" },
      body: JSON.stringify({
        id: "model-locked",
        repo: "acme/web",
        text: "Hello",
        model: { provider: "chatgpt", model: "gpt-6.1-sol" },
      }),
    });

    expect(locked.status).toBe(409);

    const ok = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "model-key-ok" },
      body: JSON.stringify({
        id: "model-ok",
        repo: "acme/web",
        text: "Hello",
        model: { provider: "cloudflare", model: "@cf/zai-org/glm-5.3" },
      }),
    });

    expect(ok.status).toBe(202);

    const conflict = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "model-key-ok" },
      body: JSON.stringify({
        id: "model-ok",
        repo: "acme/web",
        text: "Hello",
        model: { provider: "cloudflare", model: "@cf/qwen/qwen3.8-27b" },
      }),
    });

    expect(conflict.status).toBe(409);
    expect(await refusal(conflict)).toBe("Conflict");
  });

  it("settles and unsettles a session, broadcasts it, and auto-unsettles on active publish", async () => {
    await seed("settle-1");

    const list = await listen();

    const settled = await SELF.fetch(`${ORIGIN}/api/sessions/settle-1/settle`, {
      method: "POST",
    });

    expect(settled.status).toBe(200);
    expect((await rowIn("settle-1"))?.settled).toBe(true);
    expect((await list.row((row) => row.id === "settle-1" && row.settled === true)).settled).toBe(
      true,
    );

    await home().publish("settle-1", { rev: 1, ui: Ui.cases.running_turn.make({}) });
    expect((await rowIn("settle-1"))?.settled).toBe(false);

    const resettled = await SELF.fetch(`${ORIGIN}/api/sessions/settle-1/settle`, {
      method: "POST",
    });

    expect(resettled.status).toBe(200);
    expect((await rowIn("settle-1"))?.settled).toBe(true);

    const unsettled = await SELF.fetch(`${ORIGIN}/api/sessions/settle-1/unsettle`, {
      method: "POST",
    });

    expect(unsettled.status).toBe(200);
    expect((await rowIn("settle-1"))?.settled).toBe(false);

    const crossSite = await SELF.fetch(`${ORIGIN}/api/sessions/settle-1/settle`, {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
    });

    expect(crossSite.status).toBe(403);

    const missing = await SELF.fetch(`${ORIGIN}/api/sessions/missing-session/settle`, {
      method: "POST",
    });

    expect(missing.status).toBe(404);
    list.socket.close();
  });
});
