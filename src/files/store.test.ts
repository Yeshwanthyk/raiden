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
