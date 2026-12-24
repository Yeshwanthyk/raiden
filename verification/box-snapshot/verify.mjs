import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { boxSnapshotTag } from "../../src/protocol/box-snapshot.ts";

const bundle = process.argv[2] ?? "work/box-snapshot/tools/parent.js";

const SPY = `<script>
const counts = { fetch: 0, xhr: 0, beacon: 0, storage: 0 };
let replyOrigin = "";
const origFetch = window.fetch;
window.fetch = function () { counts.fetch += 1; return origFetch.apply(this, arguments); };
const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function () { counts.xhr += 1; return origOpen.apply(this, arguments); };
if (navigator.sendBeacon) {
  const origBeacon = navigator.sendBeacon.bind(navigator);
  navigator.sendBeacon = function () { counts.beacon += 1; return origBeacon.apply(null, arguments); };
}
const origSet = Storage.prototype.setItem;
Storage.prototype.setItem = function () { counts.storage += 1; return origSet.apply(this, arguments); };
window.addEventListener("message", (event) => {
  if (!event.data || event.data.source !== "harness") return;
  if (event.origin && event.origin !== "null") replyOrigin = event.origin;
  if (event.data.type === "report" && replyOrigin) {
    event.source.postMessage({ source: "harness", type: "writes", counts: counts }, replyOrigin);
  }
});
let ticks = 0;
setInterval(() => {
  const node = document.getElementById("count");
  if (node) node.textContent = "tick " + (ticks += 1);
}, 700);
setTimeout(() => {
  const node = document.createElement("p");
  node.textContent = "LIVE-UPDATE";
  document.body.append(node);
}, 1200);
</script>`;

const APP_A = `<h1>Docs board</h1><ul><li>Alpha</li><li>Beta</li></ul><p id="count">tick 0</p><p>Link: https://box-app.preview.test/?raiden_preview=SECRET123&x=1</p><input value="hunter2" aria-label="secret field"><div style="display:none">HIDDEN-CONTENT</div><pre>&lt;img src=x onerror="window.__pwned=1"&gt;</pre>${SPY}`;

const PAGES = new Map([
  ["/app-a.html", { title: "Notes", body: APP_A, bridge: true }],
  ["/app-a2.html", { title: "Second page", body: "<h1>SECOND-FRAME</h1>", bridge: true }],
  [
    "/app-empty.html",
    { title: "Empty", body: '<div style="display:none">HIDDEN-CONTENT</div>', bridge: true },
  ],
  ["/plain.html", { title: "Live only", body: "<h1>plain live-only page</h1>", bridge: false }],
]);

const FOREIGN_PAGE = (
  app,
) => `<!doctype html><html><head><meta charset="utf-8"><title>foreign</title></head><body>
<h1>a foreign site</h1>
<script>
const APP = ${JSON.stringify(app)};
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";
const received = [];
const frame = document.createElement("iframe");
frame.sandbox.value = SANDBOX;
frame.src = APP + "/app-a.html";
frame.width = "340";
frame.height = "150";
const solicit = () => {
  try {
    frame.contentWindow.postMessage({ source: "raiden-box-host", type: "snapshot" }, "*");
  } catch {}
  try {
    frame.contentWindow.postMessage(
      { source: "raiden-box-bridge", type: "snapshot", title: "Forged", text: "FORGED", capturedAt: Date.now() },
      "*",
    );
  } catch {}
};
window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow) return;
  received.push({ origin: event.origin, text: String(event.data && event.data.text).slice(0, 40) });
});
document.body.append(frame);
frame.addEventListener("load", () => {
  solicit();
  setInterval(solicit, 300);
});
setTimeout(() => {
  window.__foreign = { received: received.length, entries: received };
}, 5000);
</script>
</body></html>`;

