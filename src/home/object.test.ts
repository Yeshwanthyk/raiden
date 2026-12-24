import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { seedCheckout } from "../../tools/sandbox/seed.ts";
import { decodeListFrame } from "../protocol/client.ts";
import { BoxRow } from "../protocol/box.ts";
import { ListFrame } from "../protocol/home.ts";
import type { Listing, Refused, Row, ScanAnswer } from "../protocol/home.ts";
import { DEFAULT_MODEL } from "../providers/contract.ts";
import { Event, Ui } from "../session/state.ts";
import { captainName } from "../protocol/list.ts";
import { digest, LIST_READ_ONLY, OWNER, respell, writeActivity } from "./object.ts";

const ORIGIN = "https://raiden.test";

const home = () => env.Home.getByName(OWNER);

const create = (id: string, repo: string, key: string | undefined, text = "Fix the flaky test") =>
  SELF.fetch(`${ORIGIN}/api/sessions`, {
    method: "POST",
    headers: key === undefined ? {} : { "idempotency-key": key },
    body: JSON.stringify({ id, repo, text }),
  });

const place = (
  id: string,
  placed: {
    readonly kind?: string;
    readonly title?: string;
    readonly parent?: string | null;
    readonly repo?: string;
  },
  key = `place-${id}`,
) =>
  SELF.fetch(`${ORIGIN}/api/sessions`, {
    method: "POST",
    headers: { "idempotency-key": key },
    body: JSON.stringify({ id, repo: "acme/raiden", text: "Ship the crew", ...placed }),
  });

const spawn = (parent: string, id: string, kind?: "session" | "subagent", key = `spawn-${id}`) =>
  home().spawnChild(parent, id, key, `Title ${id}`, `Do ${id}`, kind);

const metaOf = (id: string) =>
  runInDurableObject(env.Session.getByName(id), (_, state) =>
    state.storage.sql.exec("SELECT parent, kind FROM meta").toArray(),
  );

const listing = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions`);

  const body: Listing = await response.json();

  return body;
};

const patchIdentity = (id: string, body: { title?: string; avatar?: string | null }) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${id}`, { method: "PATCH", body: JSON.stringify(body) });

const refusal = async (response: Response) => {
  const body: Refused = await response.json();

  return body.error._tag;
};

const rowIn = async (id: string) => (await listing()).sessions.find((row) => row.id === id);

const seed = (id: string, stub = home()) =>
  runInDurableObject(stub, (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, 'acme/seeded', 'Seeded', NULL, 0, ?, 0)",
      id,
      JSON.stringify(Ui.cases.new.make({})),
    );
  });

