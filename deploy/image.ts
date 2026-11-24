import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

const REPOSITORY = "raiden/sandbox";

const BASE = {
  registry: "https://registry-1.docker.io",
  token:
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull",
  repo: "library/node",
  manifest: "sha256:8f1d271ca61e791efefc22fadb5c2ce47c4fcfec74c93fcbe99b94fe85536e32",
};

const COMPUTERD = {
  registry: "https://ghcr.io",
  token: "https://ghcr.io/token?scope=repository:cloudflare/computer-computerd-linux-x64:pull",
  repo: "cloudflare/computer-computerd-linux-x64",
  manifest: "sha256:fe891bff39e7682530a15958a79772b9cba15289d4f610ef18d871b7afb2c988",
};

const DEBS = "https://deb.debian.org/debian/pool/main/f/fuse3";

const FUSE = {
  name: "fuse3_3.17.2-3_amd64.deb",
  sha256: "4866550a235224b538a66fcaf95c8a796b6968d21c6f231086e142350b302eea",
};

const LIBFUSE = {
  name: "libfuse3-4_3.17.2-3_amd64.deb",
  sha256: "92e2d521ff872755a13aa69dba7b24025a7dc0f0f5aa708c9a86cd3565f570da",
};

const COREPACK = "../lib/node_modules/corepack/dist";

const PNPM_STORE = "/var/cache/pnpm";

const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";

const OCI_CONFIG = "application/vnd.oci.image.config.v1+json";

const TAR = "application/vnd.oci.image.layer.v1.tar";

const root = join(import.meta.dirname, "..");

const Descriptor = Schema.Struct({
  mediaType: Schema.String,
  digest: Schema.String,
  size: Schema.Number,
});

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

const sha = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const utf8 = (value: string) => new TextEncoder().encode(value);

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const fetched = async (url: string, headers: Record<string, string>, step: string) => {
  const response = await fetch(url, { headers });

  if (response.status !== 200) {
    throw new Error(`${step}: ${url} answered ${response.status}`);
  }

  return new Uint8Array(await response.arrayBuffer());
};

const pinned = (bytes: Uint8Array, digest: string, step: string) => {
  if (sha(bytes) !== digest) {
    throw new Error(`${step}: content does not match ${digest}`);
  }

  return bytes;
};

type Source = typeof BASE;

