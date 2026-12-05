import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const labels = {
  folded: /^Show \d+ earlier turns?/u,
  earlier: /^Load earlier history$/u,
  gap: /^Load missing history$/u,
};

for (const [kind, name] of Object.entries(labels)) {
  const path = kind === "gap" ? "/s/reading-gap" : "/s/reading";
  const url = new URL(path, process.env.RAIDEN_READING_ORIGIN ?? "http://localhost:5173");

  test(`Vim crosses the ${kind} boundary only on Enter`, async () => {
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      await page.goto(url.href);
      if (kind === "earlier") {
        const fold = page.getByRole("button", { name: labels.folded });
        await fold.waitFor();
        while (await fold.count()) await fold.click();
      }
      const boundary = page.getByRole("button", { name }).last();
      await boundary.waitFor();
      const newer = await boundary.evaluate(
        (button) =>
          [...document.querySelectorAll("[data-reading-line]")].find(
            (line) => button.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
          )?.dataset.readingLine,
      );
      assert.ok(newer, "fixture needs a message after the boundary");
      const lines = () =>
        page
          .locator("[data-reading-line]")
          .evaluateAll((els) => els.map((el) => el.dataset.readingLine));
      const before = await lines();
      let requests = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname.endsWith("/history")) requests++;
      });
      await page.locator(":focus").evaluateAll((els) => els.forEach((el) => el.blur()));
      const limit = await page.locator(".thread *").count();
      for (
        let moves = 0;
        !(await boundary.evaluate((el) => el === document.activeElement));
        moves++
      ) {
        assert.ok(moves <= limit, "k never reached the boundary");
        await page.keyboard.down("k");
      }
      if (kind !== "gap") {
        await page.keyboard.down("k");
        assert.ok(await boundary.evaluate((el) => el === document.activeElement));
      }
      await page.keyboard.up("k");
      assert.deepEqual(await lines(), before);
      assert.equal(requests, 0);
      const anchor = page.locator(`[data-reading-line="${newer}"]`).first();
      const top = () => anchor.evaluate((el) => el.getBoundingClientRect().top);
      const previousTop = await top();
      if (kind === "gap") {
        await page.route("**/history?*", (route) => route.abort(), { times: 1 });
        await page.keyboard.press("Enter");
        await page.getByRole("button", { name: "Retry loading history" }).waitFor();
        await page.keyboard.press("k");
      }
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (known) =>
          [...document.querySelectorAll("[data-reading-line]")].some(
            (el) => !known.includes(el.dataset.readingLine),
          ),
        before,
      );
      assert.equal(requests, kind === "folded" ? 0 : kind === "gap" ? 2 : 1);
      assert.ok(Math.abs((await top()) - previousTop) <= 1, "reading anchor moved");
      await page.keyboard.press("k");
      const line = await page
        .locator(":focus")
        .evaluate((el) => el.closest("[data-reading-line]")?.dataset.readingLine);
      assert.ok(
        line && Number(line) < Number(newer) && !before.includes(line),
        "k must continue into the revealed history, not restart from the newest message",
      );
    } finally {
      await browser.close();
    }
  });
}