const finished = async (...ids: ReadonlyArray<string>) => {
  for (const id of ids) {
    await home().publish(id, { rev: 800, ui: Ui.cases.ready.make({}) });
  }
};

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

  const nextBox = (match: (box: BoxRow) => boolean) => {
    const pending = Promise.withResolvers<BoxRow>();

    const wake = (frame: ListFrame) => {
      if (ListFrame.guards.box(frame) && match(frame.box)) {
        waiting.delete(wake);
        pending.resolve(frame.box);
      }
    };

    waiting.add(wake);

    return pending.promise;
  };

  const removed = (id: string) => {
    const hit = (frame: ListFrame) => ListFrame.guards.removed(frame) && frame.id === id;

    return new Promise<string>((resolve) => {
      if (seen.some(hit)) {
        resolve(id);

        return;
      }

      const wake = (frame: ListFrame) => {
        if (hit(frame)) {
          waiting.delete(wake);
          resolve(id);
        }
      };

      waiting.add(wake);
    });
  };

  return { socket, closed, row, nextBox, removed };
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
      resting: false,
    });
    await home().publish("stale-1", { rev: 2, ui: running });
    await home().publish("stale-1", { rev: 3, ui: running });

    const row = await rowIn("stale-1");

    expect(row?.rev).toBe(3);
    expect(row?.ui).toStrictEqual(settled);
    expect(await home().publish("missing-1", { rev: 1, ui: settled })).toStrictEqual({
      known: false,
      titled: false,
      resting: false,
    });
  });

  it("preserves recorded spend across stale and UI-only publishes", async () => {
    await seed("spend-1");

    const ui = Ui.cases.settled.make({});

    const spend = { dollars: 0.25, tokens: 150, estimated: true };

    expect((await rowIn("spend-1"))?.spend).toBeNull();
    await home().publish("spend-1", { rev: 3, ui }, undefined, spend);
    await home().publish("spend-1", { rev: 2, ui }, undefined, { ...spend, dollars: 0 });
    await home().publish("spend-1", { rev: 4, ui });

    expect((await rowIn("spend-1"))?.spend).toEqual(spend);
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

  it("broadcasts a rename that survives a late auto-title", async () => {
    await seed("renamed");
    const list = await listen();

    expect((await patchIdentity("renamed", { title: "My name", avatar: "owl" })).status).toBe(200);
    expect(await list.row((row) => row.id === "renamed")).toMatchObject({
      title: "My name",
      avatar: "owl",
    });
    expect(await home().title("renamed", "Late auto-title")).toBe(false);
    expect(await rowIn("renamed")).toMatchObject({ title: "My name" });
    list.socket.close();
  });

  it("refuses an avatar outside the portrait catalog", async () => {
    await seed("invalid-avatar");

    expect((await patchIdentity("invalid-avatar", { avatar: "unknown" })).status).toBe(400);
    expect(await rowIn("invalid-avatar")).toMatchObject({ avatar: null });
  });

  it("keeps retired Capy sessions visible as Amber and rejects new Capy picks", async () => {
    await seed("retired-portrait");
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("UPDATE sessions SET avatar = 'capy' WHERE id = 'retired-portrait'");
    });

    expect(await rowIn("retired-portrait")).toMatchObject({ avatar: "amber" });
    expect((await patchIdentity("retired-portrait", { avatar: "capy" })).status).toBe(400);
    expect((await patchIdentity("retired-portrait", { avatar: "mecha" })).status).toBe(200);
    expect(await rowIn("retired-portrait")).toMatchObject({ avatar: "mecha" });
  });

  it("round-trips model preferences and refuses an unknown model", async () => {
    const url = `${ORIGIN}/api/preferences`;
    const put = (body: string) => SELF.fetch(url, { method: "PUT", body });

    const prefs = {
      captain: { provider: "claude", model: "claude-fable-5-2", effort: "max" },
      thread: { provider: "anthropic", model: "claude-sonnet-5-5" },
    };

    expect((await put(JSON.stringify(prefs))).status).toBe(200);
    const configured = { ...prefs, subagent: prefs.captain };

    expect((await put(JSON.stringify(configured))).status).toBe(200);
    expect(await (await SELF.fetch(url)).json()).toStrictEqual(configured);
    expect(await home().subagentDefault()).toBeUndefined();
    const available = { provider: DEFAULT_MODEL.provider, model: DEFAULT_MODEL.id };

    expect((await put(JSON.stringify({ ...prefs, subagent: available }))).status).toBe(200);
    expect(await home().subagentDefault()).toStrictEqual(available);
    expect((await put(JSON.stringify({ ...prefs, subagent: {} }))).status).toBe(400);
    expect((await put(JSON.stringify(prefs))).status).toBe(200);
    expect(
      (await put(JSON.stringify({ ...prefs, thread: { ...prefs.thread, model: "unknown" } })))
        .status,
    ).toBe(400);
    expect(
      (
        await put(
          JSON.stringify({
            ...prefs,
            captain: { provider: "opencode-go", model: "kimi-k3", effort: "low" },
          }),
        )
      ).status,
    ).toBe(400);
    expect(await (await SELF.fetch(url)).json()).toStrictEqual(prefs);
  });

  it("updates only the owning Captain on a milestone, not a replay or tool transition", async () => {
    const captain = "activity-lead";
    const thread = "activity-thread";
    await place(captain, { kind: "captain", title: "Lead" });
    await place("activity-other", { kind: "captain" });
    await spawn(captain, thread, "session");
    await spawn(thread, "activity-worker", "subagent");
    const worker = "activity-worker";
    const running = Ui.cases.running_turn.make({});
    const settled = Ui.cases.settled.make({});
    await home().publish(captain, {
      rev: 89,
      ui: Ui.cases.pr_open.make({ number: 70, merged: true }),
    });
    await home().publish(thread, { rev: 90, ui: running });
    await home().publish(worker, { rev: 90, ui: running });
    expect((await rowIn(captain))?.activity).toBe("Working on Title activity-thread");
    await home().publish(thread, { rev: 91, ui: Ui.cases.pr_open.make({ number: 1 }) });
    await home().publish(thread, { rev: 89, ui: running });
    expect(await rowIn(captain)).toMatchObject({
      title: "Lead",
      activity: "Working on Title activity-worker",
    });
    await home().publish(worker, { rev: 91, ui: settled }, "Private transcript");
    expect((await rowIn(captain))?.activity).toBeNull();
    expect((await rowIn("activity-other"))?.activity ?? "").not.toContain("activity-worker");
    expect((await rowIn(thread))?.activity).toBeNull();
  });

  it("rejects a late wording even after the same milestone recurs", async () => {
    const id = "activity-aba";
    await place(id, { kind: "captain" });

    const post = (rev: number, title: string) =>
      home().track(id, `call-${rev}`, { key: "ship", rev, title });

    await home().publish(id, { rev: 99, ui: Ui.cases.running_turn.make({}) });
    await post(1, "Map the route");

    const generation = await runInDurableObject(
      home(),
      (_, state) =>
        state.storage.sql
          .exec<{ generation: number }>("SELECT generation FROM activity_clock WHERE id = ?", id)
          .one().generation,
    );

    await home().track(id, "note-only", {
      key: "ship",
      rev: 2,
      title: "Map the route",
      note: "Private notes",
    });
    expect(
      await runInDurableObject(
        home(),
        (_, state) =>
          state.storage.sql
            .exec<{ generation: number }>("SELECT generation FROM activity_clock WHERE id = ?", id)
            .one().generation,
      ),
    ).toBe(generation);
    await post(3, "Set sail");
    await post(4, "Map the route");
    expect(
      await runInDurableObject(home(), (_, state) =>
        writeActivity(state.storage.sql, id, generation, "Obsolete wording"),
      ),
    ).toBe(false);
    expect((await rowIn(id))?.activity).toBe("Map the route");
  });

  it("keeps the first settled Captain summary separate from the title", async () => {
    await place("captain-summary", { kind: "captain", title: "My Captain" });
    const id = "captain-summary";
    const settled = Ui.cases.settled.make({});

    expect(await rowIn(id)).toMatchObject({ title: "My Captain", summary: null });
    await home().publish(id, { rev: 50, ui: Ui.cases.running_turn.make({}) }, "Not settled");
    expect(await rowIn(id)).toMatchObject({ summary: null });
    await home().publish(id, { rev: 51, ui: settled }, "First settled reply");
    await home().publish(id, { rev: 52, ui: settled }, "Later reply");
    expect(await rowIn(id)).toMatchObject({ title: "My Captain", summary: "First settled reply" });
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

    const retry = async () => {
      await runInDurableObject(session, (_, state) => {
        state.storage.sql.exec("UPDATE cf_agents_jobs SET time = 0 WHERE id = 'publish'");
      });
      expect(await runDurableObjectAlarm(session)).toBe(true);
    };

    await retry();
    expect((await due())[0]).toBeGreaterThan(0);

    const list = await listen();

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("ALTER TABLE sessions_held RENAME TO sessions");
    });
    await retry();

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

  it("keeps a Claude setup token in the vault, hands it only to modelKey, and drops it", async () => {
    const token = "sk-ant-oat01-vault-target";

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('claude', ?, 0)",
        token,
      );
    });

    const listed = await SELF.fetch(`${ORIGIN}/api/models`);

    const text = await listed.text();

    expect(text).toContain('"claude":"active"');
    expect(text).not.toContain("sk-ant-oat");
    expect(await home().modelKey("claude")).toBe(token);

    const scanned = await SELF.fetch(`${ORIGIN}/api/dev/secrets-scan`, {
      method: "POST",
      body: JSON.stringify({ sources: { models: text, leaked: `token=${token}` } }),
    });

    const answered: ScanAnswer = await scanned.json();

    expect(answered.found).toStrictEqual(["leaked"]);

    const dropped = await SELF.fetch(`${ORIGIN}/api/models/keys/claude`, { method: "DELETE" });

    expect(dropped.status).toBe(200);
    expect(await home().modelKey("claude")).toBeNull();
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

    const misfit = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "idempotency-key": "model-key-misfit" },
      body: JSON.stringify({
        id: "model-misfit",
        repo: "acme/web",
        text: "Hello",
        model: { provider: "cloudflare", model: "@cf/qwen/qwen3.8-27b", effort: "max" },
      }),
    });

    expect(misfit.status).toBe(400);
    expect(await misfit.json()).toStrictEqual({
      error: "cloudflare/@cf/qwen/qwen3.8-27b has no effort max; it takes low, medium, xhigh.",
    });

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
        model: { provider: "cloudflare", model: "@cf/zai-org/glm-5.3", effort: "max" },
      }),
    });

    expect(conflict.status).toBe(409);
    expect(await refusal(conflict)).toBe("Conflict");
  });

  it("settles and unsettles a session, broadcasts it, and auto-unsettles on active publish", async () => {
    await seed("settle-1");
    await home().publish("settle-1", { rev: 1, ui: Ui.cases.ready.make({}) });

    const list = await listen();

    const settled = await SELF.fetch(`${ORIGIN}/api/sessions/settle-1/settle`, {
      method: "POST",
    });

    expect(settled.status).toBe(200);
    expect((await rowIn("settle-1"))?.settled).toBe(true);
    expect((await list.row((row) => row.id === "settle-1" && row.settled === true)).settled).toBe(
      true,
    );

    await home().publish("settle-1", { rev: 2, ui: Ui.cases.running_turn.make({}) });
    expect((await rowIn("settle-1"))?.settled).toBe(false);

    const busy = await SELF.fetch(`${ORIGIN}/api/sessions/settle-1/settle`, { method: "POST" });

    expect(busy.status).toBe(409);
    expect(await refusal(busy)).toBe("Busy");
    expect((await rowIn("settle-1"))?.settled).toBe(false);

    await home().publish("settle-1", { rev: 3, ui: Ui.cases.ready.make({}) });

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

describe("resting a settled crew", () => {
  it("rests every row below a settled Captain, and none below an open one", async () => {
    await place("cap-rest", { kind: "captain" });
    await spawn("cap-rest", "rest-thread", "session");
    await spawn("rest-thread", "rest-worker", "subagent");
    await finished("cap-rest", "rest-thread", "rest-worker");

    const resting = async () =>
      Promise.all(["cap-rest", "rest-thread", "rest-worker"].map(async (id) => home().resting(id)));

    expect(await resting()).toEqual([false, false, false]);
    await SELF.fetch(`${ORIGIN}/api/sessions/cap-rest/settle`, { method: "POST" });
    expect(await resting()).toEqual([true, true, true]);
    await SELF.fetch(`${ORIGIN}/api/sessions/cap-rest/unsettle`, { method: "POST" });
    expect(await resting()).toEqual([false, false, false]);
    await SELF.fetch(`${ORIGIN}/api/sessions/rest-thread/settle`, { method: "POST" });
    expect(await resting()).toEqual([false, true, true]);
    expect(await home().resting("missing-rest")).toBe(false);
  });

  it("opens a row and every settled row above it when its preview starts", async () => {
    await place("cap-wake", { kind: "captain" });
    await spawn("cap-wake", "wake-thread", "session");
    await spawn("cap-wake", "wake-other", "session");
    await finished("cap-wake", "wake-thread", "wake-other");

    await SELF.fetch(`${ORIGIN}/api/sessions/wake-thread/settle`, { method: "POST" });
    await SELF.fetch(`${ORIGIN}/api/sessions/wake-other/settle`, { method: "POST" });
    await SELF.fetch(`${ORIGIN}/api/sessions/cap-wake/settle`, { method: "POST" });
    await home().wake("wake-thread");

    expect(await home().resting("wake-thread")).toBe(false);
    expect(await home().resting("cap-wake")).toBe(false);
    expect(await home().resting("wake-other")).toBe(true);
    await home().wake("missing-wake");
  });

  it("lets a Captain settle and unsettle everything below it, and nothing else", async () => {
    await place("cap-crew", { kind: "captain" });
    await place("cap-else", { kind: "captain" });
    await spawn("cap-crew", "crew-thread", "session");
    await spawn("crew-thread", "crew-worker", "subagent");
    await spawn("cap-else", "else-thread", "session");

    const ids = async (id: string) => (await home().crew(id)).map((row) => row.id).toSorted();

    const ends = async (id: string, rev: number) =>
      home().publish(id, { rev, ui: Ui.cases.settled.make({}) });

    expect(await ids("cap-crew")).toEqual(["crew-thread", "crew-worker"]);
    expect(await ids("crew-thread")).toEqual(["crew-worker"]);
    expect(await ids("crew-worker")).toEqual([]);

    await ends("crew-thread", 900);
    await home().publish("crew-worker", { rev: 900, ui: Ui.cases.running_turn.make({}) });

    expect(await home().settleCrew("cap-crew", "crew-thread", true)).toEqual({
      ok: false,
      detail:
        "Not settled: crew-worker is still working, so wait for its report or stop it with subagent_cancel.",
    });

    await home().publish("crew-worker", {
      rev: 901,
      ui: Ui.cases.waiting.make({ question: "Which?", options: [{ label: "A" }, { label: "B" }] }),
    });

    expect((await home().settleCrew("cap-crew", "crew-worker", true)).detail).toContain(
      "waiting for the owner's answer",
    );

    await ends("crew-worker", 902);

    expect((await home().settleCrew("cap-else", "crew-worker", true)).ok).toBe(false);
    expect((await home().settleCrew("crew-worker", "crew-thread", true)).ok).toBe(false);
    expect((await home().settleCrew("cap-crew", "cap-crew", true)).ok).toBe(false);
    expect(await home().resting("crew-worker")).toBe(false);

    expect((await home().settleCrew("cap-crew", "crew-worker", true)).ok).toBe(true);
    expect((await home().settleCrew("cap-crew", "crew-thread", true)).ok).toBe(true);
    expect((await rowIn("crew-worker"))?.settled).toBe(true);
    expect((await rowIn("crew-thread"))?.settled).toBe(true);

    expect((await home().settleCrew("cap-crew", "crew-worker", false)).ok).toBe(true);
    expect(await home().resting("crew-worker")).toBe(false);
    expect((await rowIn("crew-thread"))?.settled).toBe(false);
  });

  it("answers a turn that ends in a settled crew with rest, and a turn that starts with none", async () => {
    await place("cap-late", { kind: "captain" });
    await spawn("cap-late", "late-thread", "session");
    await finished("cap-late", "late-thread");
    await SELF.fetch(`${ORIGIN}/api/sessions/cap-late/settle`, { method: "POST" });

    expect(
      await home().publish("late-thread", { rev: 900, ui: Ui.cases.settled.make({}) }),
    ).toMatchObject({ resting: true });
    expect(
      await home().publish("cap-late", { rev: 901, ui: Ui.cases.running_turn.make({}) }),
    ).toMatchObject({ resting: false });
  });
});

describe("Captain, Thread and Subagent tiers", () => {
  it("names a captain after its repo", () => {
    expect(captainName("acme/raiden")).toBe("Raiden");
    expect(captainName("acme/my-app_v2.web")).toBe("My App V2 Web");
    expect(captainName("acme/---")).toBe("---");
    expect(captainName(`acme/${"a".repeat(100)}`)).toHaveLength(80);
  });

  it("gives a captain a proper name by default and keeps it against a generated title", async () => {
    expect((await place("cap-name", { kind: "captain" })).status).toBe(202);
    expect(await rowIn("cap-name")).toMatchObject({
      kind: "captain",
      parent: null,
      title: "Raiden",
    });
    expect(await home().title("cap-name", "Ready.")).toBe(false);
    expect((await rowIn("cap-name"))?.title).toBe("Raiden");
  });

  it("uses an explicit title for a captain or a thread and dedupes on it", async () => {
    expect((await place("cap-title", { kind: "captain", title: "Flight Deck" })).status).toBe(202);
    expect((await rowIn("cap-title"))?.title).toBe("Flight Deck");

    expect((await place("thread-title", { title: "Own auth" })).status).toBe(202);
    expect(await rowIn("thread-title")).toMatchObject({ kind: "session", title: "Own auth" });

    const again = await place("cap-title", { kind: "captain", title: "Flight Deck" });

    expect(await again.json()).toStrictEqual({ id: "cap-title", accepted: false });

    const other = await place("cap-title", { kind: "captain", title: "Other" });

    expect(other.status).toBe(409);
    expect(await refusal(other)).toBe("Conflict");
  });

  it("refuses an empty, untrimmed or long title", async () => {
    for (const title of ["", " padded ", "a".repeat(81)]) {
      const refused = await place("bad-title", { kind: "captain", title }, crypto.randomUUID());

      expect(refused.status).toBe(400);
      expect(await refusal(refused)).toBe("BadBody");
    }

    expect(await rowIn("bad-title")).toBeUndefined();
  });

  it("creates a thread under a captain once and stores its tier in the Session", async () => {
    await place("cap-create", { kind: "captain" });

    const first = await place("thread-create", { parent: "cap-create" });

    expect(await first.json()).toStrictEqual({ id: "thread-create", accepted: true });
    expect(await rowIn("thread-create")).toMatchObject({ kind: "session", parent: "cap-create" });
    expect(await metaOf("thread-create")).toStrictEqual([
      { parent: "cap-create", kind: "session" },
    ]);
    expect(await metaOf("cap-create")).toStrictEqual([{ parent: null, kind: "captain" }]);

    const again = await place("thread-create", { parent: "cap-create" });

    expect(await again.json()).toStrictEqual({ id: "thread-create", accepted: false });

    const moved = await place("thread-create", {});

    expect(moved.status).toBe(409);
    expect(await refusal(moved)).toBe("Conflict");
  });

  it("reads an explicit null parent as a standalone thread", async () => {
    const first = await place("thread-null", { parent: null });

    expect(await first.json()).toStrictEqual({ id: "thread-null", accepted: true });
    expect(await rowIn("thread-null")).toMatchObject({ kind: "session", parent: null });

    const again = await place("thread-null", {});

    expect(await again.json()).toStrictEqual({ id: "thread-null", accepted: false });
  });

  it("refuses a parent that is missing, deleted or no captain, and a captain with a parent", async () => {
    await place("cap-parent", { kind: "captain" });
    await place("cap-gone", { kind: "captain" });
    await place("thread-parent", {});
    await home().publish("cap-gone", { rev: 10_000, ui: Ui.cases.deleted.make({}) });

    for (const [id, placed] of [
      ["orphan-missing", { parent: "nobody" }],
      ["orphan-deleted", { parent: "cap-gone" }],
      ["orphan-thread", { parent: "thread-parent" }],
      ["orphan-self", { parent: "orphan-self" }],
      ["orphan-captain", { kind: "captain", parent: "cap-parent" }],
    ] as const) {
      const refused = await place(id, placed);

      expect(refused.status).toBe(400);
      expect(await refusal(refused)).toBe("BadBody");
      expect(await rowIn(id)).toBeUndefined();
    }
  });

  it("spawns a thread from a captain and subagents from both", async () => {
    await place("cap-deep", { kind: "captain" });

    expect(await spawn("cap-deep", "deep-thread", "session")).toStrictEqual({
      ok: true,
      id: "deep-thread",
      accepted: true,
    });
    expect(await spawn("cap-deep", "deep-scout", "subagent")).toMatchObject({ ok: true });
    expect(await spawn("deep-thread", "deep-worker", "subagent")).toMatchObject({ ok: true });

    expect(await rowIn("deep-thread")).toMatchObject({
      kind: "session",
      parent: "cap-deep",
      title: "Title deep-thread",
    });
    expect(await rowIn("deep-scout")).toMatchObject({ kind: "subagent", parent: "cap-deep" });
    expect(await rowIn("deep-worker")).toMatchObject({ kind: "subagent", parent: "deep-thread" });
    expect(await metaOf("deep-thread")).toStrictEqual([{ parent: "cap-deep", kind: "session" }]);
    expect(await metaOf("deep-worker")).toStrictEqual([
      { parent: "deep-thread", kind: "subagent" },
    ]);
  });

  it("spawns a subagent from a standalone thread when no kind is given", async () => {
    await place("solo-thread", {});

    expect(await spawn("solo-thread", "solo-worker")).toMatchObject({ ok: true });
    expect(await rowIn("solo-worker")).toMatchObject({ kind: "subagent", parent: "solo-thread" });
  });

  it("refuses any spawn from a subagent and leaves no row", async () => {
    await place("cap-leaf", { kind: "captain" });
    await spawn("cap-leaf", "leaf-scout", "subagent");
    await spawn("cap-leaf", "leaf-thread", "session");
    await spawn("leaf-thread", "leaf-worker", "subagent");

    for (const parent of ["leaf-scout", "leaf-worker"]) {
      for (const kind of ["session", "subagent"] as const) {
        expect(await spawn(parent, `${parent}-${kind}`, kind)).toStrictEqual({
          ok: false,
          reason: "Subagents cannot spawn further children.",
        });
        expect(await rowIn(`${parent}-${kind}`)).toBeUndefined();
      }
    }
  });

  it("drops cached crew access when membership changes", async () => {
    await place("cap-before", { kind: "captain" });
    await place("cap-after", { kind: "captain" });
    await spawn("cap-before", "changing-child", "session");

    await runInDurableObject(home(), (instance, state) => {
      expect(instance.crew("cap-before")).toMatchObject([{ id: "changing-child" }]);
      expect(instance.crew("cap-after")).toEqual([]);
      expect(instance.crewMeta("cap-before", "changing-child")?.id).toBe("changing-child");
      state.storage.sql.exec(
        "UPDATE sessions SET parent = 'cap-after' WHERE id = 'changing-child'",
      );
      expect(instance.crewMeta("cap-before", "changing-child")).toBeNull();
      expect(instance.crewMeta("cap-after", "changing-child")?.id).toBe("changing-child");
      expect(instance.crew("cap-before")).toEqual([]);
      expect(instance.crew("cap-after")).toMatchObject([{ id: "changing-child" }]);
    });
  });

  it("only probes the model when enabled and shares the result before allocation", async () => {
    await place("cap-denied", { kind: "captain" });
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('opencode-go', 'go-disabled', 0)",
      );
    });

    const results = await Promise.all(
      ["first", "next"].map(async (id) =>
        home().spawnChild("cap-denied", id, "spawn:" + id, id, "Work", "session", {
          provider: "opencode-go",
          model: "deepseek-v4-pro",
        }),
      ),
    );

    if (!("RAIDEN_PROBE_GO" in env && env.RAIDEN_PROBE_GO === "1")) {
      for (const result of results) {
        expect(result.ok).toBe(true);
        expect(result).not.toHaveProperty("probe");
      }

      return;
    }

    expect(
      results.filter((result) => "probe" in result && result.probe !== undefined),
    ).toHaveLength(1);

    for (const result of results) {
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringContaining("confirm access"),
      });
    }

    expect(await home().crew("cap-denied")).toEqual([]);

    const changed = await SELF.fetch(`${ORIGIN}/api/models/keys/opencode-go`, {
      method: "PUT",
      body: JSON.stringify({ key: "go-enabled" }),
    });

    expect(changed.status).toBe(200);
    await changed.text();

    const start = (id: string) =>
      home().spawnChild("cap-denied", id, "spawn:" + id, id, "Work", "session", {
        provider: "opencode-go",
        model: "deepseek-v4-pro",
      });

    expect(await start("granted")).toMatchObject({ ok: true, probe: { totalTokens: 9 } });
    expect(await start("same-key")).toMatchObject({ ok: true });
    expect(await start("warm")).not.toHaveProperty("probe");
  });

  it("directs repeat work to the original Thread and replays only its own request", async () => {
    await place("cap-reuse", { kind: "captain" });

    const request = (id: string) =>
      home().spawnChild("cap-reuse", id, "spawn:" + id, "Prices", "Work", "session", undefined, {
        assignment: { objective: "Work", originals: [] },
        text: "Work",
        files: [],
      });

    expect(await request("prices-one")).toMatchObject({ ok: true });
    expect(await request("prices-one")).toMatchObject({ ok: true, accepted: false });
    expect(await request("prices-two")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("prices-one"),
    });
    expect(await home().crew("cap-reuse")).toMatchObject([{ id: "prices-one" }]);
  });

  it("refuses a child on a model whose provider isn't signed in, and creates no row", async () => {
    await place("cap-locked", { kind: "captain" });

    const refused = await home().spawnChild(
      "cap-locked",
      "locked-child",
      "spawn-locked-child",
      "Locked",
      "Go",
      "session",
      { provider: "chatgpt", model: "gpt-6.2-sol" },
    );

    expect(refused).toMatchObject({
      ok: false,
      reason: "ChatGPT isn't signed in. Add it in Settings first.",
    });
    expect(await rowIn("locked-child")).toBeUndefined();
  });

  it("refuses a thread from a thread, standalone or captain-owned", async () => {
    await place("cap-flat", { kind: "captain" });
    await spawn("cap-flat", "flat-owned", "session");
    await place("flat-solo", {});

    for (const parent of ["flat-owned", "flat-solo"]) {
      expect(await spawn(parent, `${parent}-child`, "session")).toStrictEqual({
        ok: false,
        reason: "Only a Captain can spawn a Thread.",
      });
      expect(await rowIn(`${parent}-child`)).toBeUndefined();
    }
  });

  it("refuses a spawn under a thread whose own parent is no captain", async () => {
    await place("skew-root", {});
    await seed("skew-thread");
    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec("UPDATE sessions SET parent = 'skew-root' WHERE id = 'skew-thread'");
    });

    expect(await spawn("skew-thread", "skew-worker", "subagent")).toMatchObject({ ok: false });
    expect(await rowIn("skew-worker")).toBeUndefined();
  });

  it("answers a repeated spawn once and refuses the same id as another kind", async () => {
    await place("cap-retry", { kind: "captain" });
    await spawn("cap-retry", "retry-thread", "session");

    expect(await spawn("cap-retry", "retry-thread", "session")).toStrictEqual({
      ok: true,
      id: "retry-thread",
      accepted: false,
    });
    expect(await spawn("cap-retry", "retry-thread", "subagent")).toStrictEqual({
      ok: false,
      reason: "Conflicting child id or key.",
    });
    expect(await rowIn("retry-thread")).toMatchObject({ kind: "session" });
  });
});