const open = async (source: Source) => {
  const { token } = Schema.decodeUnknownSync(Token)(text(await fetched(source.token, {}, "token")));
  const headers = { authorization: `Bearer ${token}`, accept: OCI_MANIFEST };

  const blob = async (digest: string) =>
    pinned(
      await fetched(`${source.registry}/v2/${source.repo}/blobs/${digest}`, headers, "blob"),
      digest,
      "blob",
    );

  const manifest = Schema.decodeUnknownSync(Manifest)(
    text(
      pinned(
        await fetched(
          `${source.registry}/v2/${source.repo}/manifests/${source.manifest}`,
          headers,
          "manifest",
        ),
        source.manifest,
        "manifest",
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

const tar = (entries: ReadonlyArray<Entry>) => {
  const parts = entries.flatMap((entry) => {
    const body = entry.body ?? new Uint8Array(0);
    const pad = new Uint8Array((512 - (body.byteLength % 512)) % 512);

    return [header(entry), body, pad];
  });

  return new Uint8Array(Buffer.concat([...parts, new Uint8Array(1024)]));
};

const member = (deb: Uint8Array, path: string) => {
  const name = "data.tar.xz";
  let at = 8;

  while (at < deb.byteLength) {
    const head = text(deb.subarray(at, at + 60));
    const size = Number(head.slice(48, 58).trim());

    if (head.slice(0, 16).trim().replace(/\/$/u, "") === name) {
      return new Uint8Array(
        execFileSync("tar", ["-xOf", "-", path], { input: deb.subarray(at + 60, at + 60 + size) }),
      );
    }

    at += 60 + size + (size % 2);
  }

  throw new Error(`no ${name} in the package`);
};

const fuseLayer = async () => {
  const [fuse, lib] = await Promise.all(
    [FUSE, LIBFUSE].map(async (deb) =>
      pinned(await fetched(`${DEBS}/${deb.name}`, {}, "deb"), `sha256:${deb.sha256}`, "deb"),
    ),
  );

  if (fuse === undefined || lib === undefined) {
    throw new Error("missing fuse packages");
  }

  const libdir = "usr/lib/x86_64-linux-gnu/";

  return tar([
    { path: "etc/fuse.conf", mode: 0o644, body: member(fuse, "./etc/fuse.conf") },
    { path: "usr/bin/fusermount3", mode: 0o4755, body: member(fuse, "./usr/bin/fusermount3") },
    { path: "usr/sbin/mount.fuse3", mode: 0o755, body: member(fuse, "./usr/sbin/mount.fuse3") },
    {
      path: `${libdir}libfuse3.so.3.17.2`,
      mode: 0o644,
      body: member(lib, `./${libdir}libfuse3.so.3.17.2`),
    },
    { path: `${libdir}libfuse3.so.4`, mode: 0o777, link: "libfuse3.so.3.17.2" },
    { path: "workspace/", mode: 0o755 },
    { path: "usr/local/bin/pnpm", mode: 0o777, link: `${COREPACK}/pnpm.js` },
    { path: "usr/local/bin/pnpx", mode: 0o777, link: `${COREPACK}/pnpx.js` },
    { path: "root/.config/", mode: 0o755 },
    { path: "root/.config/pnpm/", mode: 0o755 },
    { path: "root/.config/pnpm/rc", mode: 0o644, body: utf8(`store-dir=${PNPM_STORE}\n`) },
    {
      path: "root/.config/pnpm/config.yaml",
      mode: 0o644,
      body: utf8(`storeDir: ${PNPM_STORE}\n`),
    },
  ]);
};

const assemble = async () => {
  const base = await open(BASE);
  const computerd = await open(COMPUTERD);
  const fuse = await fuseLayer();
  const layer = { mediaType: TAR, digest: sha(fuse), size: fuse.byteLength };

  const config = new TextEncoder().encode(
    JSON.stringify({
      architecture: "amd64",
      os: "linux",
      config: {
        Env: [...base.config.config.Env, "PORT=8080", "MOUNT_POINT=/workspace", "FUSE_MOUNT=auto"],
        Entrypoint: ["/usr/local/bin/computerd"],
        WorkingDir: "/workspace",
      },
      rootfs: {
        type: "layers",
        diff_ids: [
          ...base.config.rootfs.diff_ids,
          ...computerd.config.rootfs.diff_ids,
          layer.digest,
        ],
      },
    }),
  );

  const layers = [...base.manifest.layers, ...computerd.manifest.layers, layer];

  const manifest = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: OCI_MANIFEST,
      config: { mediaType: OCI_CONFIG, digest: sha(config), size: config.byteLength },
      layers,
    }),
  );

  const blobs = new Map<string, () => Promise<Uint8Array>>([
    ...base.manifest.layers.map(
      (blob) => [blob.digest, async () => base.blob(blob.digest)] as const,
    ),
    ...computerd.manifest.layers.map(
      (blob) => [blob.digest, async () => computerd.blob(blob.digest)] as const,
    ),
    [layer.digest, async () => fuse],
    [sha(config), async () => config],
  ]);

  return { manifest, digest: sha(manifest), blobs };
};

const expect = (response: Response, status: number, step: string) => {
  if (response.status !== status) {
    throw new Error(`${step} answered ${response.status}`);
  }

  return response;
};

const push = async (image: Awaited<ReturnType<typeof assemble>>) => {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;

  if (!account || !token) {
    throw new Error("deploy/image.ts needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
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
  const target = `https://registry.cloudflare.com/v2/${account}/${REPOSITORY}/`;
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

const image = await assemble();

const reference = `registry.cloudflare.com/${REPOSITORY}@${image.digest}`;

if (process.argv.includes("--digest")) {
  process.stdout.write(`${reference}\n`);
} else if (readFileSync(join(root, "wrangler.jsonc"), "utf8").includes(reference)) {
  await push(image);
  process.stdout.write(`published ${reference}\n`);
} else {
  throw new Error(`wrangler.jsonc does not pin ${reference}; the image inputs changed.`);
}