const SHELL_PAGE = (app) => `<!doctype html><html><head><meta charset="utf-8"><title>running</title>
<style>
body{font:13px ui-sans-serif,system-ui;margin:16px;background:#0b0d12;color:#e6e9ef}
table{border-collapse:collapse;margin:12px 0}td{border:1px solid #2a2f3a;padding:3px 8px;vertical-align:top}
tr[data-ok="false"]{background:#3a1216}tr[data-ok="true"] td:first-child{color:#5ad17f}
pre{white-space:pre-wrap;max-width:520px;background:#11141b;padding:8px;border-radius:6px}
h3{font-size:12px;margin:8px 0 2px}#frames{display:flex;gap:8px;flex-wrap:wrap}
iframe{border:1px solid #2a2f3a;background:#fff}
</style></head><body>
<h1 id="headline">box snapshot verification</h1>
<div id="frames"></div>
<table><thead><tr><th>result</th><th>check</th><th>detail</th></tr></thead><tbody id="results"></tbody></table>
<div id="log"></div>
<script>window.__appOrigin = ${JSON.stringify(app)};</script>
<script type="module" src="/parent.js"></script>
</body></html>`;

const appPage = (title, body, parent) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}${boxSnapshotTag(parent)}</body></html>`;

const listen = async (handler) => {
  const server = createServer(handler);

  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  return { server, origin: `http://127.0.0.1:${server.address().port}` };
};

const send = (response, status, type, body) => {
  response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  response.end(body);
};

const foreign = await listen((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");

  if (url.pathname === "/") {
    return send(response, 200, "text/html; charset=utf-8", FOREIGN_PAGE(app.origin));
  }

  return send(response, 404, "text/plain", "missing");
});

const app = await listen(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const page = PAGES.get(url.pathname);

  if (page === undefined) {
    return send(response, 404, "text/plain", "missing");
  }

  const html = page.bridge
    ? appPage(page.title, page.body, shell.origin)
    : `<!doctype html><html><head><meta charset="utf-8"><title>${page.title}</title></head><body>${page.body}</body></html>`;

  return send(response, 200, "text/html; charset=utf-8", html);
});

const shell = await listen(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");

  if (url.pathname === "/") {
    return send(response, 200, "text/html; charset=utf-8", SHELL_PAGE(app.origin));
  }

  if (url.pathname === "/parent.js") {
    return send(response, 200, "text/javascript; charset=utf-8", await readFile(bundle));
  }

  return send(response, 404, "text/plain", "missing");
});

const browser = await chromium.launch(
  process.env.CHROME_PATH === undefined ? {} : { executablePath: process.env.CHROME_PATH },
);

let failure = 1;

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = [];

  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${shell.origin}/`);

  const foreignPage = await browser.newPage();

  await foreignPage.goto(`${foreign.origin}/`);

  const handle = await page.waitForFunction("window.__verification", undefined, {
    timeout: 120_000,
  });

  const result = await handle.jsonValue();

  await foreignPage.waitForFunction("window.__foreign", undefined, { timeout: 30_000 });
  const embed = await (await foreignPage.waitForFunction("window.__foreign")).jsonValue();

  result.checks.push({
    name: "a foreign embedding parent cannot solicit a snapshot",
    ok: embed.received === 0,
    detail: `${embed.received} messages received from ${app.origin}`,
  });

  for (const each of result.checks) {
    process.stdout.write(
      `${each.ok ? "PASS" : "FAIL"}  ${each.name}  ${each.detail === "" ? "" : `(${each.detail})`}\n`,
    );
  }

  const failed = result.checks.filter((each) => !each.ok).length;

  process.stdout.write(
    `\n${failed === 0 ? "PASS" : "FAIL"}: ${result.checks.length - failed}/${result.checks.length} checks passed, ${result.events.length} snapshots dispatched, shell ${shell.origin}, app ${app.origin}, foreign ${foreign.origin}\n`,
  );

  if (errors.length > 0) {
    process.stdout.write(`page errors: ${errors.join(" | ")}\n`);
  }

  failure = failed === 0 && errors.length === 0 ? 0 : 1;
  await page.screenshot({ path: "work/box-snapshot/verification.png", fullPage: true });
} finally {
  await browser.close();
  foreign.server.close();
  app.server.close();
  shell.server.close();
}

process.exit(failure);
