import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
export default {
  plugins: [
    react(),
    {
      name: "reading-preference",
      transformIndexHtml: () => [
        {
          tag: "script",
          children: `localStorage.setItem("raiden:reading", "true")`,
          injectTo: "head-prepend",
        },
      ],
    },
    cloudflare({ configPath: fileURLToPath(new URL("./wrangler.jsonc", import.meta.url)) }),
  ],
};
