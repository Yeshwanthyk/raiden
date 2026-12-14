import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { CLOUDFLARE_WORKERS_AI_MODELS } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai.models";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { OPENCODE_GO_MODELS } from "@earendil-works/pi-ai/providers/opencode-go.models";
import { Schema } from "effect";
import { sha } from "./oci.ts";
import code from "./claude/code.json" with { type: "json" };
import manifest from "../package.json" with { type: "json" };
import { DEFAULT_MODEL, Effort } from "../src/providers/contract.ts";

const byId = new Intl.Collator("en", { numeric: true });

const choices = (catalog: Readonly<Record<string, Model<Api>>>) =>
  Object.values(catalog)
    .filter(({ id }) => !/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u.test(id))
    .toSorted((a, b) => byId.compare(b.id, a.id))
    .flatMap((model) => {
      const efforts = getSupportedThinkingLevels(model).filter(Schema.is(Effort));

      return efforts.length === 0 ? [] : [{ id: model.id, efforts }];
    });

const workers = choices(CLOUDFLARE_WORKERS_AI_MODELS).filter(
  ({ id }) =>
    id.startsWith("@cf/") &&
    ![
      "@cf/moonshotai/kimi-k2.6",
      "@cf/moonshotai/kimi-k2.7-code",
      "@cf/zai-org/glm-5.3-flash",
    ].includes(id),
);

const models = {
  cloudflare: workers.toSorted(
    (a, b) => Number(b.id === DEFAULT_MODEL.id) - Number(a.id === DEFAULT_MODEL.id),
  ),
  chatgpt: choices(OPENAI_CODEX_MODELS),
  go: choices(OPENCODE_GO_MODELS),
  anthropic: choices(ANTHROPIC_MODELS),
};

const version = manifest.devDependencies["@anthropic-ai/claude-agent-sdk"];

if (version !== code.version) {
  const dir = mkdtempSync(join(tmpdir(), "raiden-claude-"));

  try {
    execFileSync("npm", [
      "pack",
      "--silent",
      "--ignore-scripts",
      "--pack-destination",
      dir,
      `@anthropic-ai/claude-agent-sdk-linux-x64@${version}`,
    ]);

    const digest = sha(
      readFileSync(join(dir, `anthropic-ai-claude-agent-sdk-linux-x64-${version}.tgz`)),
    );

    writeFileSync("deploy/claude/code.json", JSON.stringify({ version, digest }, null, 2) + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const file = "src/providers/models.ts";

writeFileSync(file, `export const catalog = ${JSON.stringify(models)} as const;\n`);

execFileSync("pnpm", ["exec", "oxfmt", "--write", file]);
