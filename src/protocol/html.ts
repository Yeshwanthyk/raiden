import { Schema } from "effect";

export const HTML_TITLE_CHARS = 120;

export const HTML_CHARS = 100_000;

export const HTML_MIN_HEIGHT = 80;

export const HTML_MAX_HEIGHT = 2000;

export const HTML_TALLEST = 4000;

export const HtmlSource = Schema.String.check(
  Schema.isPattern(/\S/u),
  Schema.isMaxLength(HTML_CHARS),
);

export type HtmlSource = typeof HtmlSource.Type;

export const htmlPath = (session: string, rev: number) =>
  `/api/sessions/${encodeURIComponent(session)}/html/${rev}`;

export const HtmlRenderArgs = Schema.Struct({
  title: Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(HTML_TITLE_CHARS)),
  html: HtmlSource,
  height: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: HTML_MIN_HEIGHT, maximum: HTML_MAX_HEIGHT })),
  ),
});

export type HtmlRenderArgs = typeof HtmlRenderArgs.Type;

export const HtmlMessage = Schema.Union([
  Schema.Struct({ height: Schema.Finite }),
  Schema.Struct({ error: Schema.String }),
]);

export type HtmlMessage = typeof HtmlMessage.Type;

export const HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

const THEME_CSS = `:root {
  color-scheme: light;
  --radius: 10px;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", SFMono-Regular, "JetBrains Mono", Menlo, monospace;
  --background: #fbfbfa;
  --foreground: #1b1b1a;
  --card: #ffffff;
  --card-foreground: #1b1b1a;
  --popover: #ffffff;
  --popover-foreground: #1b1b1a;
  --secondary: #f2f2f0;
  --secondary-foreground: #1b1b1a;
  --muted: #62615d;
  --muted-foreground: #62615d;
  --border: rgb(0 0 0 / 0.1);
  --ring: #2f4fe0;
  --primary: #1b1b1a;
  --primary-foreground: #fbfbfa;
  --accent: #a74929;
  --accent-foreground: #ffffff;
  --accent-surface: rgb(167 73 41 / 0.12);
  --destructive: #ba3529;
  --destructive-foreground: #ffffff;
  --destructive-surface: rgb(186 53 41 / 0.12);
  --warning: #885d0e;
  --warning-foreground: #ffffff;
  --warning-surface: rgb(136 93 14 / 0.12);
  --success: #237248;
  --success-foreground: #ffffff;
  --info: #1c69a7;
  --info-foreground: #ffffff;
  --code-background: #f6f6f4;
  --chart-1: #2f4fe0;
  --chart-2: #237248;
  --chart-3: #a74929;
  --chart-4: #7744c9;
  --chart-5: #885d0e;
  --chart-6: #1c69a7;
  --bg: var(--background);
  --surface: var(--card);
  --raised: var(--secondary);
  --sunken: var(--code-background);
  --ink: var(--foreground);
  --quiet: #676662;
  --line: rgb(0 0 0 / 0.075);
  --line-strong: rgb(0 0 0 / 0.12);
  --link: #1d6fb8;
  --working: var(--info);
  --done: var(--success);
  --danger: var(--destructive);
  --signal: #2f4fe0;
  --signal-ink: #ffffff;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --background: #161615;
  --foreground: #ecebe8;
  --card: #1d1d1c;
  --card-foreground: #ecebe8;
  --popover: #242423;
  --popover-foreground: #ecebe8;
  --secondary: #242423;
  --secondary-foreground: #ecebe8;
  --muted: #a3a29d;
  --muted-foreground: #a3a29d;
  --border: rgb(255 255 255 / 0.1);
  --ring: #8fa2ff;
  --primary: #ecebe8;
  --primary-foreground: #161615;
  --accent: #d9693f;
  --accent-foreground: #1c0f09;
  --accent-surface: rgb(217 105 63 / 0.14);
  --destructive: #f07266;
  --destructive-foreground: #161615;
  --destructive-surface: rgb(240 114 102 / 0.14);
  --warning: #e0b057;
  --warning-foreground: #161615;
  --warning-surface: rgb(224 176 87 / 0.14);
  --success: #62c58e;
  --success-foreground: #161615;
  --info: #6cb6f0;
  --info-foreground: #161615;
  --code-background: #131312;
  --chart-1: #8fa2ff;
  --chart-2: #62c58e;
  --chart-3: #d9693f;
  --chart-4: #b08cf0;
  --chart-5: #e0b057;
  --chart-6: #6cb6f0;
  --quiet: #93928e;
  --line: rgb(255 255 255 / 0.07);
  --line-strong: rgb(255 255 255 / 0.11);
  --link: #7cc3ec;
  --signal: #8fa2ff;
  --signal-ink: #10131f;
}
*, *::before, *::after { box-sizing: border-box; }
html {
  margin: 0;
  padding: 8px;
  height: auto !important;
  min-height: 0 !important;
  background: transparent !important;
  color: var(--foreground);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
body {
  margin: 0;
  padding: 0;
  height: auto !important;
  min-height: 0 !important;
  background: transparent !important;
  color: var(--foreground);
  font-family: var(--font-sans);
}`;

const BRIDGE = `(() => {
  const post = (data) => parent.postMessage(data, "*");
  let last = 0;
  let frame = 0;
  const measure = () => {
    frame = 0;
    const body = document.body;
    if (!body) return;
    const height = Math.ceil(Math.max(body.getBoundingClientRect().height, body.scrollHeight) + 16);
    if (height > 0 && height !== last) {
      last = height;
      post({ height });
    }
  };
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(measure);
  };
  addEventListener("error", (event) => {
    post({ error: String(event.message || "Script error").slice(0, 500) });
  });
  addEventListener("unhandledrejection", (event) => {
    post({ error: String(event.reason || "Unhandled error").slice(0, 500) });
  });
  addEventListener("DOMContentLoaded", () => {
    if (document.body) {
      new ResizeObserver(schedule).observe(document.body);
      new MutationObserver(schedule).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }
    measure();
  });
  addEventListener("load", measure);
})();`;

const FULL_DOC = /<!doctype|<html\b/iu;

const HEAD_OPEN = /<head\b[^>]*>/iu;

const HTML_OPEN = /<html\b[^>]*>/iu;

export const htmlDoc = (html: string, theme: "light" | "dark") => {
  const head = [
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>${THEME_CSS}</style>`,
    `<script>${BRIDGE}</script>`,
  ].join("\n");

  if (!FULL_DOC.test(html)) {
    return `<!doctype html>\n<html data-theme="${theme}">\n<head>\n${head}\n</head>\n<body>\n${html}\n</body>\n</html>`;
  }

  const withTheme = HTML_OPEN.test(html)
    ? html.replace(HTML_OPEN, (tag) =>
        tag.includes("data-theme") ? tag : `${tag.slice(0, -1)} data-theme="${theme}">`,
      )
    : html;

  if (HEAD_OPEN.test(withTheme)) {
    return withTheme.replace(HEAD_OPEN, (tag) => `${tag}\n${head}`);
  }

  return `${head}\n${withTheme}`;
};
