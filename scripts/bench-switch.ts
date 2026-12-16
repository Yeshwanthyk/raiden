import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors: Array<string> = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5196");
  await page.locator("a[data-session]").filter({ hasText: "Beacon" }).first().waitFor();

  const results = await page.evaluate(async () => {
    const samples = [];

    for (let i = 0; i < 12; i++) {
      const name = i % 2 ? "Alpine" : "Beacon";

      const link = [...document.querySelectorAll<HTMLAnchorElement>("a[data-session]")].find(
        (row) => row.textContent?.includes(name),
      );

      if (!link) {
        throw new Error("Missing demo chat " + name);
      }

      const start = performance.now();
      link.click();

      while (
        location.pathname !== link.pathname ||
        !document.querySelector(".user-message")?.textContent?.includes("Check " + name) ||
        !document.body.innerText.includes("Local durable success.")
      ) {
        if (performance.now() - start > 6000) {
          throw new Error("Missing transcript for " + name);
        }

        await new Promise(requestAnimationFrame);
      }

      await new Promise(requestAnimationFrame);
      const ready = performance.now() - start;

      const transitions = document
        .getAnimations()
        .filter(
          (animation) =>
            (animation.effect &&
              "pseudoElement" in animation.effect &&
              String(animation.effect.pseudoElement).includes("view-transition")) ||
            ("animationName" in animation &&
              String(animation.animationName).includes("transition")),
        );

      await Promise.allSettled(transitions.map((animation) => animation.finished));
      samples.push({
        name,
        ready,
        settled: performance.now() - start,
        animations: transitions.length,
      });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 360);
      });
    }

    return samples;
  });

  const warm = results
    .slice(2)
    .map(({ settled }) => settled)
    .sort((a, b) => a - b);

  console.log({ errors, results, warmMedianMs: ((warm[4] ?? 0) + (warm[5] ?? 0)) / 2 });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
