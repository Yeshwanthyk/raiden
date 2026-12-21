import { describe, expect, it } from "vitest";
import { boxSnapshotTag } from "../protocol/box-snapshot.ts";
import { appDocument, shellOrigin, withBoxSnapshotBridge } from "./snapshot.ts";

const SHELL = "https://raiden.test";

const TAG = boxSnapshotTag(SHELL);

const request = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  new Request(`https://box.test${path}`, { method, headers });

const PAGE = "<!doctype html><html><body><h1>Notes</h1></body></html>";

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

describe("box snapshot bridge injection", () => {
  it("appends the bridge to the app's html page and keeps its bytes", async () => {
    const body = await withBoxSnapshotBridge(html(PAGE), SHELL).text();

    expect(body.startsWith(PAGE)).toBe(true);
    expect(body).toContain(TAG);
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
      expect(await withBoxSnapshotBridge(response, SHELL).text()).not.toContain(
        "data-raiden-box-snapshot",
      );
    }
  });

  it("injects into the app's root document and real app navigations only", () => {
    expect(appDocument(request("/"), "/")).toBe(true);
    expect(appDocument(request("/index.html"), "/index.html")).toBe(true);
    expect(
      appDocument(
        request("/sub/", { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" }),
        "/sub/",
      ),
    ).toBe(true);
    expect(appDocument(request("/about.html", { Accept: "text/html,*/*" }), "/about.html")).toBe(
      true,
    );
    expect(appDocument(request("/sub/", { Accept: "*/*" }), "/sub/")).toBe(false);
    expect(appDocument(request("/app.js", { "Sec-Fetch-Mode": "no-cors" }), "/app.js")).toBe(false);
    expect(appDocument(request("/_box/sql", { "Sec-Fetch-Mode": "navigate" }), "/_box/sql")).toBe(
      false,
    );
    expect(appDocument(request("/", {}, "HEAD"), "/")).toBe(false);
    expect(appDocument(request("/", {}, "POST"), "/")).toBe(false);
  });
});

describe("box snapshot shell origin", () => {
  it("takes the parent from server configuration and fails closed without it", () => {
    expect(shellOrigin({ APP_ORIGIN: "https://raiden-dev.yeshyendamuri.dev" })).toBe(
      "https://raiden-dev.yeshyendamuri.dev",
    );
    expect(shellOrigin({})).toBeUndefined();
    expect(shellOrigin({ APP_ORIGIN: "https://raiden-dev.yeshyendamuri.dev/" })).toBeUndefined();
    expect(shellOrigin({ APP_ORIGIN: "http://elsewhere.test" })).toBeUndefined();
  });
});