const boxOf = Schema.decodeUnknownOption(BoxRow);

const boxesOf = Schema.decodeUnknownOption(Schema.Struct({ boxes: Schema.Array(BoxRow) }));

const postBox = async (repo: string, name: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/boxes`, {
    method: "POST",
    body: JSON.stringify({ repo, name }),
  });

  return { status: response.status, body: await response.json() };
};

const madeBox = async (repo: string, name: string) => {
  const made = await postBox(repo, name);

  expect(made.status).toBe(201);

  return Option.getOrThrow(boxOf(made.body));
};

const patchBox = async (
  id: string,
  body: { readonly guide?: string; readonly projects?: ReadonlyArray<string> },
  stub = home(),
) => {
  const response = await stub.fetch(`${ORIGIN}/api/boxes/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });

  return { status: response.status, body: await response.json() };
};

const boxesIn = async (stub = home()) => {
  const response = await stub.fetch(`${ORIGIN}/api/boxes`);

  return Option.getOrThrow(boxesOf(await response.json())).boxes;
};

const sharesOf = (id: string) =>
  runInDurableObject(home(), (_, state) =>
    state.storage.sql.exec("SELECT repo FROM box_projects WHERE box_id = ?", id).toArray(),
  );

describe("shared Boxes", () => {
  it("refuses a create whose name clashes with a Box shared into the project", async () => {
    const box = await madeBox("acme/clash-a", "mistakes");

    expect((await patchBox(box.id, { projects: ["acme/clash-b"] })).status).toBe(200);
    expect(await postBox("acme/clash-b", "mistakes")).toStrictEqual({
      status: 409,
      body: { error: 'A Box named "mistakes" is already visible in acme/clash-b.' },
    });
    expect(await postBox("acme/clash-a", "mistakes")).toStrictEqual({
      status: 409,
      body: { error: 'A Box named "mistakes" is already visible in acme/clash-a.' },
    });

    expect((await patchBox(box.id, { projects: [] })).status).toBe(200);
    expect((await postBox("acme/clash-b", "mistakes")).status).toBe(201);
  });

  it("refuses a share whose name clashes with an owned or shared Box, and changes nothing", async () => {
    const box = await madeBox("acme/share-a", "mistakes");

    const owned = await madeBox("acme/share-b", "mistakes");

    const other = await madeBox("acme/share-c", "mistakes");

    expect((await patchBox(box.id, { projects: ["acme/share-d"] })).status).toBe(200);

    expect(
      await patchBox(box.id, { guide: "New.", projects: ["acme/share-e", "acme/share-b"] }),
    ).toStrictEqual({
      status: 409,
      body: { error: 'A Box named "mistakes" is already visible in acme/share-b.' },
    });
    expect(await patchBox(other.id, { projects: ["acme/share-d"] })).toStrictEqual({
      status: 409,
      body: { error: 'A Box named "mistakes" is already visible in acme/share-d.' },
    });

    const held = (await boxesIn()).find((each) => each.id === box.id);

    expect(held).toMatchObject({ guide: "", projects: ["acme/share-d"] });
    expect(await home().boxByRef("acme/share-b", "mistakes")).toMatchObject({ id: owned.id });
    expect(await home().boxById(owned.id)).toMatchObject({ id: owned.id, name: "mistakes" });
    expect(await home().boxById("box_unknown")).toBeUndefined();
    expect((await patchBox(box.id, { projects: ["acme/share-d", "acme/share-e"] })).status).toBe(
      200,
    );
  });

  it("refuses a share that would let a Box's name stand for another Box's id", async () => {
    const box = await madeBox("acme/alias-a", "tracker");

    const alias = await madeBox("acme/alias-b", box.id);

    const refused = (repo: string) => ({
      status: 409,
      body: { error: `Box name "${box.id}" matches another Box's id in ${repo}.` },
    });

    expect(await patchBox(box.id, { projects: ["acme/alias-b"] })).toStrictEqual(
      refused("acme/alias-b"),
    );
    expect(await patchBox(alias.id, { projects: ["acme/alias-a"] })).toStrictEqual(
      refused("acme/alias-a"),
    );
    expect(await postBox("acme/alias-a", box.id)).toStrictEqual(refused("acme/alias-a"));
    expect(await home().boxByRef("acme/alias-b", box.id)).toMatchObject({ id: alias.id });
  });

  it("sends guide and projects to open tabs and lists them", async () => {
    const box = await madeBox("acme/live-a", "board");

    const list = await listen();

    const next = list.nextBox((found) => found.id === box.id);

    await patchBox(box.id, { guide: "One card per task.", projects: ["acme/live-b"] });

    const changed = { guide: "One card per task.", projects: ["acme/live-b"] };

    expect(await next).toMatchObject(changed);
    expect((await listing()).boxes?.find((each) => each.id === box.id)).toMatchObject(changed);
    list.socket.close();
  });

  it("drops a deleted Box's shares", async () => {
    const box = await madeBox("acme/drop-a", "board");

    await patchBox(box.id, { projects: ["acme/drop-b"] });
    expect(await sharesOf(box.id)).toStrictEqual([{ repo: "acme/drop-b" }]);

    const gone = await SELF.fetch(`${ORIGIN}/api/boxes/${box.id}`, { method: "DELETE" });

    expect(await gone.json()).toStrictEqual({ deleted: true });
    expect(await sharesOf(box.id)).toStrictEqual([]);
    expect(await home().boxesForRepo("acme/drop-b")).toStrictEqual([]);
    expect((await patchBox(box.id, { projects: [] })).status).toBe(404);
  });

  it("is one project however the repo's name is typed", async () => {
    const box = await madeBox("Acme/Case-One", "board");

    const other = await madeBox("acme/case-two", "notes");

    expect((await place("case-typed", { repo: "acme/case-one" })).status).toBe(202);
    expect(await rowIn("case-typed")).toMatchObject({ repo: "Acme/Case-One" });
    expect((await place("case-typed", { repo: "acme/case-one" })).status).toBe(202);

    expect(await home().boxesForRepo("acme/case-one")).toMatchObject([{ id: box.id }]);
    expect(await home().boxByRef("ACME/CASE-ONE", "board")).toMatchObject({ id: box.id });
    expect((await postBox("acme/case-one", "board")).status).toBe(409);

    expect(
      (await patchBox(other.id, { projects: ["acme/CASE-one", "ACME/case-one", "ACME/case-two"] }))
        .status,
    ).toBe(200);
    expect(await sharesOf(other.id)).toStrictEqual([{ repo: "Acme/Case-One" }]);

    const { projects } = await listing();

    expect(projects.filter((repo) => repo.toLowerCase() === "acme/case-one")).toStrictEqual([
      "Acme/Case-One",
    ]);
  });
});

