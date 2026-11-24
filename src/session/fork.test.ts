import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option } from "effect";
import { describe, expect, it, vi } from "vitest";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { transcript } from "../protocol/conversation.ts";
import type { Listing, Refused } from "../protocol/home.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";
import { openWorkspace, ROOT } from "./workspace.ts";

const ORIGIN = "https://raiden.test";

const FILE = "0123456789abcdef0123456789abcdef";

const checkout = async (state: DurableObjectState) => {
  const workspace = openWorkspace(state.storage, fetch);

  await workspace.fs.mkdir(ROOT, { recursive: true });
  await workspace.git.init({ dir: ROOT, defaultBranch: "main" });
  await workspace.fs.writeFile(`${ROOT}/README.md`, "# seeded\n");
  await workspace.git.add({ dir: ROOT, paths: ["README.md"] });

  const made = await workspace.git.commit({
    dir: ROOT,
    message: "seed",
    author: { name: "seed", email: "seed@example.com" },
  });

  await workspace.git.branch({ dir: ROOT, name: "raiden/parent", checkout: true });
  await workspace.fs.writeFile(`${ROOT}/README.md`, "# edited in the parent\n");
  await workspace.fs.writeFile(`${ROOT}/notes.txt`, "untracked\n");
  await workspace.fs.mkdir(`${ROOT}/node_modules/left`, { recursive: true });
  await workspace.fs.writeFile(`${ROOT}/node_modules/left/index.js`, "0\n");

  return made.oid;
};

const seedEvents = async (session: string, events: ReadonlyArray<Event>) => {
  await runInDurableObject(env.Session.getByName(session), (_, state) => {
    for (const event of events) {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
        Date.now(),
        event._tag,
        JSON.stringify(event),
      );
    }
  });
};

const parent = async (session: string, more: ReadonlyArray<Event> = []) => {
  const stub = env.Session.getByName(session);

  const head = await runInDurableObject(stub, async (_, state) => checkout(state));

  await seedEvents(session, [
    Event.cases.created.make({ repo: "acme/seeded", branch: `raiden/${session}`, key: "seed" }),
    Event.cases.cloned.make({ head, defaultBranch: "main" }),
    ...more,
  ]);
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, 'acme/seeded', 'Seeded', 'Parent title', 0, ?, 0)",
      session,
      JSON.stringify(Ui.cases.new.make({})),
    );
  });
  await evictDurableObject(stub);

  return head;
};

const post = (session: string, key: string) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ text: `say ${key}` }),
  });

const fork = (id: string, from: string, key = `fork-${id}`) =>
  SELF.fetch(`${ORIGIN}/api/sessions/fork`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ id, from }),
  });

const look = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  if (!socket) {
    return { busy: true, users: [] };
  }

  const first = new Promise<string>((resolve) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
  });

  socket.accept();

  const frame = decodeFrame(await first);

  socket.close();

  const model = Option.flatMap(frame, (value) =>
    LiveFrame.guards.snapshot(value) ? transcript(value.view) : Option.none(),
  );

  return Option.match(model, {
    onNone: () => ({ busy: true, users: [] }),
    onSome: (value) => ({
      busy: value.busy,
      users: value.lines.filter((line) => line.role === "user").map((line) => line.text),
    }),
  });
};

const settled = async (session: string, users: ReadonlyArray<string>) =>
  vi.waitFor(
    async () => expect(await look(session)).toStrictEqual({ busy: false, users: [...users] }),
    { timeout: 5000 },
  );

const kinds = (session: string) =>
  runInDurableObject(env.Session.getByName(session), (_, state) =>
    state.storage.sql
      .exec<{ kind: string }>("SELECT kind FROM events ORDER BY rowid")
      .toArray()
      .map((row) => row.kind),
  );

const refusal = async (response: Response) => {
  const body: Refused = await response.json();

  return { status: response.status, tag: body.error._tag, message: body.error.message };
};

