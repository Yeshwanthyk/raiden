import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Result, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { BoxRow } from "../protocol/box.ts";
import { createBoxesHost } from "../session/boxes.ts";
import { openWorkspace, ROOT } from "../session/workspace.ts";
import { BOX_INTERNAL_PREFIX } from "./object.ts";

const ORIGIN = "https://raiden.test";

const boxOf = Schema.decodeUnknownOption(BoxRow);

const linkOf = Schema.decodeUnknownOption(Schema.Struct({ url: Schema.String }));

const tableOf = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }));

const GONE = { error: "Box was deleted." };

const boxesOf = Schema.decodeUnknownOption(Schema.Struct({ boxes: Schema.Array(BoxRow) }));

const createBox = async (repo: string, name: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/boxes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo, name }),
  });

  expect(response.status).toBe(201);

  return Option.getOrThrow(boxOf(await response.json()));
};

const listBoxes = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/boxes`);

  expect(response.status).toBe(200);

  return Option.getOrThrow(boxesOf(await response.json())).boxes;
};

const tablesOf = (state: DurableObjectState) =>
  state.storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
    .toArray()
    .flatMap((raw) => Option.toArray(Option.map(tableOf(raw), (row) => row.name)))
    .filter((name) => !name.startsWith("_cf_"));

const remnantsOf = async (stub: ReturnType<typeof env.Box.getByName>) =>
  runInDurableObject(stub, async (_, state) => {
    const tables = tablesOf(state);

    const alarm = await state.storage.getAlarm();

    const file = await openWorkspace(state.storage, fetch)
      .fs.readFile(`${ROOT}/hello.txt`, "utf8")
      .then(
        (text) => text,
        () => undefined,
      );

    return { tables, alarm, file };
  });

const seed = async (stub: ReturnType<typeof env.Box.getByName>) => {
  expect((await stub.querySql("CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT)")).ok).toBe(
    true,
  );
  expect(
    (await stub.querySql("INSERT INTO notes (id, body) VALUES (?, ?)", ["n1", "hello"])).ok,
  ).toBe(true);

  await runInDurableObject(stub, async (_, state) => {
    const workspace = openWorkspace(state.storage, fetch);

    await workspace.fs.mkdir(ROOT, { recursive: true });
    await workspace.fs.writeFile(`${ROOT}/hello.txt`, "kept");
    await state.storage.setAlarm(Date.now() + 60_000);
  });
};

const mintLink = async (id: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/boxes/${id}/preview-link/5173`, {
    method: "POST",
  });

  expect(response.status).toBe(200);

  return Option.getOrThrow(linkOf(await response.json())).url;
};

const redeem = async (link: string) => {
  const response = await SELF.fetch(link, { redirect: "manual" });

  expect(response.status).toBe(302);

  const cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";

  expect(cookie).toMatch(/^__Host-raiden_preview=box_/u);

  return cookie;
};

