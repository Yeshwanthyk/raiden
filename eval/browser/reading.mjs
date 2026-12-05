import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const endpoint = process.env.TINY_CDP;
const b = endpoint ? await chromium.connectOverCDP(endpoint) : await chromium.launch();

try {
  const p = endpoint ? b.contexts()[0].pages()[0] : await b.newPage();
  p.on("pageerror", (e) => process.stderr.write(`${e.message}\n`));
  p.setDefaultTimeout(10_000);
  await p.goto("http://127.0.0.1:5180/s/reading", { waitUntil: "domcontentloaded" });
  const button = p.getByRole("button", { name: /^Show \d+ earlier turns?/u }).first();
  await button.waitFor();
  const lines = p.locator("[data-reading-line]");
  const before = await lines.count();
  await button.click();
  await p.waitForFunction(
    (n) => document.querySelectorAll("[data-reading-line]").length > n,
    before,
  );
  assert.ok((await lines.count()) > before);
  process.stdout.write("revealed earlier reading lines\n");
} finally {
  await b.close();
}
