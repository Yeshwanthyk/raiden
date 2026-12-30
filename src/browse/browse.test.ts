import { createCloudflarePhotonImages } from "@earendil-works/pi-durable/images/cloudflare";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { callFile, originals, saveCapture } from "../files/store.ts";
import { PREVIEW_PARAM, previewLink } from "../session/preview.ts";
import { browseOnce, createBrowseTool, newSeat, viewOnce } from "./browse.ts";
import type { Browsing } from "./browse.ts";
import { decodeBrowseArgs } from "./steps.ts";

const APP = "https://raiden.test";

const ORIGIN = { suffix: ".preview.raiden.test", secret: "raiden-test-preview-secret" };

const refused = async () => {
  throw new Error(`refused ${PREVIEW_PARAM}=hush-hush`);
};

const nowhere = async () => undefined;

const hostFor = (session: string, preview: Browsing["preview"]) =>
  ({
    browser: { launch: refused, connectSession: refused, getLiveView: refused },
    preview,
    fileFor: async (callId) => callFile(session, callId),
    save: async (file, capture) => saveCapture(env.FILES, session, file, capture),
    processor: createCloudflarePhotonImages(),
    keep: () => undefined,
  }) satisfies Browsing;

const textOf = (done: Awaited<ReturnType<typeof browseOnce>>) =>
  done.output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

const browsed = async (
  session: string,
  asked: ReturnType<typeof decodeBrowseArgs>,
  preview: Browsing["preview"],
) => browseOnce(hostFor(session, preview), newSeat(), asked, "call-1");

const linkFor = async (session: string, port: number, path: string) =>
  previewLink(ORIGIN, session, port, Date.now(), path);

describe("browse preview links", () => {
  it("open the dev server at the asked path and drop the token once it is spent", async () => {
    const link = new URL(await linkFor("browse-a", 5173, "/settings?tab=2"));

    expect(link.hostname.endsWith(ORIGIN.suffix)).toBe(true);
    expect(link.pathname).toBe("/settings");
    expect(link.searchParams.get("tab")).toBe("2");
    expect(link.searchParams.get(PREVIEW_PARAM)).not.toBeNull();

    const answer = await SELF.fetch(link.href, { redirect: "manual" });

    expect(answer.status).toBe(302);
    expect(answer.headers.get("Location")).toBe(`${link.origin}/settings?tab=2`);
    expect(answer.headers.get("Set-Cookie")).toMatch(/^__Host-raiden_preview=/u);
  });
});

describe("browse captures", () => {
  it("store screenshots and videos as tiles the transcript can show", async () => {
    const png = await callFile("browse-b", "call-png");

    const webm = await callFile("browse-b", "call-webm");

    await saveCapture(env.FILES, "browse-b", png, {
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      type: "image/png",
      name: "https://example.com/",
    });
    await saveCapture(env.FILES, "browse-b", webm, {
      bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
      type: "video/webm",
      name: "https://example.com/done",
    });

    const tiles = (await originals(env.FILES, "browse-b", [png, webm]))?.map((each) => each.tile);

    expect(tiles).toEqual([
      { kind: "image", file: png, type: "image/png", name: "https://example.com/" },
      { kind: "video", file: webm, type: "video/webm", name: "https://example.com/done" },
    ]);

    const served = await SELF.fetch(`${APP}/api/sessions/browse-b/files/${webm}`);

    expect(served.headers.get("Content-Type")).toBe("video/webm");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(
      new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
    );
  });
});

describe("browse errors", () => {
  it("explains arguments that don't fit", async () => {
    const done = await browsed("browse-c", decodeBrowseArgs({ target: { port: 80 } }), nowhere);

    expect(done.isError).toBe(true);
    expect(textOf(done)).toMatch(/^The browse arguments don't fit: /u);
  });

  it("asks for a target when no page is open", async () => {
    const done = await browsed(
      "browse-c",
      decodeBrowseArgs({ actions: [{ do: "snapshot" }] }),
      nowhere,
    );

    expect(done.isError).toBe(true);
    expect(textOf(done)).toBe("No page is open; give a target to open one.");
  });

  it("says when the stage has no preview host", async () => {
    const done = await browsed("browse-c", decodeBrowseArgs({ target: { port: 5173 } }), nowhere);

    expect(done.isError).toBe(true);
    expect(textOf(done)).toBe(
      "This stage has no preview host, so browse can open only public URLs here.",
    );
  });

  it("says when no browser starts, without leaking preview tokens", async () => {
    const done = await browsed(
      "browse-c",
      decodeBrowseArgs({ target: { port: 5173, path: "/" } }),
      async (port, path) => linkFor("browse-c", port, path),
    );

    const text = textOf(done);

    expect(done.isError).toBe(true);
    expect(text).toMatch(/^raiden couldn't start a browser \(The browser failed: refused /u);
    expect(text).not.toContain("hush-hush");
    expect(text).toContain(`${PREVIEW_PARAM}=…`);
  });
});

describe("opening the page for the owner", () => {
  it("says the page has closed when there is nothing to go back to", async () => {
    expect(await viewOnce(hostFor("browse-e", nowhere), newSeat())).toEqual({
      error: "That page has closed. Ask raiden to open it again.",
    });
  });

  it("starts a new browser at the last public page once the old one is gone", async () => {
    const opened = await viewOnce(
      hostFor("browse-e", nowhere),
      newSeat({
        session: "gone",
        target: "gone",
        url: "https://example.com/login",
        viewport: { width: 1280, height: 800 },
      }),
    );

    expect(opened).toEqual({ error: expect.stringMatching(/^raiden couldn't start a browser /u) });
  });
});

const Parameters = Schema.Struct({
  properties: Schema.Struct({
    actions: Schema.Struct({
      items: Schema.Struct({
        anyOf: Schema.Array(
          Schema.Struct({
            properties: Schema.Struct({ do: Schema.Struct({ const: Schema.String }) }),
          }),
        ),
      }),
    }),
  }),
});

describe("browse tool", () => {
  it("registers as an unsafe-replay tool that offers every action", () => {
    const tool = createBrowseTool(hostFor("browse-d", async () => undefined));

    const actions = Schema.decodeUnknownSync(Parameters)(tool.parameters).properties.actions.items
      .anyOf;

    expect(tool.name).toBe("browse");
    expect(tool.replay).toBe("unsafe");
    expect(new Set(actions.map((each) => each.properties.do.const))).toEqual(
      new Set(["click", "fill", "press", "waitFor", "scroll", "viewport", "snapshot"]),
    );
  });
});
