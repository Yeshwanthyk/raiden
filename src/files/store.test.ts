import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { OWNER } from "../home/object.ts";
import { deleteFiles, keyOf } from "./store.ts";
import { Event } from "../session/state.ts";
import { Schema } from "effect";
import { describe, expect, it, vi } from "vitest";

const ORIGIN = "https://raiden.test";

const Stored = Schema.Struct({
  kind: Schema.Literal("image"),
  file: Schema.String,
  type: Schema.String,
  name: Schema.String,
  bytes: Schema.Number,
});

const pngOf = (width: number, height: number) => {
  const bytes = new Uint8Array(new ArrayBuffer(300)).map((_, index) => index % 256);

  const view = new DataView(bytes.buffer);

  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  view.setUint32(16, width);
  view.setUint32(20, height);

  return bytes;
};

const PNG = pngOf(640, 480);

const upload = (session: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${session}/files`, { method: "POST", headers, body });

const stored = async (session: string, bytes = PNG) => {
  const response = await upload(session, bytes, {
    "content-type": "image/png",
    "content-length": String(bytes.length),
    "x-file-name": encodeURIComponent("shot one.png"),
  });

  expect(response.status).toBe(201);

  return Schema.decodeUnknownSync(Stored)(await response.json());
};

describe("session files", () => {
  it("stores an upload and serves it back whole and by range", async () => {
    const file = await stored("files-a");

    expect(file).toMatchObject({ type: "image/png", name: "shot one.png", bytes: PNG.length });

    const whole = await SELF.fetch(`${ORIGIN}/api/sessions/files-a/files/${file.file}`);

    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await whole.arrayBuffer())).toStrictEqual(PNG);

    const part = await SELF.fetch(`${ORIGIN}/api/sessions/files-a/files/${file.file}`, {
      headers: { Range: "bytes=10-19" },
    });

    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 10-19/${PNG.length}`);
    expect(new Uint8Array(await part.arrayBuffer())).toStrictEqual(PNG.slice(10, 20));
  });

  it("keeps a file inside the session that uploaded it", async () => {
    const file = await stored("files-b");

    const elsewhere = await SELF.fetch(`${ORIGIN}/api/sessions/files-c/files/${file.file}`);

    expect(elsewhere.status).toBe(404);
    await elsewhere.body?.cancel();
  });

  it("refuses an image too large to decode before storing it", async () => {
    const huge = pngOf(5000, 4000);

    const refused = await upload("files-e", huge, {
      "content-type": "image/png",
      "content-length": String(huge.length),
    });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toStrictEqual({
      error:
        "This image is 5000×4000; raiden takes images up to 16 megapixels. Resize it and attach it again.",
    });

    const unreadable = await upload("files-e", PNG.slice(24), {
      "content-type": "image/png",
      "content-length": String(PNG.length - 24),
    });

    expect(unreadable.status).toBe(415);
    await unreadable.body?.cancel();
  });

  it("answers 416 for a range the file can't satisfy", async () => {
    const file = await stored("files-f");

    const url = `${ORIGIN}/api/sessions/files-f/files/${file.file}`;

    const statuses = await Promise.all(
      ["bytes=300-", "bytes=20-10", "bytes=abc", "bytes=-"].map(async (range) => {
        const response = await SELF.fetch(url, { headers: { Range: range } });

        expect(response.headers.get("content-range")).toBe(`bytes */${PNG.length}`);
        await response.body?.cancel();

        return response.status;
      }),
    );

    const tail = await SELF.fetch(url, { headers: { Range: "bytes=-10" } });

    expect(statuses).toStrictEqual([416, 416, 416, 416]);
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toStrictEqual(PNG.slice(-10));
  });

  it("refuses files that aren't media or lack a usable length", async () => {
    const text = await upload("files-d", PNG, {
      "content-type": "text/plain",
      "content-length": String(PNG.length),
    });

    const huge = await upload("files-d", PNG, {
      "content-type": "image/png",
      "content-length": String(21 * 1024 * 1024),
    });

    expect(text.status).toBe(415);
    expect(huge.status).toBe(413);
    await text.body?.cancel();
    await huge.body?.cancel();
  });
});

const create = (id: string, files?: ReadonlyArray<string>) =>
  SELF.fetch(`${ORIGIN}/api/sessions`, {
    method: "POST",
    headers: { "idempotency-key": id },
    body: JSON.stringify({ id, repo: "acme/web", text: "Fix the flaky test", files }),
  });

const crc32 = (bytes: Uint8Array) => {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? 0xed_b8_83_20 ^ (crc >>> 1) : crc >>> 1;
    }
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

const word = (value: number) => {
  const bytes = new Uint8Array(4);

  new DataView(bytes.buffer).setUint32(0, value);

  return bytes;
};

const joined = (parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));

  let at = 0;

  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }

  return out;
};