describe("Box DO", () => {
  it("runs persistent user SQLite queries and blocks internal _box_ tables", async () => {
    expect(BOX_INTERNAL_PREFIX).toBe("_box_");

    const id = `box_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

    const box = env.Box.getByName(id);

    const created = await box.querySql(
      "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)",
    );

    expect(created.ok).toBe(true);

    const inserted = await box.querySql("INSERT INTO items (id, title, done) VALUES (?, ?, ?)", [
      "i1",
      "Build custom board on Box",
      0,
    ]);

    expect(inserted.ok).toBe(true);

    const selected = await box.querySql("SELECT id, title, done FROM items");

    expect(selected.ok).toBe(true);

    if (selected.ok) {
      expect(selected.result.rows).toEqual([
        { id: "i1", title: "Build custom board on Box", done: 0 },
      ]);
    }

    const status = await box.status();

    expect(status.id).toBe(id);
    expect(status.tables).toEqual(["items"]);

    const blocked = await box.querySql("SELECT * FROM _box_spent");

    expect(blocked.ok).toBe(false);
  });

  it("erases SQLite tables, Workspace files, and alarms on delete, is idempotent on retry, and returns Box not found to agents", async () => {
    const repo = "acme/delete-box";

    const created = await createBox(repo, "board");

    const stub = env.Box.getByName(created.id);

    await seed(stub);

    const first = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(first.status).toBe(200);
    expect(await first.json()).toStrictEqual({ deleted: true });

    const second = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(second.status).toBe(200);
    expect(await second.json()).toStrictEqual({ deleted: false });

    await evictDurableObject(stub);

    const status = await stub.status();

    expect(status.tables).toStrictEqual([]);

    expect(await remnantsOf(stub)).toStrictEqual({
      tables: ["_box_deleted"],
      alarm: null,
      file: undefined,
    });

    expect((await listBoxes()).some((each) => each.id === created.id)).toBe(false);

    const host = createBoxesHost(() => repo, env);

    expect(await host.sql(created.name, "SELECT * FROM notes", [])).toStrictEqual({
      ok: false,
      error: `Box ${created.name} not found in this project.`,
    });
    expect(await host.exec(created.id, "ls")).toStrictEqual({
      ok: false,
      error: `Box ${created.id} not found in this project.`,
    });
    expect(await host.serve(created.name, {})).toStrictEqual({
      ok: false,
      detail: `Box ${created.name} not found in this project.`,
    });
    expect(await host.fetch(created.name, { port: 5173, path: "/" })).toStrictEqual({
      ok: false,
      error: `Box ${created.name} not found in this project.`,
    });
  });

  it("creates no tables until something writes", async () => {
    const stub = env.Box.getByName(`box_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`);

    expect((await stub.status()).tables).toStrictEqual([]);
    expect(await runInDurableObject(stub, (_, state) => tablesOf(state))).toStrictEqual([]);
  });

  it("refuses an old preview cookie and SQL after the deleted Box is evicted", async () => {
    const created = await createBox("acme/delete-evicted", "evicted");

    const stub = env.Box.getByName(created.id);

    await seed(stub);

    const link = await mintLink(created.id);

    const cookie = await redeem(link);

    const deleted = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(await deleted.json()).toStrictEqual({ deleted: true });

    await evictDurableObject(stub);

    const preview = await SELF.fetch(new URL("/", link), {
      headers: { Cookie: cookie },
      redirect: "manual",
    });

    const replayed = await SELF.fetch(link, { redirect: "manual" });

    const sql = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}/sql`, {
      method: "POST",
      body: JSON.stringify({ sql: "CREATE TABLE revived (id TEXT)" }),
    });

    expect({
      preview: preview.status,
      replayed: replayed.status,
      sql: sql.status,
      ...(await remnantsOf(stub)),
    }).toStrictEqual({
      preview: 410,
      replayed: 410,
      sql: 410,
      tables: ["_box_deleted"],
      alarm: null,
      file: undefined,
    });
    expect(await preview.json()).toStrictEqual(GONE);
    expect(await sql.json()).toStrictEqual(GONE);
  });

  it("refuses every entry point while remove runs and leaves nothing behind", async () => {
    const created = await createBox("acme/delete-inflight", "inflight");

    const stub = env.Box.getByName(created.id);

    await seed(stub);

    const link = await mintLink(created.id);

    const cookie = await redeem(link);

    const unused = await mintLink(created.id);

    const answers = await runInDurableObject(stub, async (box) => {
      const op = (path: string, body?: string) =>
        new Request(`${ORIGIN}/api/boxes/${created.id}/${path}`, {
          method: "POST",
          body: body ?? null,
        });

      const requests = {
        sql: op("sql", JSON.stringify({ sql: "CREATE TABLE revived (id TEXT)" })),
        exec: op("exec", JSON.stringify({ command: "ls" })),
        serve: op("serve", JSON.stringify({ command: "ls" })),
        fetch: op("fetch", JSON.stringify({ port: 5173, path: "/" })),
        link: op("preview-link/5173"),
        stop: op("stop/5173"),
        sandbox: op("sandbox"),
        status: new Request(`${ORIGIN}/api/boxes/${created.id}/status`),
        api: new Request(`${ORIGIN}/api`, { headers: { Upgrade: "websocket" } }),
        previewLink: new Request(unused),
        previewCookie: new Request(new URL("/", link), { headers: { Cookie: cookie } }),
      };

      const removing = box.remove();

      const calls = {
        querySql: box.querySql("CREATE TABLE revived (id TEXT)"),
        status: box.status(),
        exec: box.exec("ls"),
        serve: box.serve({ command: "ls" }),
        callPort: box.callPort({ port: 5173, path: "/" }),
        previewUrl: box.previewUrl(5173),
        stopServer: box.stopServer(5173),
        destroyContainer: box.destroyContainer(),
      };

      const host = Result.try(() => box.getWorkspaceContainer());

      const responses = Object.entries(requests).map(async ([name, request]) => {
        const response = await box.fetch(request);

        return [name, response.status, await response.text()] as const;
      });

      const again = box.remove();

      await removing;
      await again;

      return {
        querySql: calls.querySql,
        status: calls.status,
        exec: await calls.exec,
        serve: await calls.serve,
        callPort: await calls.callPort,
        previewUrl: await calls.previewUrl,
        stopServer: await calls.stopServer,
        destroyContainer: await calls.destroyContainer,
        hosted: Result.isSuccess(host),
        responses: await Promise.all(responses),
      };
    });

    const refused = { ok: false, error: "Box was deleted." };

    const empty = { id: created.id, running: false, servers: [], tables: [] };

    expect(answers).toStrictEqual({
      querySql: refused,
      status: empty,
      exec: refused,
      serve: { ok: false, detail: "Box was deleted." },
      callPort: refused,
      previewUrl: undefined,
      stopServer: empty,
      destroyContainer: empty,
      hosted: false,
      responses: [
        "sql",
        "exec",
        "serve",
        "fetch",
        "link",
        "stop",
        "sandbox",
        "status",
        "api",
        "previewLink",
        "previewCookie",
      ].map((name) => [name, 410, JSON.stringify(GONE)]),
    });
    expect(await remnantsOf(stub)).toStrictEqual({
      tables: ["_box_deleted"],
      alarm: null,
      file: undefined,
    });
  });

  it("refuses calls sent over the binding and the public routes while remove runs", async () => {
    const created = await createBox("acme/delete-binding", "binding");

    const stub = env.Box.getByName(created.id);

    await seed(stub);

    const cookie = await redeem(await mintLink(created.id));

    const unused = await mintLink(created.id);

    const op = async (path: string, body?: string) =>
      SELF.fetch(`${ORIGIN}/api/boxes/${created.id}/${path}`, {
        method: "POST",
        body: body ?? null,
      });

    const removing = stub.remove();

    const [sql, exec, serve, port, url, status, stopped, sandbox, ...responses] = await Promise.all(
      [
        stub.querySql("CREATE TABLE revived (id TEXT)"),
        stub.exec("ls"),
        stub.serve({ command: "ls" }),
        stub.callPort({ port: 5173, path: "/" }),
        stub.previewUrl(5173),
        stub.status(),
        stub.stopServer(5173),
        stub.destroyContainer(),
        op("sql", JSON.stringify({ sql: "CREATE TABLE revived (id TEXT)" })),
        op("exec", JSON.stringify({ command: "ls" })),
        op("serve", JSON.stringify({ command: "ls" })),
        op("fetch", JSON.stringify({ port: 5173, path: "/" })),
        op("preview-link/5173"),
        op("stop/5173"),
        op("sandbox"),
        SELF.fetch(`${ORIGIN}/api/boxes/${created.id}/status`),
        SELF.fetch(unused, { redirect: "manual" }),
        SELF.fetch(new URL("/", unused), { headers: { Cookie: cookie }, redirect: "manual" }),
        stub.fetch(`${ORIGIN}/api`),
      ],
    );

    await removing;

    const empty = { id: created.id, running: false, servers: [], tables: [] };

    expect({ sql, exec, serve, port, url, status, stopped, sandbox }).toEqual({
      sql: { ok: false, error: "Box was deleted." },
      exec: { ok: false, error: "Box was deleted." },
      serve: { ok: false, detail: "Box was deleted." },
      port: { ok: false, error: "Box was deleted." },
      url: undefined,
      status: empty,
      stopped: empty,
      sandbox: empty,
    });
    expect(responses.map((response) => response.status)).toStrictEqual(responses.map(() => 410));
    expect(await remnantsOf(stub)).toStrictEqual({
      tables: ["_box_deleted"],
      alarm: null,
      file: undefined,
    });
  });

  it("refuses a preview link that was being checked when remove started", async () => {
    const created = await createBox("acme/delete-admitting", "admitting");

    const stub = env.Box.getByName(created.id);

    const link = await mintLink(created.id);

    const status = await runInDurableObject(stub, async (box) => {
      const response = box.fetch(new Request(link));

      await box.remove();

      return (await response).status;
    });

    expect({ status, ...(await remnantsOf(stub)) }).toStrictEqual({
      status: 410,
      tables: ["_box_deleted"],
      alarm: null,
      file: undefined,
    });
  });

  it("keeps Box data and answers again when storage refuses the erase, and erases on retry", async () => {
    const created = await createBox("acme/delete-retry", "retry-box");

    const stub = env.Box.getByName(created.id);

    await seed(stub);

    const failed = await runInDurableObject(stub, async (box, state) => {
      await expect(state.storage.transaction(async () => box.remove())).rejects.toThrow(
        "Cannot call deleteAll() within a transaction",
      );

      return { alarm: await state.storage.getAlarm(), tables: box.status().tables };
    });

    expect(failed.alarm).not.toBeNull();
    expect(failed.tables).toStrictEqual(["notes"]);

    expect((await listBoxes()).some((each) => each.id === created.id)).toBe(true);
    expect((await stub.querySql("SELECT body FROM notes")).ok).toBe(true);

    const retried = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(retried.status).toBe(200);
    expect(await retried.json()).toStrictEqual({ deleted: true });
    expect((await listBoxes()).some((each) => each.id === created.id)).toBe(false);
    expect((await stub.querySql("SELECT 1")).ok).toBe(false);
  });
});