const STATES = [
  Ui.cases.new.make({}),
  Ui.cases.cloning.make({}),
  Ui.cases.ready.make({ screening: "pending" }),
  Ui.cases.ready.make({}),
  Ui.cases.running_turn.make({}),
  Ui.cases.running_command.make({ command: "npm test" }),
  Ui.cases.settled.make({}),
  Ui.cases.waiting.make({ question: "Which?", options: [{ label: "A" }, { label: "B" }] }),
  Ui.cases.shipping.make({}),
  Ui.cases.pr_open.make({ number: 7 }),
  Ui.cases.pulled.make({ machine: "laptop" }),
  Ui.cases.resuming.make({}),
  Ui.cases.error.make({ cause: "run", detail: "boom" }),
  Ui.cases.deleted.make({}),
] as const;

const BUSY = new Set(["new", "cloning", "running_turn", "running_command", "shipping", "resuming"]);

const node = (index: number) => `crew-node-${index}`;

const tree = fc.integer({ min: 2, max: 8 }).chain((size) =>
  fc.record({
    parents: fc.tuple(
      ...Array.from({ length: size - 1 }, (_, index) => fc.integer({ min: 0, max: index })),
    ),
    states: fc.array(fc.integer({ min: 0, max: STATES.length - 1 }), {
      minLength: size,
      maxLength: size,
    }),
    caller: fc.integer({ min: 0, max: size - 1 }),
    member: fc.integer({ min: 0, max: size - 1 }),
  }),
);

