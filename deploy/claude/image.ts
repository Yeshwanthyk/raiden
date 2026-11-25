import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";
import {
  assemble,
  BASE,
  fetched,
  layerOf,
  open,
  pinned,
  pulled,
  sha,
  TAR_GZIP,
  tar,
  utf8,
} from "../oci.ts";

const REPOSITORY = "raiden/claude";

const SLIM = {
  ...BASE,
  manifest: "sha256:9ae0ccefe9959b44ae8325ba2099ec77d670e8edfce3770d364d425fc1df7d87",
};

const CLAUDE_CODE = {
  url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.332.tgz",
  digest: "sha256:e56d25934eb652425f593f784b949c9d6ae0817b9b0cb1b495acbfa934fb99ee",
};

const MAX_BINARY_BYTES = 512 * 1024 * 1024;

const bridgeLayer = async () => {
  const bundle = await rolldown({
    input: join(import.meta.dirname, "main.ts"),
    cwd: join(import.meta.dirname, "../.."),
    platform: "node",
  });

  const { output } = await bundle.generate({
    format: "esm",
    minify: true,
    codeSplitting: false,
  });

  return tar([
    { path: "srv/", mode: 0o755 },
    { path: "srv/claude.mjs", mode: 0o644, body: utf8(output[0].code) },
  ]);
};

const claudeLayer = async () => {
  const archive = pinned(
    await fetched(CLAUDE_CODE.url, {}, "claude"),
    CLAUDE_CODE.digest,
    "claude",
  );

  const binary = new Uint8Array(
    execFileSync("tar", ["-xOzf", "-", "package/claude"], {
      input: archive,
      maxBuffer: MAX_BINARY_BYTES,
    }),
  );

  const raw = tar([
    { path: "package/", mode: 0o755 },
    { path: "package/claude", mode: 0o755, body: binary },
  ]);

  const compressed = new Uint8Array(gzipSync(raw, { level: 1 }));

  compressed[9] = 3;

  const digest = sha(compressed);

  return {
    layers: [{ mediaType: TAR_GZIP, digest, size: compressed.byteLength }],
    diffIds: [sha(raw)],
    blob: async () => compressed,
  };
};

export const claudeImage = async () => {
  const [base, claude, bridge] = await Promise.all([open(SLIM), claudeLayer(), bridgeLayer()]);

  return assemble(REPOSITORY, [pulled(base), claude, layerOf(bridge)], {
    Env: base.config.config.Env,
    Entrypoint: ["node", "/srv/claude.mjs"],
    WorkingDir: "/srv",
  });
};
