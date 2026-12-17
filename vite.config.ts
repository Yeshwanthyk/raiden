import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command, isPreview }) => {
  const local = command === "serve" && !isPreview && process.env.RAIDEN_LOCAL === "1";

  const state = process.env.RAIDEN_LOCAL_STATE ?? join(homedir(), ".local", "share", "raiden");

  if (local) {
    mkdirSync(state, { recursive: true, mode: 0o700 });
  }

  return {
    optimizeDeps: { entries: ["index.html"] },
    plugins: [
      react(),
      cloudflare(
        local
          ? {
              remoteBindings: false,
              inspectorPort: false,
              persistState: { path: state },
              config: () => ({
                vars: {
                  RAIDEN_DEV: "1",
                  RAIDEN_DEV_EMAIL: "local@localhost",
                  ACCESS_EMAILS: "local@localhost",
                  RAIDEN_LOCAL: "1",
                },
              }),
            }
          : { remoteBindings: process.env.RAIDEN_OFFLINE !== "1" },
      ),
    ],
  };
});
