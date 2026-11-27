import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { pushes } from "./tools/model/github.ts";
import { scripted } from "./tools/model/scripted.ts";
import { sandboxes } from "./tools/sandbox/host.ts";

const sandbox = sandboxes(pushes);

const OWNER = "owner@raiden.test";

export default defineConfig({
  test: {
    maxWorkers: 2,
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "src/**/fold*.test.ts",
            "src/session/exec.test.ts",
            "src/ui/*.test.tsx",
            "tools/oxlint/raiden/*.test.ts",
            "deploy/**/*.test.ts",
            "cli/*.test.ts",
            "eval/*.test.ts",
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
                RAIDEN_DEV_EMAIL: OWNER,
                ACCESS_EMAILS: OWNER,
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
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/fold*.test.ts", "src/session/exec.test.ts"],
        },
      },
    ],
  },
});
