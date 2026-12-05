import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { Schema } from "effect";
import { chromium } from "playwright-core";
import type { Page } from "playwright-core";

type Json =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

type Cookie = { readonly name: string; readonly value: string; readonly url: string };

type Check = (
  name: string,
  run: () => Promise<{ ok: boolean; detail: { readonly [key: string]: Json } }>,
) => Promise<void>;

export type Media = {
  readonly base: string;
  readonly headers: Record<string, string>;
  readonly cookies: ReadonlyArray<Cookie>;
  readonly fixture: string;
  readonly evidence: string;
  readonly check: Check;
  readonly turn: number;
};

export const PROMPTS = {
  screenshot:
    "Use the screenshot tool on https://example.com, then quote the first sentence of the page's text.",
  pasted: "What text is written in this image? Reply with that text only.",
  clip: "I recorded a short clip. Reply with the single word: received.",
} as const;

const CAPTION = "RAIDEN 42";

const RECORD_MS = 3000;

const settled = async (page: Page, count: number, turn: number) => {
  await page
    .locator('.answer[data-role="assistant"]')
    .nth(count - 1)
    .waitFor({ timeout: turn });
  await page.locator(".live").waitFor({ state: "detached", timeout: turn });
};

const lastAnswer = async (page: Page) =>
  (await page.locator('.answer[data-role="assistant"]').last().textContent()) ?? "";

const PASTE = `(async () => {
  const canvas = new OffscreenCanvas(900, 300);
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#ffffff";
  paint.fillRect(0, 0, 900, 300);
  paint.fillStyle = "#111111";
  paint.font = "bold 120px sans-serif";
  paint.fillText(${JSON.stringify(CAPTION)}, 40, 200);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], "caption.png", { type: "image/png" }));
  const box = document.querySelector('textarea[aria-label="Message"]');
  return box !== null && !box.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
})()`;

