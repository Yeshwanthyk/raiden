import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  optimizeDeps: { entries: ["index.html"] },
  plugins: [react(), cloudflare({ remoteBindings: process.env.RAIDEN_OFFLINE !== "1" })],
});
