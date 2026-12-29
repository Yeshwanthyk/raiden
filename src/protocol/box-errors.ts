import { Schema } from "effect";

export const PAGE_ERROR_CHARS = 400;

export const BoxPageError = Schema.Struct({
  version: Schema.String,
  message: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(PAGE_ERROR_CHARS)),
});

const errorsSource = (path: string, version: string) =>
  String.raw`(() => {
  if (window.__raidenBoxErrors) return;
  window.__raidenBoxErrors = true;

  const VERSION = ${JSON.stringify(version)};
  const sent = new Map();
  const post = window.fetch.bind(window);

  const textOf = (value) => {
    if (value instanceof Error) {
      const at = String(value.stack).split("\n").find((line) => line.includes(location.origin));
      return String(value) + (at === undefined ? "" : " " + at.trim().replaceAll(location.origin, ""));
    }
    if (typeof value !== "object" || value === null) return String(value);
    try { return JSON.stringify(value); } catch { return String(value); }
  };

  const report = (...values) => {
    const message = values.map(textOf).join(" ").trim().slice(0, ${PAGE_ERROR_CHARS});
    const now = Date.now();
    if (message === "" || message.startsWith("ResizeObserver loop")) return;
    if (now - (sent.get(message) ?? 0) < 300000) return;
    if (sent.size >= 10 && !sent.has(message)) return;
    sent.set(message, now);
    post("${path}", {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({ version: VERSION, message }),
    }).catch(() => undefined);
  };

  window.addEventListener("error", (event) => {
    if (event instanceof ErrorEvent) report(event.error ?? event.message);
    else report("Did not load: " + (event.target?.src || event.target?.href || "a file"));
  }, true);
  window.addEventListener("unhandledrejection", (event) => report(event.reason));

  const log = console.error;
  console.error = (...values) => {
    log.apply(console, values);
    report(...values);
  };
})();`.replaceAll(/\n\s*/gu, " ");

export const boxErrorsTag = (path: string, version: string) =>
  `<script data-raiden-box-errors="1">${errorsSource(path, version)}</script>`;