const chunk = (type: string, data: Uint8Array) => {
  const body = joined([new TextEncoder().encode(type), data]);

  return joined([word(data.length), body, word(crc32(body))]);
};

const deflate = async (raw: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );

const smallPng = async () =>
  joined([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", joined([word(1), word(1), Uint8Array.of(8, 2, 0, 0, 0)])),
    chunk("IDAT", await deflate(Uint8Array.of(0, 255, 0, 0))),
    chunk("IEND", new Uint8Array()),
  ]);

describe("first message files", () => {
  it.each(["image", "missing"])("drains the first prompt with %s", async (kind) => {
    const id = `first-${kind}`;
    const file = await stored(id, await smallPng());
    const response = await create(id, [file.file]);

    expect(response.status).toBe(202);
    await response.body?.cancel();

    const session = env.Session.getByName(id);

    const events = () =>
      runInDurableObject(session, (_, state) =>
        state.storage.sql
          .exec("SELECT kind FROM events")
          .toArray()
          .map((row) => row.kind),
      );

    await vi.waitFor(async () => expect(await events()).toContain("clone_failed"), {
      timeout: 8000,
    });

    if (kind === "missing") {
      await env.FILES.delete(`sessions/${id}/${file.file}`);
    }

    await runInDurableObject(session, (_, state) => {
      const cloned = Event.cases.cloned.make({ head: "0".repeat(40), defaultBranch: "main" });

      state.storage.sql.exec("DELETE FROM events WHERE kind = 'clone_failed'");
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, data) VALUES (?, 'seed', ?, ?)",
        Date.now(),
        cloned._tag,
        JSON.stringify(cloned),
      );
    });
    await evictDurableObject(session);

    await vi.waitFor(
      async () => {
        const live = await session.fetch(`${ORIGIN}/live`, { headers: { Upgrade: "websocket" } });
        const socket = live.webSocket;

        if (socket === null) {
          throw new Error("Session answered without a WebSocket.");
        }

        const frame = new Promise<string>((resolve) => {
          socket.addEventListener("message", (event) => resolve(String(event.data)), {
            once: true,
          });
        });

        socket.accept();
        const snapshot = await frame;
        socket.close();
        expect(snapshot).toContain("Fix the flaky test");

        if (kind === "image") {
          expect(snapshot).toContain(file.file);
          expect(snapshot).toContain('"type":"image"');
        } else {
          expect(snapshot).not.toContain(file.file);
          expect(snapshot).not.toContain('"type":"image"');
        }

        expect((await events()).filter((event) => event === "drained")).toEqual(["drained"]);
      },
      { timeout: 8000 },
    );
  });

  it("rejects files uploaded to another session without writing a row or create key", async () => {
    const file = await stored("first-other");
    const id = "first-unknown";
    const refused = await create(id, [file.file]);

    expect(refused.status).toBe(400);
    await refused.body?.cancel();
    await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
      expect(state.storage.sql.exec("SELECT id FROM sessions WHERE id = ?", id).toArray()).toEqual(
        [],
      );
      expect(state.storage.sql.exec("SELECT id FROM creates WHERE id = ?", id).toArray()).toEqual(
        [],
      );
    });
  });

  it("replays the same files and conflicts on different files", async () => {
    const id = "first-retry";
    const first = await stored(id);
    const other = await stored(id);
    const created = await create(id, [first.file]);
    const replayed = await create(id, [first.file]);
    const changed = await create(id, [other.file]);

    expect(created.status).toBe(202);
    expect(await created.json()).toEqual({ id, accepted: true });
    expect(replayed.status).toBe(202);
    expect(await replayed.json()).toEqual({ id, accepted: false });
    expect(changed.status).toBe(409);
    await changed.body?.cancel();
  });

  it("stores the legacy hash when no files are supplied", async () => {
    const id = "first-legacy";
    const response = await create(id);

    expect(response.status).toBe(202);
    await response.body?.cancel();

    const row = await runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
      state.storage.sql.exec("SELECT body FROM creates WHERE id = ?", id).one(),
    );

    expect(row.body).toBe("ae4c2fc3a69a2f73617281fd4b2ec8a954801f97c33adf6b7367f57a5358596f");
  });

  it("deletes all R2 files for a session without touching other sessions", async () => {
    const first = await stored("delete-a");
    const second = await stored("delete-a");
    const kept = await stored("delete-b");

    expect(await deleteFiles(env.FILES, "delete-a")).toBe(2);
    expect(await deleteFiles(env.FILES, "delete-a")).toBe(0);
    expect(await env.FILES.head(keyOf("delete-a", first.file))).toBeNull();
    expect(await env.FILES.head(keyOf("delete-a", second.file))).toBeNull();
    expect(await env.FILES.head(keyOf("delete-b", kept.file))).not.toBeNull();
  });
});
