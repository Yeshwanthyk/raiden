import { Effect, Layer, Schema } from "effect";
import { openEdge } from "../core/edge.ts";
import type { Refusable } from "../core/edge.ts";
import type { Original } from "./fit.ts";
import { imageHeader, MAX_IMAGE_PIXELS } from "./header.ts";
import { baseType, kindOf, MAX_FILE_BYTES } from "./media.ts";
import type { Tile } from "./media.ts";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const NAME_CHARS = 120;

export class NotMedia extends Schema.TaggedError<NotMedia>()("NotMedia", {}) implements Refusable {
  get refusal() {
    return {
      status: 415,
      message: "Attach a JPEG, PNG, WebP or GIF image, or an MP4, WebM or QuickTime video.",
    } as const;
  }
}

export class BadSize extends Schema.TaggedError<BadSize>()("BadSize", {}) implements Refusable {
  get refusal() {
    return {
      status: 413,
      message: "Send the file with its Content-Length: images up to 20 MiB, videos up to 95 MiB.",
    } as const;
  }
}

export class TooManyPixels
  extends Schema.TaggedError<TooManyPixels>()("TooManyPixels", {
    width: Schema.Number,
    height: Schema.Number,
  })
  implements Refusable
{
  get refusal() {
    return {
      status: 422,
      message: `This image is ${this.width}×${this.height}; raiden takes images up to 16 megapixels. Resize it and attach it again.`,
    } as const;
  }
}

export class StoreFailed
  extends Schema.TaggedError<StoreFailed>()("StoreFailed", { cause: Schema.Defect() })
  implements Refusable
{
  get refusal() {
    return { status: 503, message: "raiden couldn't store the file; try again." } as const;
  }
}

export type Capture = {
  readonly bytes: Uint8Array;
  readonly type: "image/png" | "video/webm";
  readonly name: string;
};

export const keyOf = (session: string, file: string) => `sessions/${session}/${file}`;

const fileId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const nameOf = (header: string | null, fallback: string) =>
  Effect.try(() => decodeURIComponent(header ?? "")).pipe(
    Effect.map((name) => name.trim().slice(0, NAME_CHARS) || fallback),
    Effect.orElseSucceed(() => fallback),
  );

const upload = (request: Request, bucket: R2Bucket, session: string) =>
  Effect.gen(function* () {
    const type = baseType(request.headers.get("content-type") ?? "");

    const kind = kindOf(type);

    if (kind === undefined) {
      return yield* new NotMedia();
    }

    const bytes = Number(request.headers.get("content-length"));

    const most = kind === "image" ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;

    const body = request.body;

    if (!Number.isInteger(bytes) || bytes < 1 || bytes > most || body === null) {
      return yield* new BadSize();
    }

    const name = yield* nameOf(request.headers.get("x-file-name"), kind);

    const sized = body.pipeThrough(new FixedLengthStream(bytes));

    const image =
      kind === "image"
        ? yield* Effect.tryPromise({
            try: async () => new Uint8Array(await new Response(sized).arrayBuffer()),
            catch: () => new BadSize(),
          })
        : undefined;

    const header = image === undefined ? undefined : imageHeader(image);

    if (image !== undefined && header === undefined) {
      return yield* new NotMedia();
    }

    if (header !== undefined && header.width * header.height > MAX_IMAGE_PIXELS) {
      return yield* new TooManyPixels({ width: header.width, height: header.height });
    }

    const stored = header?.type ?? type;

    const file = fileId();

    yield* Effect.tryPromise({
      try: () =>
        bucket.put(keyOf(session, file), image ?? sized, {
          httpMetadata: { contentType: stored },
          customMetadata: { name },
        }),
      catch: (cause) => new StoreFailed({ cause }),
    });

    const tile = { kind, file, type: stored, name } satisfies Tile;

    return { ...tile, bytes };
  });

const accept = async (request: Request, bucket: R2Bucket, session: string) => {
  const edge = openEdge(Layer.empty);

  try {
    return await edge.runPromise(
      upload(request, bucket, session).pipe(
        Effect.match({
          onSuccess: (stored) => Response.json(stored, { status: 201 }),
          onFailure: (refused) =>
            Response.json({ error: refused.refusal.message }, { status: refused.refusal.status }),
        }),
      ),
    );
  } finally {
    await edge.dispose();
  }
};

export const rangeFor = (header: string, size: number) => {
  const asked = /^bytes=(\d*)-(\d*)$/u.exec(header);

  const [, from = "", to = ""] = asked ?? [];

  const start = from === "" ? Math.max(0, size - Number(to)) : Number(from);

  const end = from === "" || to === "" ? size - 1 : Math.min(Number(to), size - 1);

  return asked === null ||
    (from === "" && to === "") ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
    ? undefined
    : { offset: start, length: end - start + 1 };
};

const NOT_FOUND = () => Response.json({ error: "Not found." }, { status: 404 });

