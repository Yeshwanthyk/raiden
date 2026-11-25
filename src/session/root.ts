export const ROOT = "/workspace";

export const GIT_HOST = "github.internal";

export const UNKEPT = ["node_modules", ".pnpm-store"] as const;

const names = new Set<string>(UNKEPT);

export const unkept = (name: string) => names.has(name);
