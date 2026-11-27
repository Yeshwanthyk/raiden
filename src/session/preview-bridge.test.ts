import { describe, expect, it } from "vitest";
import { ANNOTATE_BRIDGE_TAG, withAnnotateBridge } from "./preview-bridge.ts";

describe("preview annotate bridge injection", () => {
  it("appends the annotate bridge script to 200 text/html responses", async () => {
    const response = new Response("<!doctype html><html><body><h1>Hello</h1></body></html>", {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });

    const body = await withAnnotateBridge(response).text();

    expect(body).toContain("<h1>Hello</h1>");
    expect(body).toContain('data-raiden-annotate="1"');
    expect(body).toContain(ANNOTATE_BRIDGE_TAG);
  });

  it("leaves non-HTML, error, and compressed responses untouched", async () => {
    const json = new Response('{"ok":true}', {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

    const notFound = new Response("<html><body>Missing</body></html>", {
      status: 404,
      headers: { "Content-Type": "text/html" },
    });

    const encoded = new Response("<html><body>Compressed</body></html>", {
      status: 200,
      headers: { "Content-Type": "text/html", "Content-Encoding": "gzip" },
    });

    expect(await withAnnotateBridge(json).text()).toBe('{"ok":true}');
    expect(await withAnnotateBridge(notFound).text()).not.toContain("data-raiden-annotate");
    expect(await withAnnotateBridge(encoded).text()).not.toContain("data-raiden-annotate");
  });
});