const download = async (request: Request, bucket: R2Bucket, session: string, file: string) => {
  const key = keyOf(session, file);

  const asked = request.headers.get("Range");

  const head = asked === null ? null : await bucket.head(key);

  const range = head === null || asked === null ? undefined : rangeFor(asked, head.size);

  if (head !== null && range === undefined) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${head.size}`, "Accept-Ranges": "bytes" },
    });
  }

  const object = await bucket.get(key, range === undefined ? {} : { range });

  if (object === null) {
    return NOT_FOUND();
  }

  const headers = new Headers({
    "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=31536000, immutable",
  });

  if (range === undefined) {
    headers.set("Content-Length", String(object.size));

    return new Response(object.body, { headers });
  }

  headers.set(
    "Content-Range",
    `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`,
  );
  headers.set("Content-Length", String(range.length));

  return new Response(object.body, { status: 206, headers });
};

export const files = async (
  request: Request,
  bucket: R2Bucket,
  session: string,
  file: string | undefined,
) =>
  file === undefined && request.method === "POST"
    ? accept(request, bucket, session)
    : file !== undefined && (request.method === "GET" || request.method === "HEAD")
      ? download(request, bucket, session, file)
      : NOT_FOUND();

const originalOf = async (bucket: R2Bucket, session: string, file: string) => {
  const head = await bucket.head(keyOf(session, file));

  const type = head?.httpMetadata?.contentType ?? "";

  const kind = kindOf(type);

  if (head === null || kind === undefined) {
    return undefined;
  }

  const tile = { kind, file, type, name: head.customMetadata?.name ?? kind } satisfies Tile;

  if (kind === "video") {
    return { tile, bytes: new Uint8Array() } satisfies Original;
  }

  const object = await bucket.get(keyOf(session, file));

  return object === null
    ? undefined
    : ({ tile, bytes: new Uint8Array(await object.arrayBuffer()) } satisfies Original);
};

export const originals = async (
  bucket: R2Bucket,
  session: string,
  files: ReadonlyArray<string>,
) => {
  const found = await Promise.all(files.map(async (file) => originalOf(bucket, session, file)));

  const kept = found.flatMap((each) => (each === undefined ? [] : [each]));

  return kept.length === files.length ? kept : undefined;
};

export const callFile = async (session: string, callId: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${session}\n${callId}`)),
    ).slice(0, 16),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

export const readFile = async (bucket: R2Bucket, session: string, file: string) => {
  const object = await bucket.get(keyOf(session, file));

  return object === null ? undefined : new Uint8Array(await object.arrayBuffer());
};

export const saveCapture = async (
  bucket: R2Bucket,
  session: string,
  file: string,
  capture: Capture,
) => {
  await bucket.put(keyOf(session, file), capture.bytes, {
    httpMetadata: { contentType: capture.type },
    customMetadata: { name: capture.name },
  });
};

export const saveScreenshot = async (
  bucket: R2Bucket,
  session: string,
  file: string,
  png: Uint8Array,
) => saveCapture(bucket, session, file, { bytes: png, type: "image/png", name: "screenshot.png" });

const copyOne = async (bucket: R2Bucket, from: string, to: string) => {
  const object = await bucket.get(from);

  if (object === null) {
    return false;
  }

  const put: R2PutOptions = {};

  if (object.httpMetadata !== undefined) {
    put.httpMetadata = object.httpMetadata;
  }

  if (object.customMetadata !== undefined) {
    put.customMetadata = object.customMetadata;
  }

  await bucket.put(to, object.body, put);

  return true;
};

export const missingFiles = async (
  bucket: R2Bucket,
  session: string,
  files: ReadonlyArray<string>,
) => {
  const heads = await Promise.all(files.map(async (file) => bucket.head(keyOf(session, file))));

  return files.filter((_, index) => heads[index] === null);
};

export const copyListed = async (
  bucket: R2Bucket,
  from: string,
  to: string,
  files: ReadonlyArray<string>,
) => Promise.all(files.map(async (file) => copyOne(bucket, keyOf(from, file), keyOf(to, file))));

export const copyFiles = async (bucket: R2Bucket, from: string, to: string) => {
  const prefix = keyOf(from, "");

  let cursor: string | undefined;

  let copied = 0;

  do {
    const options: R2ListOptions = { prefix, include: ["httpMetadata", "customMetadata"] };

    if (cursor !== undefined) {
      options.cursor = cursor;
    }

    const listed = await bucket.list(options);

    for (const listedObject of listed.objects) {
      const moved = await copyOne(
        bucket,
        listedObject.key,
        keyOf(to, listedObject.key.slice(prefix.length)),
      );

      copied += moved ? 1 : 0;
    }

    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor !== undefined);

  return copied;
};

export const deleteFiles = async (bucket: R2Bucket, session: string) => {
  const prefix = keyOf(session, "");

  let cursor: string | undefined;

  let deleted = 0;

  do {
    const options: R2ListOptions = { prefix };

    if (cursor !== undefined) {
      options.cursor = cursor;
    }

    const listed = await bucket.list(options);

    const keys = listed.objects.map((object) => object.key);

    if (keys.length > 0) {
      await bucket.delete(keys);
      deleted += keys.length;
    }

    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor !== undefined);

  return deleted;
};
