import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { openFeed } from "./feed-boundary.cjs";

const source = {
  server: "mail",
  revision: "v1",
  read: "read",
  args: "{}",
  action: { tool: "send", revision: "v1", args: '{"to":"test"}', field: "body" },
};

const fingerprint = createHash("sha256").update("same").digest("hex");

export const fixture = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE sessions(id,settled); CREATE TABLE automations(target,data)");
  const writes = [];

  const storage = {
    sql: {
      exec(query, ...args) {
        const rows = db.prepare(query).all(...args);

        return {
          toArray: () => rows,
          one: () => rows[0],
          get rowsWritten() {
            return db.prepare("SELECT changes() AS n").get().n;
          },
        };
      },
    },
    sync: async () => {},
  };

  const host = {
    active: () => true,
    changed: () => {},
    tools: () =>
      ["read", "send"].map((name) => ({
        server: "mail",
        revision: "v1",
        name,
        readable: name === "read",
      })),
    invoke: async (id, server, tool, args) => {
      if (tool === "send") {
        writes.push(args);
      }

      return { ok: true, text: "same" };
    },
  };

  const open = () => openFeed(storage, host);
  const feed = open();

  const post = (id, rule, original = "same") =>
    feed.post(
      { id: rule, revision: 1, target: "release" },
      { id },
      source,
      original,
      fingerprint,
      "Title",
      "Original",
    );

  post("card", "watch");

  return { feed, host, storage, writes, post, open, close: () => db.close() };
};

export const request = (body) =>
  new Request("https://local.test/api/desk/feed", { method: "POST", body });