const lastOf = (selector: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].at(-1)`;

const decodedWidth = async (page: Page, selector: string) =>
  Schema.decodeUnknownSync(Schema.Number)(
    await page.evaluate(`(async () => {
  const image = ${lastOf(selector)};
  await image.decode();
  return image.naturalWidth;
})()`),
  );

const playedTo = async (page: Page, selector: string) =>
  Schema.decodeUnknownSync(Schema.Number)(
    await page.evaluate(`(async () => {
  const video = ${lastOf(selector)};
  video.muted = true;
  await video.play();
  await new Promise((resolve) => video.addEventListener("timeupdate", () => {
    if (video.currentTime > 0.5) resolve();
  }));
  video.pause();
  return video.currentTime;
})()`),
  );

const SHOT = '.answer .attachment[data-kind="screenshot"] img';

const PASTED = '.user-turn .attachment[data-kind="image"] img';

const CLIP = '.user-turn .attachment[data-kind="video"] video';

const strip = (page: Page) => page.locator(".prompt-images figure");

const send = async (page: Page, text: string) => {
  await page.locator('.prompt-images figure[data-state="uploading"]').waitFor({
    state: "detached",
    timeout: 60_000,
  });
  await page.getByLabel("Message").fill(text);
  await page.getByLabel("Message").press("Enter");
  await strip(page).first().waitFor({ state: "detached", timeout: 30_000 });
};

export const mediaSteps = async (media: Media) => {
  const { base, headers, cookies, fixture, evidence, check, turn } = media;
  const browser = await chromium.launch({
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--auto-select-desktop-capture-source=Entire screen",
    ],
  });

  try {
    const context = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1100, height: 900 },
      permissions: ["camera", "microphone"],
    });

    await context.addCookies([...cookies]);

    const page = await context.newPage();
    let session = "";

    await check("screenshot-inline", async () => {
      await page.goto(`${base}/`);
      await page.getByLabel("Repo").fill(fixture);
      await page.getByLabel("First message").fill(PROMPTS.screenshot);
      await page.getByLabel("First message").press("Enter");
      await page.waitForURL(/\/s\/[^/]+$/u, { timeout: 30_000 });
      session = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
      await settled(page, 1, turn);

      const tile = page.locator(SHOT).last();

      await tile.waitFor({ timeout: 30_000 });

      const width = await decodedWidth(page, SHOT);
      const source = (await tile.getAttribute("src")) ?? "";
      const fetched = await fetch(new URL(source, base), { headers });

      await page.reload();
      await page.locator(SHOT).last().waitFor({ timeout: 30_000 });
      await page.screenshot({ path: join(evidence, "screenshot-inline.png") });

      await page.locator(".attachment-open").first().click();
      await page.locator(".lightbox img").waitFor({ timeout: 10_000 });
      await page.screenshot({ path: join(evidence, "lightbox.png") });
      await page.keyboard.press("Escape");
      await page.locator(".lightbox").waitFor({ state: "detached", timeout: 10_000 });

      const answer = await lastAnswer(page);

      return {
        ok:
          width === 1280 &&
          fetched.status === 200 &&
          fetched.headers.get("content-type") === "image/png" &&
          /documentation examples/iu.test(answer),
        detail: {
          session,
          naturalWidth: width,
          source,
          status: fetched.status,
          type: fetched.headers.get("content-type"),
          answer,
          screenshots: ["screenshot-inline.png", "lightbox.png"],
        },
      };
    });

    await check("pasted-image-described", async () => {
      const pasted = Schema.decodeUnknownSync(Schema.Boolean)(await page.evaluate(PASTE));

      await strip(page).first().waitFor({ timeout: 10_000 });
      await page.screenshot({ path: join(evidence, "pasted-strip.png") });
      await send(page, PROMPTS.pasted);
      await settled(page, 3, turn);

      await page.locator(PASTED).last().waitFor({ timeout: 30_000 });

      const width = await decodedWidth(page, PASTED);
      const answer = await lastAnswer(page);

      await page.screenshot({ path: join(evidence, "pasted-described.png") });

      return {
        ok: pasted && width === 900 && /raiden\s*42/iu.test(answer),
        detail: {
          session,
          pasted,
          naturalWidth: width,
          answer,
          screenshots: ["pasted-strip.png", "pasted-described.png"],
        },
      };
    });

    await check("clip-plays-inline", async () => {
      await page.getByRole("button", { name: "Record" }).click();
      await page.getByRole("button", { name: "Stop recording" }).waitFor({ timeout: 10_000 });
      await pause(RECORD_MS);
      await page.getByRole("button", { name: "Stop recording" }).click();
      await strip(page).first().waitFor({ timeout: 10_000 });
      await send(page, PROMPTS.clip);
      await settled(page, 4, turn);

      const video = page.locator(CLIP).last();

      await video.waitFor({ timeout: 30_000 });

      const played = await playedTo(page, CLIP);
      const source = (await video.getAttribute("src")) ?? "";
      const ranged = await fetch(new URL(source, base), {
        headers: { ...headers, Range: "bytes=0-99" },
      });

      await page.screenshot({ path: join(evidence, "clip-inline.png") });

      return {
        ok: played > 0.5 && ranged.status === 206,
        detail: {
          session,
          playedTo: played,
          source,
          rangeStatus: ranged.status,
          contentRange: ranged.headers.get("content-range"),
          type: ranged.headers.get("content-type"),
          answer: await lastAnswer(page),
          screenshot: "clip-inline.png",
        },
      };
    });
    await check("conversation-media-order", async () => {
      const shot = page.locator(SHOT).last();
      const pasted = page.locator(PASTED).last();
      const clip = page.locator(CLIP).last();
      await pasted.click();
      const viewer = page.getByRole("dialog", { name: "Media viewer" });
      await viewer.getByRole("button", { name: "Previous" }).click();
      const first =
        (await viewer.locator("img").getAttribute("src")) === (await shot.getAttribute("src"));
      const atStart = await viewer.getByRole("button", { name: "Previous" }).isDisabled();
      await page.keyboard.press("ArrowRight");
      const middle =
        (await viewer.locator("img").getAttribute("src")) === (await pasted.getAttribute("src"));
      await viewer.getByRole("button", { name: "Next" }).click();
      const last =
        (await viewer.locator("video").getAttribute("src")) === (await clip.getAttribute("src"));
      const atEnd = await viewer.getByRole("button", { name: "Next" }).isDisabled();
      await page.keyboard.press("ArrowLeft");
      await viewer.locator("img").waitFor();
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "detached" });
      return {
        ok: first && middle && last && atStart && atEnd,
        detail: { first, middle, last, atStart, atEnd },
      };
    });
  } finally {
    await browser.close();
  }
};