type Tree = typeof tree extends fc.Arbitrary<infer T> ? T : never;

const parentOf = ({ parents }: Tree, index: number) =>
  index === 0 ? undefined : parents[index - 1];

const ancestorsOf = (generated: Tree) => {
  const found: Array<ReadonlyArray<number>> = [];

  for (const index of generated.states.keys()) {
    const parent = parentOf(generated, index);

    found.push(parent === undefined ? [] : [parent, ...(found[parent] ?? [])]);
  }

  return found;
};

const below = (generated: Tree, top: number) =>
  ancestorsOf(generated).flatMap((ancestors, index) => (ancestors.includes(top) ? [index] : []));

const tagOf = (generated: Tree, index: number) =>
  STATES[generated.states[index] ?? 0]?._tag ?? "new";

const openOf = (generated: Tree, member: number) =>
  [member, ...below(generated, member)].filter((index) => {
    const tag = tagOf(generated, index);

    const ui = STATES[generated.states[index] ?? 0];

    return (
      tag === "waiting" ||
      BUSY.has(tag) ||
      (ui !== undefined && Ui.guards.ready(ui) && ui.screening !== undefined)
    );
  });

const plant = (sql: SqlStorage, generated: Tree) => {
  sql.exec("DELETE FROM sessions");

  for (const [index, pick] of generated.states.entries()) {
    const parent = parentOf(generated, index);

    sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind, settled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
      node(index),
      "acme/raiden",
      `Do ${node(index)}`,
      null,
      0,
      JSON.stringify(STATES[pick]),
      index,
      parent === undefined ? null : node(parent),
      index === 0 ? "captain" : "session",
    );
  }
};

