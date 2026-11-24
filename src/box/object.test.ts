import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BOX_INTERNAL_PREFIX } from "./object.ts";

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
});
