import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors: Array<string> = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:5196");
  await page.locator("a[data-session]").filter({ hasText: "Beacon" }).first().waitFor();

  const revisions = await page.evaluate(async () => {
    const { createWarmViews, subscribeOnPaint } = await import("../src/ui/live.ts");
    const entry = createWarmViews().get({ base: location.origin, session: "paint", headers: {} });
    const paints: Array<unknown> = [];
    const stop = subscribeOnPaint(entry.subscribe, () => paints.push(entry.snapshot().view?.rev));

    for (let rev = 1; rev <= 100; rev++) {
      entry.merge({ rev });
    }

    await new Promise(requestAnimationFrame);
    entry.merge({ rev: 101 });
    stop();
    await new Promise(requestAnimationFrame);

    return { paints, retained: entry.snapshot().view?.rev };
  });

  assert.deepEqual(revisions, { paints: [100], retained: 101 });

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

  const phone = await browser.newPage({
    viewport: { width: 402, height: 840 },
    hasTouch: true,
    isMobile: true,
  });

  await phone.goto("http://127.0.0.1:5196");
  await phone.locator("a[data-session]:visible").filter({ hasText: "Beacon" }).first().click();
  await phone.locator(".user-message").first().waitFor();

  await phone.waitForFunction(
    () =>
      !document.documentElement.matches(":active-view-transition") &&
      Boolean(document.elementFromPoint(6, 390)?.closest(".thread")),
  );

  const touch = await phone.context().newCDPSession(phone);

  const drag = async (cancel: boolean) => {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: 6, y: 390 }],
    });

    for (let x = 26; x < 250; x += 20) {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: 390 }],
      });
    }

    await phone.waitForFunction(() =>
      document.querySelector<HTMLElement>(".chat")?.style.translate.endsWith("px"),
    );
    await touch.send("Input.dispatchTouchEvent", {
      type: cancel ? "touchCancel" : "touchEnd",
      touchPoints: [],
    });
  };

  const chat = phone.url();
  await drag(true);
  await phone.waitForFunction(() => {
    const chat = document.querySelector<HTMLElement>(".chat");

    return chat?.style.translate === "" && chat.getBoundingClientRect().left === 0;
  });
  assert.equal(phone.url(), chat);
  await drag(false);
  await phone.waitForURL("http://127.0.0.1:5196/", { timeout: 5000 });
} finally {
  await browser.close();
}
