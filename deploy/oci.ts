import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Option, Schema } from "effect";

export const BASE = {
  registry: "https://registry-1.docker.io",
  token:
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull",
  repo: "library/node",
  manifest: "sha256:8f1d271ca61e791efefc22fadb5c2ce47c4fcfec74c93fcbe99b94fe85536e32",
};

const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";

const OCI_CONFIG = "application/vnd.oci.image.config.v1+json";

const TAR = "application/vnd.oci.image.layer.v1.tar";

export const TAR_GZIP = "application/vnd.oci.image.layer.v1.tar+gzip";

const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

const Descriptor = Schema.Struct({
  mediaType: Schema.String,
  digest: Digest,
  size: Schema.Number,
});

const CachedLayer = Schema.fromJsonString(Schema.Struct({ layer: Descriptor, diffId: Digest }));

const Manifest = Schema.fromJsonString(
  Schema.Struct({ config: Descriptor, layers: Schema.Array(Descriptor) }),
);

const Config = Schema.fromJsonString(
  Schema.Struct({
    architecture: Schema.Literal("amd64"),
    os: Schema.Literal("linux"),
    config: Schema.Struct({ Env: Schema.Array(Schema.String) }),
    rootfs: Schema.Struct({ diff_ids: Schema.Array(Schema.String) }),
  }),
);

const Token = Schema.fromJsonString(Schema.Struct({ token: Schema.String }));

const Credentials = Schema.fromJsonString(
  Schema.Struct({
    success: Schema.Literal(true),
    result: Schema.Struct({ username: Schema.String, password: Schema.String }),
  }),
);

export const sha = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export const utf8 = (value: string) => new TextEncoder().encode(value);

export const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const cachePath = (...parts: ReadonlyArray<string>) =>
  join(
    process.env.RAIDEN_IMAGE_CACHE ?? join(import.meta.dirname, "../work/image-cache"),
    ...parts,
  );

const readCached = async (digest: string) => {
  const bytes = await readFile(cachePath("blobs", digest)).catch(() => undefined);

  return bytes !== undefined && sha(bytes) === digest ? new Uint8Array(bytes) : undefined;
};

const writeCached = async (file: string, bytes: Uint8Array) => {
  await mkdir(dirname(file), { recursive: true });

  const next = `${file}.${randomUUID()}`;

  try {
    await writeFile(next, bytes, { flag: "wx" });
    await rename(next, file);
  } finally {
    await rm(next, { force: true });
  }
};

