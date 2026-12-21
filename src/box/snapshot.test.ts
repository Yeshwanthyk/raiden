import { describe, expect, it } from "vitest";
import { BOX_SNAPSHOT_TAG } from "../protocol/box-snapshot.ts";
import { appRootDocument, withBoxSnapshotBridge } from "./snapshot.ts";

const PAGE = "<!doctype html><html><body><h1>Notes</h1></body></html>";

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

describe("box snapshot bridge injection", () => {
  it("appends the bridge to the app's html page and keeps its bytes", async () => {
    const body = await withBoxSnapshotBridge(html(PAGE)).text();

    expect(body.startsWith(PAGE)).toBe(true);
    expect(body).toContain(BOX_SNAPSHOT_TAG);
    expect(body.match(/data-raiden-box-snapshot/gu)).toHaveLength(1);
  });

  it("leaves assets, error pages, compressed responses and empty bodies untouched", async () => {
    const script = new Response("export const one = 1;", {
      status: 200,
      headers: { "Content-Type": "text/javascript; charset=utf-8" },
    });

    const notFound = html("<html><body>Missing</body></html>", 404);

    const compressed = new Response(PAGE, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Encoding": "gzip" },
    });

    const head = new Response(null, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });

    for (const response of [script, notFound, compressed, head]) {
      expect(await withBoxSnapshotBridge(response).text()).not.toContain(
        "data-raiden-box-snapshot",
      );
    }
  });

  it("injects into the app's root document only", () => {
    expect(appRootDocument("GET", "/")).toBe(true);
    expect(appRootDocument("GET", "/index.html")).toBe(true);
    expect(appRootDocument("GET", "/sub/")).toBe(false);
    expect(appRootDocument("GET", "/app.js")).toBe(false);
    expect(appRootDocument("HEAD", "/")).toBe(false);
    expect(appRootDocument("POST", "/")).toBe(false);
  });
});