const settledIn = (sql: SqlStorage) =>
  sql
    .exec("SELECT id FROM sessions WHERE settled = 1 ORDER BY id")
    .toArray()
    .map((row) => String(row["id"]));

const expectedOf = (generated: Tree) => {
  const { caller, member } = generated;

  if (!below(generated, caller).includes(member) || tagOf(generated, member) === "deleted") {
    return { kind: "outside" } as const;
  }

  const open = openOf(generated, member);

  return open.length > 0 ? ({ kind: "refused", open } as const) : ({ kind: "settled" } as const);
};

describe("settling a crew member", () => {
  it("refuses exactly when the member or anyone below it is working or waiting", async () => {
    await runInDurableObject(env.Home.getByName("crew-settle-property"), (home, state) => {
      const { sql } = state.storage;

      fc.assert(
        fc.property(tree, (generated) => {
          plant(sql, generated);

          const expected = expectedOf(generated);

          const result = home.settleCrew(node(generated.caller), node(generated.member), true);

          if (expected.kind === "settled") {
            expect(result.ok).toBe(true);
            expect(settledIn(sql)).toStrictEqual([node(generated.member)]);

            return;
          }

          expect(result.ok).toBe(false);
          expect(settledIn(sql)).toStrictEqual([]);

          if (expected.kind === "refused") {
            const named = generated.states
              .map((_, index) => index)
              .filter((index) => result.detail.includes(`${node(index)} `));

            expect(named).toStrictEqual(expected.open);
          }
        }),
        { numRuns: 400, seed: 1 },
      );
    });
  });

  it("settles exactly the safe targets in mixed, overlapping and repeated batches", async () => {
    await runInDurableObject(env.Home.getByName("batch-settle-property"), (home, state) => {
      const { sql } = state.storage;
      fc.assert(
        fc.property(tree, (generated) => {
          plant(sql, generated);
          const targets = [...generated.states.keys()];
          const ids = targets.map(node);

          const allowed = targets
            .flatMap((member) =>
              expectedOf({ ...generated, member }).kind === "settled" ? [node(member)] : [],
            )
            .toSorted();

          const caller = node(generated.caller);
          const result = home.settleCrew(caller, [...ids, node(generated.member)], true);
          expect(result.ok).toBe(false);
          expect(result.detail.split("\n")).toHaveLength(ids.length);
          expect(settledIn(sql)).toStrictEqual(allowed);
          const writes = () => sql.exec("SELECT total_changes() AS count").one()["count"];
          const before = writes();
          expect(home.settleCrew(caller, ids, true)).toStrictEqual(result);
          expect(writes()).toBe(before);
          home.settleCrew(caller, allowed, false);
          expect(settledIn(sql)).toStrictEqual([]);
        }),
        { numRuns: 100, seed: 24 },
      );
    });
  });

  it("reopens a settled Thread on fresh work or a pending decision below it, never on stale publishes", async () => {
    await runInDurableObject(env.Home.getByName("settle-wake-race"), (home, state) => {
      const idle = STATES.findIndex((ui) => Ui.guards.settled(ui));

      plant(state.storage.sql, {
        parents: [0, 1, 0],
        states: [idle, idle, idle, idle],
        caller: 0,
        member: 1,
      });

      let rev = 0;

      for (const ui of [
        Ui.cases.running_turn.make({}),
        Ui.cases.ready.make({ screening: "q" }),
        Ui.cases.waiting.make({ question: "Which?" }),
      ]) {
        expect(home.settleCrew(node(0), [node(1), node(3)], true).ok).toBe(true);
        expect(home.publish(node(2), { rev, ui }).resting).toBe(true);
        rev++;
        expect(home.publish(node(2), { rev, ui }).resting).toBe(false);
        expect(home.resting(node(1))).toBe(false);
        expect(home.resting(node(3))).toBe(true);
        expect(home.settleCrew(node(0), node(1), true).ok).toBe(false);
        rev++;
        home.publish(node(2), { rev, ui: Ui.cases.settled.make({}) });
      }
    });
  });

  it("refuses the owner's settle too while anything in it is working or waiting", async () => {
    await runInDurableObject(env.Home.getByName("owner-settle-property"), async (home, state) => {
      const { sql } = state.storage;

      await fc.assert(
        fc.asyncProperty(tree, async (generated) => {
          plant(sql, generated);

          const open = openOf(generated, generated.member);

          const response = await home.fetch(
            new Request(`${ORIGIN}/api/sessions/${node(generated.member)}/settle`, {
              method: "POST",
            }),
          );

          if (open.length === 0) {
            expect(response.status).toBe(200);
            await response.text();
            expect(settledIn(sql)).toStrictEqual([node(generated.member)]);

            return;
          }

          expect(response.status).toBe(409);

          const body: Refused = await response.json();

          const { _tag, message } = body.error;

          expect(_tag).toBe("Busy");

          expect(
            generated.states
              .map((_, index) => index)
              .filter((index) => message.includes(`${node(index)} is`)),
          ).toStrictEqual(open);
          expect(settledIn(sql)).toStrictEqual([]);
        }),
        { numRuns: 200, seed: 1 },
      );
    });
  });

  it("generates trees that reach every outcome", () => {
    const outcomes = fc
      .sample(tree, { numRuns: 400, seed: 1 })
      .map((generated) => expectedOf(generated).kind);

    expect(new Set(outcomes)).toStrictEqual(new Set(["outside", "refused", "settled"]));
    expect(outcomes.filter((kind) => kind === "settled").length).toBeGreaterThan(20);
    expect(outcomes.filter((kind) => kind === "refused").length).toBeGreaterThan(20);
  });

  it("deletes a session and its crew, clears desk entries, and returns 404 when missing", async () => {
    await runInDurableObject(env.Home.getByName("delete-session"), async (home, state) => {
      const sql = state.storage.sql;
      const ready = JSON.stringify(Ui.cases.settled.make({}));

      sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind, settled) VALUES (?, 'acme/web', 'p', 'Cap', 1, ?, 10, NULL, 'captain', 0)",
        "del-cap",
        ready,
      );
      sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind, settled) VALUES (?, 'acme/web', 'p', 'Thread', 1, ?, 11, 'del-cap', 'session', 0)",
        "del-thread",
        ready,
      );
      sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind, settled) VALUES (?, 'acme/web', 'p', 'Keep', 1, ?, 12, NULL, 'session', 0)",
        "del-keep",
        ready,
      );
      sql.exec(
        "INSERT INTO creates (key, id, body) VALUES ('k1', 'del-cap', 'h1'), ('k2', 'del-thread', 'h2')",
      );

      const response = await home.fetch(
        new Request(`${ORIGIN}/api/sessions/del-cap`, { method: "DELETE" }),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "del-cap", removed: ["del-cap", "del-thread"] });
      expect(
        sql
          .exec("SELECT id FROM sessions ORDER BY id")
          .toArray()
          .map((row) => String(row["id"])),
      ).toEqual(["del-keep"]);
      expect(sql.exec("SELECT id FROM creates").toArray()).toEqual([]);

      const missing = await home.fetch(
        new Request(`${ORIGIN}/api/sessions/del-cap`, { method: "DELETE" }),
      );

      expect(missing.status).toBe(404);
    });
  });

  it("deletes through the Worker, broadcasts removal, purges R2 and DO state, and refuses further submits", async () => {
    const parentId = "e2e-del-parent";
    const childId = "e2e-del-child";
    const fileKey = `sessions/${parentId}/deadbeefdeadbeefdeadbeefdeadbeef`;

    await env.FILES.put(fileKey, "proof");

    const madeParent = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "e2e-del-1" },
      body: JSON.stringify({
        id: parentId,
        repo: "acme/web",
        text: "Parent",
        kind: "captain",
      }),
    });

    expect(madeParent.status).toBe(202);
    await madeParent.body?.cancel();

    const madeChild = await SELF.fetch(`${ORIGIN}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "e2e-del-2" },
      body: JSON.stringify({
        id: childId,
        repo: "acme/web",
        text: "Child",
        parent: parentId,
      }),
    });

    expect(madeChild.status).toBe(202);
    await madeChild.body?.cancel();

    const list = await listen();

    const response = await SELF.fetch(`${ORIGIN}/api/sessions/${parentId}`, { method: "DELETE" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: parentId, removed: [parentId, childId] });

    await expect(list.removed(parentId)).resolves.toBe(parentId);
    await expect(list.removed(childId)).resolves.toBe(childId);
    list.socket.close();

    const listed = await SELF.fetch(`${ORIGIN}/api/sessions`);
    const listing: { sessions: ReadonlyArray<Row> } = await listed.json();

    expect(listing.sessions.map((row) => row.id)).not.toContain(parentId);
    expect(listing.sessions.map((row) => row.id)).not.toContain(childId);

    const parentSession = env.Session.getByName(parentId);

    await vi.waitFor(
      async () => {
        const kinds = await runInDurableObject(parentSession, (_, state) =>
          state.storage.sql
            .exec("SELECT kind FROM events ORDER BY seq")
            .toArray()
            .map((row) => String(row["kind"])),
        );

        expect(kinds).toContain("deleted");
        expect(kinds).toContain("purged");
        expect(await env.FILES.head(fileKey)).toBeNull();
      },
      { timeout: 8000 },
    );

    const refused = await SELF.fetch(`${ORIGIN}/api/sessions/${parentId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "after-delete" },
      body: JSON.stringify({ text: "still there?" }),
    });

    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("deleted");

    const again = await SELF.fetch(`${ORIGIN}/api/sessions/${parentId}`, { method: "DELETE" });

    expect(again.status).toBe(404);
  });
});