export const fetched = async (
  url: string,
  headers: Record<string, string>,
  step: string,
  digest?: string,
) => {
  if (digest !== undefined) {
    const cached = await readCached(digest);

    if (cached !== undefined) {
      process.stderr.write(`cached ${step} ${digest}\n`);

      return cached;
    }
  }

  const response = await fetch(url, { headers });

  if (response.status !== 200) {
    throw new Error(`${step}: ${url} answered ${response.status}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());

  if (digest !== undefined) {
    pinned(bytes, digest, step);
    await writeCached(cachePath("blobs", digest), bytes);
  }

  process.stderr.write(`fetched ${step} ${url}\n`);

  return bytes;
};

export const pinned = (bytes: Uint8Array, digest: string, step: string) => {
  if (sha(bytes) !== digest) {
    throw new Error(`${step}: content does not match ${digest}`);
  }

  return bytes;
};

type Source = typeof BASE;

export const open = async (source: Source) => {
  const { token } = Schema.decodeUnknownSync(Token)(text(await fetched(source.token, {}, "token")));
  const headers = { authorization: `Bearer ${token}`, accept: OCI_MANIFEST };

  const blob = async (digest: string) =>
    fetched(`${source.registry}/v2/${source.repo}/blobs/${digest}`, headers, "blob", digest);

  const manifest = Schema.decodeUnknownSync(Manifest)(
    text(
      await fetched(
        `${source.registry}/v2/${source.repo}/manifests/${source.manifest}`,
        headers,
        "manifest",
        source.manifest,
      ),
    ),
  );

  const config = Schema.decodeUnknownSync(Config)(text(await blob(manifest.config.digest)));

  return { manifest, config, blob };
};

const octal = (value: number, width: number) => `${value.toString(8).padStart(width - 1, "0")}\0`;

type Entry = { path: string; mode: number; body?: Uint8Array; link?: string };

const header = (entry: Entry) => {
  const block = new Uint8Array(512);
  const put = (value: string, at: number) => block.set(new TextEncoder().encode(value), at);
  const type = entry.link === undefined ? (entry.body === undefined ? "5" : "0") : "2";

  put(entry.path, 0);
  put(octal(entry.mode, 8), 100);
  put(octal(0, 8), 108);
  put(octal(0, 8), 116);
  put(octal(entry.body?.byteLength ?? 0, 12), 124);
  put(octal(0, 12), 136);
  put("        ", 148);
  put(type, 156);
  put(entry.link ?? "", 157);
  put("ustar\u000000", 257);
  put("root", 265);
  put("root", 297);
  put(
    octal(
      block.reduce((sum, byte) => sum + byte, 0),
      7,
    ),
    148,
  );

  return block;
};

export const tar = (entries: ReadonlyArray<Entry>) => {
  const parts = entries.flatMap((entry) => {
    const body = entry.body ?? new Uint8Array(0);
    const pad = new Uint8Array((512 - (body.byteLength % 512)) % 512);

    return [header(entry), body, pad];
  });

  return new Uint8Array(Buffer.concat([...parts, new Uint8Array(1024)]));
};

export const layerOf = (bytes: Uint8Array) => ({
  layers: [{ mediaType: TAR, digest: sha(bytes), size: bytes.byteLength }],
  diffIds: [sha(bytes)],
  blob: async () => bytes,
});

export const cachedLayer = async (
  inputs: ReadonlyArray<string>,
  build: () => Promise<{ raw: Uint8Array; compressed: Uint8Array }>,
) => {
  const key = sha(utf8(JSON.stringify([...inputs, process.versions.zlib])));
  const file = cachePath("layers", `${key}.json`);
  const saved = await readFile(file, "utf8").catch(() => "");
  const decoded = Schema.decodeUnknownOption(CachedLayer)(saved);

  if (Option.isSome(decoded)) {
    const { layer, diffId } = decoded.value;
    const bytes = await readCached(layer.digest);

    if (bytes !== undefined && bytes.byteLength === layer.size && layer.mediaType === TAR_GZIP) {
      process.stderr.write(`cached layer ${key}\n`);

      return { layers: [layer], diffIds: [diffId], blob: async () => bytes };
    }
  }

  const { raw, compressed } = await build();
  const layer = { mediaType: TAR_GZIP, digest: sha(compressed), size: compressed.byteLength };
  const diffId = sha(raw);

  await writeCached(cachePath("blobs", layer.digest), compressed);
  await writeCached(file, utf8(JSON.stringify({ layer, diffId })));
  process.stderr.write(`built layer ${key}\n`);

  return { layers: [layer], diffIds: [diffId], blob: async () => compressed };
};

export const pulled = ({ manifest, config, blob }: Awaited<ReturnType<typeof open>>) => ({
  layers: manifest.layers,
  diffIds: config.rootfs.diff_ids,
  blob,
});

type Part = ReturnType<typeof pulled> | ReturnType<typeof layerOf>;

export const assemble = (
  repository: string,
  parts: ReadonlyArray<Part>,
  run: { Env: ReadonlyArray<string>; Entrypoint: ReadonlyArray<string>; WorkingDir: string },
) => {
  const config = new TextEncoder().encode(
    JSON.stringify({
      architecture: "amd64",
      os: "linux",
      config: { Env: run.Env, Entrypoint: run.Entrypoint, WorkingDir: run.WorkingDir },
      rootfs: { type: "layers", diff_ids: parts.flatMap((part) => part.diffIds) },
    }),
  );

  const manifest = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_MANIFEST,
      config: { mediaType: OCI_CONFIG, digest: sha(config), size: config.byteLength },
      layers: parts.flatMap((part) => part.layers),
    }),
  );

  const blobs = new Map<string, () => Promise<Uint8Array>>([
    ...parts.flatMap((part) =>
      part.layers.map(({ digest }) => [digest, async () => part.blob(digest)] as const),
    ),
    [sha(config), async () => config],
  ]);

  const digest = sha(manifest);

  return {
    repository,
    manifest,
    digest,
    blobs,
    reference: `registry.cloudflare.com/${repository}@${digest}`,
  };
};

const expect = (response: Response, status: number, step: string) => {
  if (response.status !== status) {
    throw new Error(`${step} answered ${response.status}`);
  }

  return response;
};

export const push = async (image: ReturnType<typeof assemble>) => {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;

  if (!account || !token) {
    throw new Error("Publishing an image needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
  }

  const issued = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/containers/registries/registry.cloudflare.com/credentials`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ expiration_minutes: 10, permissions: ["pull", "push"] }),
    },
  );

  const { result } = Schema.decodeUnknownSync(Credentials)(await issued.text());
  const target = `https://registry.cloudflare.com/v2/${account}/${image.repository}/`;
  const authorization = `Basic ${btoa(`${result.username}:${result.password}`)}`;

  const send = async (method: string, path: string | URL, body?: Uint8Array, type?: string) => {
    const headers = new Headers({ authorization });

    if (type !== undefined) {
      headers.set("content-type", type);
    }

    return fetch(new URL(path, target), { method, headers, body: body ?? null });
  };

  for (const [digest, load] of image.blobs) {
    const head = await send("HEAD", `blobs/${digest}`);

    if (head.status === 200) {
      process.stdout.write(`skip ${digest}\n`);
      continue;
    }

    expect(head, 404, "head blob");

    const location = expect(await send("POST", "blobs/uploads/"), 202, "begin blob").headers.get(
      "location",
    );

    if (location === null) {
      throw new Error("begin blob gave no upload location");
    }

    const upload = new URL(location, target);

    upload.searchParams.set("digest", digest);
    expect(await send("PUT", upload, await load(), "application/octet-stream"), 201, "push blob");
    process.stdout.write(`pushed ${digest}\n`);
  }

  expect(
    await send("PUT", `manifests/${image.digest}`, image.manifest, OCI_MANIFEST),
    201,
    "push manifest",
  );

  const head = expect(await send("HEAD", `manifests/${image.digest}`), 200, "head manifest");

  if (head.headers.get("docker-content-digest") !== image.digest) {
    throw new Error("the registry holds a different manifest");
  }
};
