import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeImage } from "./claude/image.ts";
import {
  assemble,
  BASE,
  fetched,
  layerOf,
  open,
  pinned,
  pulled,
  push,
  tar,
  text,
  utf8,
} from "./oci.ts";

const SANDBOX = "raiden/sandbox";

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

const root = join(import.meta.dirname, "..");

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

const sandbox = async () => {
  const base = await open(BASE);

  return assemble(
    SANDBOX,
    [pulled(base), pulled(await open(COMPUTERD)), layerOf(await fuseLayer())],
    {
      Env: [...base.config.config.Env, "PORT=8080", "MOUNT_POINT=/workspace", "FUSE_MOUNT=auto"],
      Entrypoint: ["/usr/local/bin/computerd"],
      WorkingDir: "/workspace",
    },
  );
};

const images = [await sandbox(), await claudeImage()];

const pins = readFileSync(join(root, "wrangler.jsonc"), "utf8");

const drifted = images.filter((image) => !pins.includes(image.reference));

if (process.argv.includes("--digest")) {
  process.stdout.write(images.map((image) => `${image.reference}\n`).join(""));
} else if (drifted.length > 0) {
  throw new Error(
    `wrangler.jsonc does not pin ${drifted.map((image) => image.reference).join(" and ")}; the image inputs changed.`,
  );
} else {
  for (const image of images) {
    await push(image);
    process.stdout.write(`published ${image.reference}\n`);
  }
}
