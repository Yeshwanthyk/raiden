import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bundle } from "./bundle.ts";

let root = "";

const write = (path: string, text: string) => {
  const file = join(root, path);
  const saved = new Date(Date.now() - 60_000);
  writeFileSync(file, text);
  utimesSync(file, saved, saved);
};

const run = async () =>
  execFileSync(process.execPath, [await bundle(root, "cli/main.ts", join(root, "cache"))], {
    encoding: "utf8",
  }).trim();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "raiden-bundle-")));
  mkdirSync(join(root, "cli"));
  write("cli/main.ts", 'import { word } from "./word.ts"; console.log(word);');
  write("cli/word.ts", 'export const word: string = "first";');
});

afterEach(() => {
  rmSync(root, { recursive: true });
});

it("reuses the bundle until an imported file changes", async () => {
  expect(await run()).toBe("first");
  writeFileSync(join(root, "cache/raiden.mjs"), 'console.log("cached");');
  expect(await run()).toBe("cached");
  writeFileSync(join(root, "cli/word.ts"), 'export const word: string = "second";');
  expect(await run()).toBe("second");
});

it("keeps import.meta.dirname pointing at the source file", async () => {
  write("cli/word.ts", "export const word: string = import.meta.dirname;");
  expect(await run()).toBe(join(root, "cli"));
});
