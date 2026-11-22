import { createCloudflarePhotonImages } from "@earendil-works/pi-durable/images/cloudflare";
import { env } from "cloudflare:workers";
import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { keyOf, readFile, saveScreenshot, screenshotFile } from "../files/store.ts";
import { publicTarget, screenshot } from "./screenshot.ts";
import type { Shooter } from "./screenshot.ts";

const shooterFor = (session: string) =>
  ({
    browser: env.BROWSER,
    target: publicTarget,
    fileFor: async (callId) => screenshotFile(session, callId),
    load: async (file) => readFile(env.FILES, session, file),
    save: async (file, png) => saveScreenshot(env.FILES, session, file, png),
    processor: createCloudflarePhotonImages(),
  }) satisfies Shooter;

describe("screenshot tool", () => {
  it("names a call's screenshot by its call, per session", async () => {
    const first = await screenshotFile("shots-a", "call-1");

    expect(first).toMatch(/^[0-9a-f]{32}$/u);
    expect(await screenshotFile("shots-a", "call-1")).toBe(first);
    expect(await screenshotFile("shots-a", "call-2")).not.toBe(first);
    expect(await screenshotFile("shots-b", "call-1")).not.toBe(first);
  });

  it("reuses the saved shot when a replayed call runs again", async () => {
    const file = await screenshotFile("shots-c", "call-1");

    await env.FILES.put(keyOf("shots-c", file), new Uint8Array([1, 2, 3]), {
      httpMetadata: { contentType: "image/png" },
    });

    const result = await screenshot(
      shooterFor("shots-c"),
      Option.some({ url: "https://example.com" }),
      "call-1",
    );

    const listed = await env.FILES.list({ prefix: "sessions/shots-c/" });

    expect(result.isError).toBe(false);
    expect(
      result.output.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n"),
    ).toContain(`file="${file}"`);
    expect(listed.objects.map((object) => object.key)).toStrictEqual([keyOf("shots-c", file)]);
  });
});
