import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { pushes } from "./tools/model/github.ts";
import { scripted } from "./tools/model/scripted.ts";
import { sandboxes } from "./tools/sandbox/host.ts";

const sandbox = sandboxes(pushes);

const OWNER = "owner@raiden.test";

const unitSources = [
  "src/**/fold*.test.ts",
  "src/access/access.test.ts",
  "src/browse/snapshot.test.ts",
  "src/browse/steps.test.ts",
  "src/protocol/*.test.ts",
  "src/session/exec.test.ts",
  "src/session/memory/checkpoint.test.ts",
  "src/session/memory/project.test.ts",
  "src/session/models.test.ts",
  "src/session/read.test.ts",
  "src/session/subagents.test.ts",
  "src/session/words.test.ts",
  "src/skills/collect.test.ts",
  "src/skills/frontmatter.test.ts",
  "src/ui/box-snapshot.test.ts",
  "src/ui/share.test.ts",
  "src/ui/offline.test.ts",
];

export default defineConfig({
  test: {
    maxWorkers: 2,
    projects: [
      {
        test: {
          name: "lint-rules",
          globals: true,
          include: ["tools/oxlint/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "unit",
          include: [
            ...unitSources,
            "src/ui/*.test.tsx",
            "deploy/**/*.test.ts",
            "cli/*.test.ts",
            "eval/*.test.ts",
            "scripts/*.test.ts",
          ],
        },
      },
      {
        plugins: [
          cloudflareTest({
            main: "./tools/sandbox/worker.ts",
            remoteBindings: false,
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              outboundService: async (request) => {
                const body = await request.arrayBuffer();

                return (
                  (await sandbox(new URL(request.url), body)) ??
                  scripted({
                    url: request.url,
                    method: request.method,
                    headers: request.headers,
                    body,
                  })
                );
              },
              bindings: {
                RAIDEN_DEV: "1",
                RAIDEN_OPTMEM_TEST: process.env.RAIDEN_OPTMEM_TEST ? "1" : "0",
                RAIDEN_SUPERVISE: process.env.RAIDEN_SUPERVISE ?? "0",
                RAIDEN_REPORT_RETRY: process.env.RAIDEN_REPORT_RETRY ?? "0",
                RAIDEN_PROBE_GO: process.env.RAIDEN_PROBE_GO ?? "0",
                RAIDEN_DEV_EMAIL: OWNER,
                ACCESS_EMAILS: OWNER,
                APP_ORIGIN: "https://raiden.test",
                PREVIEW_SUFFIX: ".preview.raiden.test",
                PREVIEW_SECRET: "raiden-test-preview-secret",
              },
            },
          }),
        ],
        test: {
          name: "contract",
          fsModuleCache: false,
          setupFiles: ["./src/session/git.setup.ts"],
          include: process.env.RAIDEN_SIM === "1" ? ["src/home/crew.sim.ts"] : ["src/**/*.test.ts"],
          exclude: unitSources,
        },
      },
    ],
  },
});
