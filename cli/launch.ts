#!/usr/bin/env node
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bundle } from "./bundle.ts";

const root = join(import.meta.dirname, "..");
const cache = join(root, "node_modules/.cache/raiden-cli");
const source = join(import.meta.dirname, "main.ts");
const file = await bundle(root, "cli/main.ts", cache).catch(() => source);

await import(pathToFileURL(file).href);