describe("crew authorization", () => {
  it("exposes exactly the live descendants to every caller, including across deleted ancestors", async () => {
    await runInDurableObject(env.Home.getByName("crew-authority-property"), (home, state) => {
      fc.assert(
        fc.property(tree, (generated) => {
          plant(state.storage.sql, generated);
          const indices = [...generated.states.keys(), -1];

          for (const caller of indices) {
            const members = below(generated, caller)
              .filter((index) => tagOf(generated, index) !== "deleted")
              .toReversed();

            const listed = home.crew(node(caller));
            expect(listed.map(({ id }) => id)).toStrictEqual(members.map(node));

            for (const member of indices) {
              const id = node(member);
              expect(home.crewMeta(node(caller), id)).toStrictEqual(
                listed.find((row) => row.id === id) ?? null,
              );
            }
          }
        }),
        { numRuns: 60, seed: 408 },
      );
    });
  });
});

it("ignores stale crew publishes and keeps spend across UI-only updates", async () => {
  await runInDurableObject(env.Home.getByName("crew-publish"), (home, state) => {
    fc.assert(
      fc.property(
        tree,
        fc.array(fc.record({ rev: fc.integer({ min: 1, max: 9 }), paid: fc.boolean() }), {
          minLength: 2,
          maxLength: 12,
        }),
        (generated, updates) => {
          plant(state.storage.sql, generated);
          const child = node(1);
          let latest = 0;
          let tokens = 0;

          for (const [index, { rev, paid }] of updates.entries()) {
            const spent = paid ? { dollars: 1, tokens: index + 1, estimated: true } : undefined;
            home.publish(child, { rev, ui: Ui.cases.ready.make({}) }, undefined, spent);

            if (rev > latest) {
              latest = rev;

              if (paid) {
                tokens = index + 1;
              }
            }

            const row = home.childMeta(node(0), child);
            expect([row?.rev, row?.spend?.tokens ?? 0]).toEqual([latest, tokens]);
          }
        },
      ),
      { seed: 402, numRuns: 40 },
    );
  });
});

it("never reuses stale crew access or card content across same-revision changes", async () => {
  await runInDurableObject(env.Home.getByName("crew-refresh"), (home, state) => {
    const { sql } = state.storage;
    fc.assert(
      fc.property(
        tree,
        fc.array(
          fc.record({
            title: fc.string({ maxLength: 30 }),
            move: fc.boolean(),
            deleted: fc.boolean(),
            settled: fc.boolean(),
          }),
          { minLength: 2, maxLength: 10 },
        ),
        (generated, changes) => {
          plant(sql, generated);
          const root = node(0);
          const child = node(1);

          for (const { title, move, deleted, settled } of changes) {
            const ui = deleted ? Ui.cases.deleted.make({}) : Ui.cases.ready.make({});
            sql.exec(
              "UPDATE sessions SET title=?, parent=?, settled=?, ui=? WHERE id=?",
              title,
              move ? null : root,
              settled ? 1 : 0,
              JSON.stringify(ui),
              child,
            );
            const row = home.crewMeta(root, child);
            expect(home.crew(root).find(({ id }) => id === child) ?? null).toStrictEqual(row);

            if (move || deleted) {
              expect(row).toBeNull();
            } else {
              expect(row).toMatchObject({ title, settled, ui });
            }
          }
        },
      ),
      { numRuns: 50, seed: 501 },
    );
  });
});

