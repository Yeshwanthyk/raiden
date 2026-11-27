import { createCloudflarePhotonImages } from "@earendil-works/pi-durable/images/cloudflare";
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { limitsFor, userInput } from "./fit.ts";
import { IMAGE_BUDGET, MAX_IMAGES, MAX_TEXT_CHARS, ROW_BYTES } from "./media.ts";

const CRC = Array.from({ length: 256 }, (_, index) => {
  let crc = index;

  for (let bit = 0; bit < 8; bit += 1) {
    crc = crc & 1 ? 0xed_b8_83_20 ^ (crc >>> 1) : crc >>> 1;
  }

  return crc >>> 0;
});

const crc32 = (bytes: Uint8Array) => {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc = (CRC[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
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

type Picture = { readonly width: number; readonly height: number; readonly seed: number };

const png = async ({ width, height, seed }: Picture) => {
  const raw = new Uint8Array((width * 3 + 1) * height);

  let state = seed >>> 0 || 1;

  for (let index = 0; index < raw.length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    raw[index] = index % (width * 3 + 1) === 0 ? 0 : state & 0xff;
  }

  const header = joined([word(width), word(height), Uint8Array.of(8, 2, 0, 0, 0)]);

  return joined([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", header),
    chunk("IDAT", await deflate(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
};

const picture = (limit: number) =>
  fc
    .record({
      width: fc.integer({ min: 600, max: 2600 }),
      percent: fc.integer({ min: 50, max: 150 }),
      seed: fc.integer({ min: 1, max: 2 ** 31 - 1 }),
    })
    .map(
      ({ width, percent, seed }) =>
        ({
          width,
          height: Math.ceil((limit * percent) / 100 / 3 / width),
          seed,
        }) satisfies Picture,
    );

const pictures = fc
  .integer({ min: 1, max: MAX_IMAGES })
  .chain((count) =>
    fc.array(picture(limitsFor(count).maxBytes), { minLength: count, maxLength: count }),
  );

const processor = createCloudflarePhotonImages();

const WORST_TEXT = "\u0000".repeat(MAX_TEXT_CHARS);

const originalsFor = (drawn: ReadonlyArray<Picture>) =>
  Promise.all(
    drawn.map(async (each, index) => ({
      tile: {
        kind: "image",
        file: index.toString(16).padStart(32, "0"),
        type: "image/png",
        name: `noise-${index}.png`,
      } as const,
      bytes: await png(each),
    })),
  );

const fits = async (originals: Awaited<ReturnType<typeof originalsFor>>) => {
  const input = await userInput(WORST_TEXT, originals, processor);

  const images = input.flatMap((part) => (part.type === "image" ? [part.data.length] : []));

  const row = new TextEncoder().encode(
    JSON.stringify({ role: "user", content: input, timestamp: Date.now() }),
  ).length;

  expect(images.reduce((total, size) => total + size, 0)).toBeLessThanOrEqual(IMAGE_BUDGET);
  expect(images).toHaveLength(originals.length);
  expect(row).toBeLessThan(ROW_BYTES);
};

describe("a message's images", () => {
  it("shares one budget across the images", () => {
    for (let count = 1; count <= MAX_IMAGES; count += 1) {
      expect(limitsFor(count).maxBytes * count).toBeLessThanOrEqual(IMAGE_BUDGET);
    }
  });

  it("stays under the Durable Object row limit after base64", async () => {
    await fc.assert(
      fc.asyncProperty(pictures, async (drawn) => fits(await originalsFor(drawn))),
      { numRuns: 3 },
    );
  });

  describe("one image six times over its byte limit", () => {
    let originals: Awaited<ReturnType<typeof originalsFor>>;

    beforeAll(async () => {
      const limit = limitsFor(1).maxBytes;
      originals = await originalsFor([
        { width: 3000, height: Math.ceil((limit * 6) / 3 / 3000), seed: 7 },
      ]);
    });

    it("fits within the row budget", async () => {
      await fits(originals);
    });
  });
});
