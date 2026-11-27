export const ROOT = "/workspace";

export const GIT_HOST = "github.internal";

export const API_HOST = "api.github.com";

export const GH_PLACEHOLDER = "raiden-proxy-injects-the-token";

export const UNKEPT = ["node_modules", ".pnpm-store"] as const;

const names = new Set<string>(UNKEPT);

export const unkept = (name: string) => names.has(name);
