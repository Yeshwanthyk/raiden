import { once } from "node:events";
import { join } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import type { WorkerConfig } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";

export const HOST = "127.0.0.1";

type Config = Partial<Pick<WorkerConfig, "main" | "vars" | "containers">>;

export const serve = async (port: number, state: string, config: () => Config) => {
  process.env["CLOUDFLARE_ENV"] = "";

  const server = await createServer({
    configFile: false,
    logLevel: "error",
    cacheDir: join(state, "vite"),
    optimizeDeps: { entries: ["index.html"] },
    server: { host: HOST, port, strictPort: true },
    plugins: [
      react(),
      cloudflare({
        remoteBindings: false,
        inspectorPort: false,
        persistState: { path: join(state, "raiden") },
        config: () => {
          const { vars, ...rest } = config();

          return {
            ...rest,
            vars: {
              RAIDEN_DEV: "1",
              RAIDEN_DEV_EMAIL: "local@localhost",
              ACCESS_EMAILS: "local@localhost",
              RAIDEN_LOCAL: "1",
              ...vars,
            },
          };
        },
      }),
    ],
  });

  await server.listen();

  void Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]).then(async () => {
    await server.close();
    process.exit(0);
  });
};
