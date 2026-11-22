import { SELF } from "cloudflare:test";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://raiden.test";

const Stored = Schema.Struct({
  kind: Schema.Literal("image"),
  file: Schema.String,
  type: Schema.String,
  name: Schema.String,
  bytes: Schema.Number,
});

const PNG = new Uint8Array(new ArrayBuffer(300)).map((_, index) => index % 256);

const upload = (session: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>) =>
  SELF.fetch(`${ORIGIN}/api/sessions/${session}/files`, { method: "POST", headers, body });

const stored = async (session: string) => {
  const response = await upload(session, PNG, {
    "content-type": "image/png",
    "content-length": String(PNG.length),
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
