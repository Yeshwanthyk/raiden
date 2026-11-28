import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { HTML_CHARS, HTML_CSP, htmlDoc, HtmlMessage, HtmlRenderArgs } from "./html.ts";

const isArgs = Schema.is(HtmlRenderArgs);

const isMessage = Schema.is(HtmlMessage);

describe("HtmlRenderArgs", () => {
  it("accepts a title, html, and optional height within bounds", () => {
    expect(isArgs({ title: "Status demo", html: "<div>Hello</div>" })).toBe(true);
    expect(isArgs({ title: "Status demo", html: "<div>Hello</div>", height: 240 })).toBe(true);
  });

  it("rejects empty content, oversize html, or out-of-range height", () => {
    expect(isArgs({ title: "   ", html: "<div>Hello</div>" })).toBe(false);
    expect(isArgs({ title: "Demo", html: "   " })).toBe(false);
    expect(isArgs({ title: "Demo", html: "a".repeat(HTML_CHARS + 1) })).toBe(false);
    expect(isArgs({ title: "Demo", html: "<div>ok</div>", height: 40 })).toBe(false);
    expect(isArgs({ title: "Demo", html: "<div>ok</div>", height: 3000 })).toBe(false);
  });
});

describe("htmlDoc", () => {
  it("wraps fragments with CSP, theme variables, and height bridge", () => {
    const doc = htmlDoc("<div>Interactive</div>", "dark");

    expect(doc).toContain('<html data-theme="dark">');
    expect(doc).toContain(HTML_CSP);
    expect(doc).toContain("--foreground");
    expect(doc).toContain("ResizeObserver");
    expect(doc).toContain("<div>Interactive</div>");
  });

  it("injects theme and CSP into full HTML documents", () => {
    const doc = htmlDoc(
      "<!doctype html><html><head><title>x</title></head><body>Hi</body></html>",
      "light",
    );

    expect(doc).toContain('<html data-theme="light">');
    expect(doc).toContain(HTML_CSP);
    expect(doc).toContain("<body>Hi</body>");
  });
});

describe("HtmlMessage", () => {
  it("accepts finite height and error messages", () => {
    expect(isMessage({ height: 240 })).toBe(true);
    expect(isMessage({ error: "boom" })).toBe(true);
    expect(isMessage({ height: Number.NaN })).toBe(false);
  });
});
