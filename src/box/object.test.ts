import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { OWNER, removeBoxRow } from "../home/object.ts";
import { BoxRow } from "../protocol/box.ts";
import { createBoxesHost } from "../session/boxes.ts";
import { openWorkspace, ROOT } from "../session/workspace.ts";
import { BOX_INTERNAL_PREFIX, teardownBox } from "./object.ts";

const ORIGIN = "https://raiden.test";

const boxOf = Schema.decodeUnknownOption(BoxRow);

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

    const first = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(first.status).toBe(200);
    expect(await first.json()).toStrictEqual({ deleted: true });

    const second = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(second.status).toBe(200);
    expect(await second.json()).toStrictEqual({ deleted: false });

    await evictDurableObject(stub);

    const status = await stub.status();

    expect(status.tables).toStrictEqual([]);

    const remnants = await runInDurableObject(stub, async (_, state) => {
      const alarm = await state.storage.getAlarm();

      const workspace = openWorkspace(state.storage, fetch);

      const exists = await workspace.fs
        .readFile(`${ROOT}/hello.txt`, "utf8")
        .then(() => true)
        .catch(() => false);

      return { alarm, exists };
    });

    expect(remnants).toStrictEqual({ alarm: null, exists: false });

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

  it("keeps the Home row and Box data when container destroy fails, and removes both on retry", async () => {
    const repo = "acme/delete-retry";

    const created = await createBox(repo, "retry-box");

    const stub = env.Box.getByName(created.id);

    expect((await stub.querySql("CREATE TABLE kept (id TEXT PRIMARY KEY)")).ok).toBe(true);

    await runInDurableObject(stub, async (_, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    await expect(
      runInDurableObject(stub, async (_, boxState) =>
        teardownBox({
          killServers: async () => undefined,
          destroyContainer: async () => {
            throw new Error("container busy");
          },
          deleteAlarm: async () => boxState.storage.deleteAlarm(),
          deleteAll: async () => boxState.storage.deleteAll(),
        }),
      ),
    ).rejects.toThrow("container busy");

    const failed = await runInDurableObject(env.Home.getByName(OWNER), async (_, state) =>
      removeBoxRow(
        () =>
          state.storage.sql.exec("SELECT id FROM boxes WHERE id = ?", created.id).toArray().length >
          0,
        async () => {
          throw new Error("container busy");
        },
        () => state.storage.sql.exec("DELETE FROM boxes WHERE id = ?", created.id).rowsWritten,
        () => undefined,
      ),
    );

    expect(failed).toStrictEqual({ ok: false, error: "container busy" });
    expect((await listBoxes()).some((each) => each.id === created.id)).toBe(true);
    expect((await stub.status()).tables).toStrictEqual(["kept"]);

    const alarmStillSet = await runInDurableObject(stub, async (_, state) =>
      state.storage.getAlarm(),
    );

    expect(alarmStillSet).not.toBeNull();

    const retried = await SELF.fetch(`${ORIGIN}/api/boxes/${created.id}`, { method: "DELETE" });

    expect(retried.status).toBe(200);
    expect(await retried.json()).toStrictEqual({ deleted: true });
    expect((await listBoxes()).some((each) => each.id === created.id)).toBe(false);

    await evictDurableObject(stub);
    expect((await stub.status()).tables).toStrictEqual([]);
  });
});
