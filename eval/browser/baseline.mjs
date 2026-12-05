import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

const endpoint = process.env.TINY_CDP;
const browser = endpoint ? await chromium.connectOverCDP(endpoint) : await chromium.launch();

try {
  const page = endpoint ? browser.contexts()[0].pages()[0] : await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 800, height: 600 });

  for (let sample = 0; sample < 2; sample++) {
    const start = performance.now();
    await page.goto("http://127.0.0.1:5180/eval/browser/sessions.html");
    const filter = page.getByLabel("Filter sessions");
    const open = (name) => page.getByRole("button", { name, exact: true }).click();
    const messages = page.getByRole("listitem");
    await filter.fill("outage");
    assert.deepEqual(await page.locator("nav button").allTextContents(), ["Preview outage"]);
    await open("Preview outage");
    const followup = "Please check the preview logs.";
    await page.getByLabel("Follow-up").fill(followup);
    await open("Send");
    await filter.fill("");
    await open("Build logs");
    assert.deepEqual(await messages.allTextContents(), ["The release build passed."]);
    await open("Preview outage");
    const actual = await messages.allTextContents();
    assert.deepEqual(actual, ["Preview did not start after the deploy.", followup]);
    await mkdir("work/browser", { recursive: true });
    await page.screenshot({ path: `work/browser/${endpoint ? "tiny" : "chromium"}.png` });
    process.stdout.write(
      JSON.stringify({
        sample,
        taskMs: Math.round(performance.now() - start),
        browser: browser.version(),
        sidebarWidth: await page
          .locator("aside")
          .evaluate((el) => el.getBoundingClientRect().width),
        thread: await page.locator("h2").textContent(),
        actual,
      }) + "\n",
    );
  }
} finally {
  await browser.close();
}