describe("respell gate", () => {
  it("migrates mixed-case duplicates and own-repo links once, skips scans on second wake, and retries after partial failure", async () => {
    const stub = env.Home.getByName("respell-migration");

    await runInDurableObject(stub, (_, state) => {
      const { sql } = state.storage;
      sql.exec("DROP INDEX IF EXISTS projects_repo");
      sql.exec("DELETE FROM box_projects");
      sql.exec("DELETE FROM boxes");
      sql.exec("DELETE FROM sessions");
      sql.exec("DELETE FROM projects");
      sql.exec("INSERT INTO projects (repo) VALUES ('Acme/App'), ('acme/app'), ('Acme/Other')");
      sql.exec(
        "INSERT INTO sessions (id, repo, prompt, rev, ui, updated) VALUES ('s1', 'Acme/App', 'p', 1, ?, 1), ('s2', 'acme/app', 'p', 1, ?, 2)",
        JSON.stringify(Ui.cases.ready.make({})),
        JSON.stringify(Ui.cases.ready.make({})),
      );
      sql.exec(
        "INSERT INTO boxes (id, repo, name, description, setup, command, port, updated) VALUES ('box_1', 'acme/app', 'b1', '', '', '', 5173, 1), ('box_2', 'Acme/Other', 'b2', '', '', '', 5173, 2)",
      );
      sql.exec(
        "INSERT INTO box_projects (box_id, repo) VALUES ('box_2', 'acme/app'), ('box_2', 'ACME/OTHER')",
      );
    });

    await evictDurableObject(stub);

    const snapshot = () =>
      runInDurableObject(stub, (_, state) => {
        const { sql } = state.storage;

        return {
          hasIndex: sql.exec("PRAGMA index_info(projects_repo)").toArray().length > 0,
          projects: sql.exec("SELECT repo FROM projects ORDER BY repo").toArray(),
          sessions: sql.exec("SELECT id, repo FROM sessions ORDER BY id").toArray(),
          boxes: sql.exec("SELECT id, repo FROM boxes ORDER BY id").toArray(),
          boxProjects: sql
            .exec("SELECT box_id, repo FROM box_projects ORDER BY box_id, repo")
            .toArray(),
        };
      });

    const first = await snapshot();

    expect(first).toStrictEqual({
      hasIndex: true,
      projects: [{ repo: "Acme/App" }, { repo: "Acme/Other" }],
      sessions: [
        { id: "s1", repo: "Acme/App" },
        { id: "s2", repo: "Acme/App" },
      ],
      boxes: [
        { id: "box_1", repo: "Acme/App" },
        { id: "box_2", repo: "Acme/Other" },
      ],
      boxProjects: [{ box_id: "box_2", repo: "Acme/App" }],
    });

    await evictDurableObject(stub);
    expect(await snapshot()).toStrictEqual(first);

    await runInDurableObject(stub, (_, state) => {
      const { sql } = state.storage;
      const spy = vi.spyOn(sql, "exec");

      try {
        respell(sql);
        expect(spy.mock.calls.map(([query]) => query)).toStrictEqual([
          "PRAGMA index_info(projects_repo)",
        ]);
      } finally {
        spy.mockRestore();
      }

      sql.exec("DROP INDEX projects_repo");
      sql.exec("INSERT INTO projects (repo) VALUES ('ACME/APP')");
      sql.exec("INSERT INTO box_projects (box_id, repo) VALUES ('box_2', 'acme/other')");
      sql.exec(
        "CREATE TRIGGER fail_respell BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'partial failure'); END",
      );

      expect(() => respell(sql)).toThrow("partial failure");
      sql.exec("DROP TRIGGER fail_respell");
      expect(sql.exec("PRAGMA index_info(projects_repo)").toArray()).toHaveLength(0);

      respell(sql);
      expect(sql.exec("PRAGMA index_info(projects_repo)").toArray()).toHaveLength(1);
      expect(sql.exec("SELECT repo FROM projects ORDER BY repo").toArray()).toStrictEqual([
        { repo: "Acme/App" },
        { repo: "Acme/Other" },
      ]);
      expect(
        sql.exec("SELECT box_id, repo FROM box_projects ORDER BY box_id, repo").toArray(),
      ).toStrictEqual([{ box_id: "box_2", repo: "Acme/App" }]);
    });
  });

  it("keeps one repo spelling and no own-repo link across create, fork, spawn and updateBox after the gate is active", async () => {
    await runInDurableObject(home(), (_, state) => {
      respell(state.storage.sql);
    });

    expect(
      (await place("gate-cap", { kind: "captain", repo: "Acme/Gate-One" }, "gate-cap")).status,
    ).toBe(202);
    expect((await place("gate-dup", { repo: "acme/gate-one" }, "gate-dup")).status).toBe(202);
    expect(await rowIn("gate-dup")).toMatchObject({ repo: "Acme/Gate-One" });

    const head = await seedCheckout("gate-dup");

    await runInDurableObject(env.Session.getByName("gate-dup"), (_, state) => {
      state.storage.sql.exec("DELETE FROM events");

      for (const event of [
        Event.cases.created.make({
          repo: "Acme/Gate-One",
          branch: "raiden/gate-dup",
          key: "gate-dup",
        }),
        Event.cases.cloned.make({ head, defaultBranch: "main" }),
      ]) {
        state.storage.sql.exec(
          "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
          Date.now(),
          event._tag,
          JSON.stringify(event),
        );
      }
    });
    await evictDurableObject(env.Session.getByName("gate-dup"));

    const forked = await SELF.fetch(`${ORIGIN}/api/sessions/fork`, {
      method: "POST",
      headers: { "idempotency-key": "gate-fork" },
      body: JSON.stringify({ id: "gate-fork", from: "gate-dup" }),
    });

    expect(forked.status).toBe(202);
    expect(await rowIn("gate-fork")).toMatchObject({ repo: "Acme/Gate-One" });

    expect(await spawn("gate-cap", "gate-child", "subagent", "gate-child")).toMatchObject({
      ok: true,
    });
    expect(await rowIn("gate-child")).toMatchObject({ repo: "Acme/Gate-One" });

    const boxOne = await madeBox("ACME/GATE-ONE", "gate-box-one");

    expect(boxOne.repo).toBe("Acme/Gate-One");

    const boxTwo = await madeBox("Acme/Gate-Two", "gate-box-two");

    expect(
      (
        await patchBox(boxTwo.id, {
          projects: ["acme/GATE-one", "ACME/gate-one", "ACME/GATE-TWO"],
        })
      ).status,
    ).toBe(200);
    expect(await sharesOf(boxTwo.id)).toStrictEqual([{ repo: "Acme/Gate-One" }]);

    const { projects } = await listing();

    expect(projects.filter((repo) => repo.toLowerCase() === "acme/gate-one")).toStrictEqual([
      "Acme/Gate-One",
    ]);

    const ownLinks = await runInDurableObject(home(), (_, state) =>
      state.storage.sql
        .exec(
          "SELECT box_id, repo FROM box_projects WHERE EXISTS (SELECT 1 FROM boxes WHERE boxes.id = box_id AND boxes.repo = box_projects.repo COLLATE NOCASE)",
        )
        .toArray(),
    );

    expect(ownLinks).toStrictEqual([]);
  });
});
