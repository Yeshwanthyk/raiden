import { describe, expect, it } from "vitest";
import { installs, needsDeps } from "./deps.ts";

describe("which Box commands wait for dependencies", () => {
  it.each([
    "npm test",
    "node server.js",
    "npx vite build",
    "CI=1 pnpm -r build",
    "pnpm run build 2>&1 | tail -5",
    "git pull; (yarn build)",
    "timeout 60 npm run check",
    "for i in 1 2; do npm test; done",
    "ls\n  bun test",
    "./node_modules/.bin/tsc -p .",
    "pnpm run install-hooks",
  ])("installs them before %j", (command) => {
    expect(needsDeps(command)).toBe(true);
  });

  it.each([
    "ls",
    "git status",
    "cat package.json",
    "grep -rn node src",
    "git log --grep npm",
    "which node",
    "ls node_modules",
    "python3 -m http.server",
    "node-gyp-info",
    "cd app && npm test",
    "pnpm -C app build",
    "npm --prefix app test",
    "npm --prefix=app test",
    "yarn --cwd app build",
  ])("leaves %j alone", (command) => {
    expect(needsDeps(command)).toBe(false);
    expect(installs(command)).toBe(false);
  });

  it.each([
    "npm install",
    "npm ci && npm test",
    "cd app && pnpm install --frozen-lockfile",
    "pnpm -C app install",
    "npm --prefix app i",
    "npm i -g tsx",
    "yarn",
    "yarn --frozen-lockfile && yarn build",
    "bun add zod",
  ])("lets %j install by itself", (command) => {
    expect(needsDeps(command)).toBe(false);
    expect(installs(command)).toBe(true);
  });

  it("reads the longest command quickly", () => {
    const began = performance.now();

    for (const part of ["\n ", "npm -a b ", "A=b ", "yarn -a ", " \t", "x"]) {
      needsDeps(part.repeat(10_000 / part.length));
    }

    expect(performance.now() - began).toBeLessThan(1000);
  });
});
