import { join } from "node:path";
import { rolldown } from "rolldown";
import {
  assemble,
  BASE,
  fetched,
  layerOf,
  open,
  pinned,
  pulled,
  TAR_GZIP,
  tar,
  utf8,
} from "../oci.ts";

const REPOSITORY = "raiden/claude";

const CLAUDE_CODE = {
  url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.332.tgz",
  digest: "sha256:e56d25934eb652425f593f784b949c9d6ae0817b9b0cb1b495acbfa934fb99ee",
  diffId: "sha256:edeb54cb6668f9af3f4ef50d4e4102523f2787dc14b95da708131d122369dfdb",
  size: 186_117_264,
};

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

const claudeCode = {
  layers: [{ mediaType: TAR_GZIP, digest: CLAUDE_CODE.digest, size: CLAUDE_CODE.size }],
  diffIds: [CLAUDE_CODE.diffId],
  blob: async () =>
    pinned(await fetched(CLAUDE_CODE.url, {}, "claude"), CLAUDE_CODE.digest, "claude"),
};

export const claudeImage = async () => {
  const base = await open(BASE);

  return assemble(REPOSITORY, [pulled(base), claudeCode, layerOf(await bridgeLayer())], {
    Env: base.config.config.Env,
    Entrypoint: ["node", "/srv/claude.mjs"],
    WorkingDir: "/srv",
  });
};
