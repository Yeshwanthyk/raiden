import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const OWNER = "owner@raiden.test";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "src/**/fold*.test.ts",
            "src/session/exec.test.ts",
            "src/ui/*.test.tsx",
            "tools/oxlint/raiden/*.test.ts",
            "deploy/*.test.ts",
            "cli/*.test.ts",
          ],
        },
      },
      {
        plugins: [
          cloudflareTest({
            remoteBindings: false,
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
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
          setupFiles: ["src/session/git.setup.ts"],
          fsModuleCache: false,
          setupFiles: ["./src/session/git.setup.ts"],
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/fold*.test.ts", "src/session/exec.test.ts"],
        },
      },
    ],
  },
});