const listed = async (id: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions`);

  const body: Listing = await response.json();

  return body.sessions.find((row) => row.id === id);
};

describe("Session forking", () => {
  it("carries the transcript, the dirty workspace and the files onto raiden/<fork>", async () => {
    const head = await parent("fork-a");

    await env.FILES.put(`sessions/fork-a/${FILE}`, "picture", {
      httpMetadata: { contentType: "image/png" },
    });
    expect((await post("fork-a", "p1")).status).toBe(202);
    await settled("fork-a", ["say p1"]);

    const forked = await fork("fork-a-1", "fork-a");

    expect(forked.status).toBe(202);
    expect(await forked.json()).toStrictEqual({ id: "fork-a-1", accepted: true });

    const tree = await runInDurableObject(env.Session.getByName("fork-a-1"), async (_, state) => {
      const workspace = openWorkspace(state.storage, fetch);

      return {
        readme: await workspace.fs.readFile(`${ROOT}/README.md`, "utf8"),
        notes: await workspace.fs.readFile(`${ROOT}/notes.txt`, "utf8"),
        names: (await workspace.fs.readdir(ROOT)).map((entry) => entry.name).toSorted(),
        branch: await workspace.git.currentBranch({ dir: ROOT }),
        head: await workspace.git.revParse({ dir: ROOT, ref: "HEAD" }),
      };
    });

    expect(tree).toStrictEqual({
      readme: "# edited in the parent\n",
      notes: "untracked\n",
      names: [".git", "README.md", "notes.txt"],
      branch: "raiden/fork-a-1",
      head,
    });

    const copied = await env.FILES.get(`sessions/fork-a-1/${FILE}`);

    expect(await copied?.text()).toBe("picture");
    expect(copied?.httpMetadata?.contentType).toBe("image/png");
    await settled("fork-a-1", ["say p1"]);
    expect(await listed("fork-a-1")).toMatchObject({ forkedFrom: "fork-a" });
    expect(await kinds("fork-a")).toContain("fork_ended");
  });

  it("diverges from the parent, with its own operation ids", async () => {
    await parent("fork-b");
    expect((await post("fork-b", "b1")).status).toBe(202);
    await settled("fork-b", ["say b1"]);
    expect((await fork("fork-b-1", "fork-b")).status).toBe(202);

    const child = await post("fork-b-1", "c1");

    const again = await post("fork-b-1", "c1");

    expect(await child.json()).toStrictEqual({ operationId: "c1", accepted: true });
    expect(await again.json()).toStrictEqual({ operationId: "c1", accepted: false });
    expect((await post("fork-b", "b2")).status).toBe(202);
    await settled("fork-b-1", ["say b1", "say c1"]);
    await settled("fork-b", ["say b1", "say b2"]);
  });

  it("answers a repeated fork once, and refuses the same id under another key", async () => {
    await parent("fork-c");

    const first = await fork("fork-c-1", "fork-c", "same");

    const again = await fork("fork-c-1", "fork-c", "same");

    const other = await fork("fork-c-1", "fork-c", "other");

    expect(await first.json()).toStrictEqual({ id: "fork-c-1", accepted: true });
    expect(await again.json()).toStrictEqual({ id: "fork-c-1", accepted: false });
    expect(await refusal(other)).toMatchObject({ status: 409, tag: "Conflict" });
  });

  it("refuses to fork while a command runs or the session is pulled, and leaves no row", async () => {
    await parent("fork-d", [Event.cases.exec_started.make({ exec: "x1", command: "npm test" })]);
    await parent("fork-e", [
      Event.cases.ship_started.make({ key: "s1", machine: "laptop" }),
      Event.cases.ship_committed.make({ key: "s1", head: "f".repeat(40) }),
      Event.cases.pulled.make({ key: "s1", head: "f".repeat(40) }),
    ]);

    expect(await refusal(await fork("fork-d-1", "fork-d"))).toStrictEqual({
      status: 409,
      tag: "Unforkable",
      message: "Session fork-d can't be forked now: locked.",
    });
    expect(await refusal(await fork("fork-e-1", "fork-e"))).toStrictEqual({
      status: 409,
      tag: "Unforkable",
      message: "Session fork-e can't be forked now: pulled.",
    });
    expect(await listed("fork-d-1")).toBeUndefined();
    expect(await listed("fork-e-1")).toBeUndefined();
    expect(await kinds("fork-d-1")).toStrictEqual([]);
  });

  it("refuses to fork while a turn runs", async () => {
    await parent("fork-f");

    const turn = post("fork-f", "f1");

    const forked = fork("fork-f-1", "fork-f");

    expect((await turn).status).toBe(202);
    expect(await refusal(await forked)).toMatchObject({ status: 409, tag: "Unforkable" });
    await settled("fork-f", ["say f1"]);
  });

  it("stays ready across a restart without cloning", async () => {
    await parent("fork-g");
    expect((await fork("fork-g-1", "fork-g")).status).toBe(202);
    await evictDurableObject(env.Session.getByName("fork-g-1"));

    const pinged = await SELF.fetch(`${ORIGIN}/api/sessions/fork-g-1/ping`, { method: "POST" });

    expect(pinged.status).toBe(200);

    const seen = await kinds("fork-g-1");

    expect(seen.filter((kind) => kind !== "woke")).toStrictEqual(["forked"]);
  });

  it("forks a captain-owned thread into a standalone root that can spawn subagents", async () => {
    await parent("fork-i");
    await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, kind) VALUES ('fork-cap', 'acme/seeded', 'Seeded', 'Seeded', 0, ?, 0, 'captain')",
        JSON.stringify(Ui.cases.new.make({})),
      );
      state.storage.sql.exec(
        "UPDATE sessions SET parent = 'fork-cap', kind = 'session' WHERE id = 'fork-i'",
      );
    });

    const forked = await fork("fork-i-1", "fork-i");

    expect(forked.status).toBe(202);
    expect(await forked.json()).toStrictEqual({ id: "fork-i-1", accepted: true });
    expect(await listed("fork-i-1")).toMatchObject({
      forkedFrom: "fork-i",
      kind: "session",
      parent: null,
    });
    expect(await listed("fork-i")).toMatchObject({ kind: "session", parent: "fork-cap" });

    const home = env.Home.getByName(OWNER);

    expect(
      await home.spawnChild("fork-i-1", "fork-i-sub", "fork-i-key", "Scout", "Look", "subagent"),
    ).toMatchObject({ ok: true });
    expect(
      await home.spawnChild("fork-i-1", "fork-i-thr", "fork-i-key-2", "Own", "Own", "session"),
    ).toStrictEqual({ ok: false, reason: "Only a Captain can spawn a Thread." });
  });

  it("refuses to fork a subagent", async () => {
    await parent("fork-h");
    await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
      state.storage.sql.exec("UPDATE sessions SET kind = 'subagent' WHERE id = 'fork-h'");
    });

    expect(await refusal(await fork("fork-h-1", "fork-h"))).toMatchObject({
      status: 409,
      tag: "Unforkable",
      message: "Session fork-h can't be forked now: subagent.",
    });
  });
});
