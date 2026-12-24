import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { chromium, webkit } from "playwright-core";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/u, "");

const EVIDENCE = join(ROOT, "work/offline/evidence");

const say = (line) => process.stdout.write(`${line}\n`);

const freePort = async () => {
  const probe = netServer();

  await new Promise((resolve) => {
    probe.listen(0, "127.0.0.1", resolve);
  });

  const { port } = probe.address();

  await new Promise((resolve) => {
    probe.close(resolve);
  });

  return port;
};

const SHELL = (asset) =>
  [
    "<!doctype html><html><body>",
    `<h1 id="marker">${asset}</h1>`,
    `<script src="/${asset}"></script>`,
    '<script>navigator.serviceWorker.register("/sw.js");</script>',
    "</body></html>",
  ].join("");

const ASSETS = {
  "app-one.js": 'document.body.dataset.ran = "one";',
  "app-two.js": 'document.body.dataset.ran = "two";',
};

const start = async (port) => {
  const state = { shell: "app-one.js", denied: false };

  const server = createServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);

    if (url.pathname === "/sw.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(readFileSync(join(ROOT, "public/sw.js")));

      return;
    }

    if (state.denied) {
      response.writeHead(401, { "content-type": "text/html" });
      response.end('<h1 id="marker">sign in</h1>');

      return;
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      response.end(SHELL(state.shell));

      return;
    }

    if (url.pathname === "/picture.svg") {
      response.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');

      return;
    }

    const asset = ASSETS[url.pathname.slice(1)];

    if (asset === undefined) {
      response.writeHead(404);
      response.end("missing");

      return;
    }

    response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    response.end(asset);
  });

  await new Promise((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    state,
    stop: () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  };
};

const cachesOf = (page) =>
  page.evaluate(async () => {
    const names = await caches.keys();

    const held = names.filter((name) => name.startsWith("raiden-offline-"));

    return { names, held };
  });

const marker = (page) => page.evaluate(() => document.querySelector("#marker")?.textContent ?? "");

const settle = async (page, expected) => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if ((await marker(page)) === expected) {
      return true;
    }

    await pause(250);
  }

  return false;
};

const run = async (engine, base, steps, shots) => {
  const browser = await engine.launch();
  const stepsFor = [];

  const record = (name, ok, detail) => {
    stepsFor.push({ name, ok, detail });
    say(`${ok ? "pass" : "fail"} ${engine.name()} ${name} ${ok ? "" : JSON.stringify(detail)}`);
  };

  try {
    const context = await browser.newContext();

    const page = await context.newPage();

    await page.goto(`${base}/`, { waitUntil: "load" });

    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, {
      timeout: 20_000,
    });

    await settle(page, "app-one.js");

    const first = await cachesOf(page);

    record("first-build-cached", first.held.length === 1, first);

    await context.setOffline(true);

    const cold = await page.reload({ waitUntil: "load" });

    record(
      "offline-boots-first-build",
      cold.fromServiceWorker() === true && (await marker(page)) === "app-one.js",
      { fromServiceWorker: cold.fromServiceWorker(), marker: await marker(page) },
    );

    await page.screenshot({ path: join(shots, `${engine.name()}-lifecycle-v1.png`) });

    await context.setOffline(false);

    steps.interrupt();
    await page.reload({ waitUntil: "load" });
    await pause(2000);

    const afterInterrupt = await cachesOf(page);

    await context.setOffline(true);

    const survived = await page.reload({ waitUntil: "load" });

    record(
      "interrupted-upgrade-keeps-first-build",
      survived.fromServiceWorker() === true &&
        (await marker(page)) === "app-one.js" &&
        afterInterrupt.held.length === 1,
      {
        afterInterrupt,
        marker: await marker(page),
        fromServiceWorker: survived.fromServiceWorker(),
      },
    );

    await context.setOffline(false);

    steps.complete();
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, {
      timeout: 20_000,
    });
    await settle(page, "app-two.js");
    await pause(1500);

    const upgraded = await cachesOf(page);

    record(
      "complete-upgrade-promoted",
      upgraded.held.length === 1 && upgraded.names.length >= 2,
      upgraded,
    );

    await context.setOffline(true);

    const upgradedCold = await page.reload({ waitUntil: "load" });

    record(
      "offline-boots-second-build",
      upgradedCold.fromServiceWorker() === true && (await marker(page)) === "app-two.js",
      { fromServiceWorker: upgradedCold.fromServiceWorker(), marker: await marker(page) },
    );

    await page.screenshot({ path: join(shots, `${engine.name()}-lifecycle-v2.png`) });

    await context.setOffline(false);
    await page.goto(`${base}/picture.svg`, { waitUntil: "load" });
    await pause(1500);
    await context.setOffline(true);

    const afterFile = await page.goto(`${base}/`, { waitUntil: "load" });

    record(
      "opening-a-file-keeps-the-shell",
      afterFile.fromServiceWorker() === true && (await marker(page)) === "app-two.js",
      { fromServiceWorker: afterFile.fromServiceWorker(), marker: await marker(page) },
    );

    await context.setOffline(false);

    const holder = await context.newPage();

    await holder.goto(`${base}/`, { waitUntil: "load" });
    await holder.evaluate(
      () =>
        new Promise((resolve) => {
          const request = indexedDB.open("raiden-offline");

          request.onupgradeneeded = () => request.result.createObjectStore("items");
          request.onsuccess = () => {
            window.held = request.result;
            resolve();
          };
        }),
    );

    steps.deny();

    const asked = Date.now();

    const refusal = await page
      .goto(`${base}/`, { waitUntil: "load", timeout: 10_000 })
      .then((response) => response.status())
      .catch(() => 0);

    const waited = Date.now() - asked;

    await holder.evaluate(() => window.held.close());
    await pause(1000);

    const saved = await holder.evaluate(async () =>
      (await indexedDB.databases()).map((database) => database.name),
    );

    record(
      "refusal-shows-at-once-while-another-tab-holds-the-copies",
      refusal === 401 && waited < 5000 && !saved.includes("raiden-offline"),
      { refusal, waited, saved },
    );

    await context.close();
  } finally {
    await browser.close();
  }

  return stepsFor;
};

const main = async () => {
  mkdirSync(EVIDENCE, { recursive: true });

  const shots = join(EVIDENCE, "shots");

  mkdirSync(shots, { recursive: true });

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = await start(port);

  const steps = {
    reset: () => {
      server.state.shell = "app-one.js";
      server.state.denied = false;
    },
    deny: () => {
      server.state.denied = true;
    },
    interrupt: () => {
      server.state.shell = "app-missing.js";
    },
    complete: () => {
      server.state.shell = "app-two.js";
    },
  };

  try {
    const results = {};

    for (const engine of [chromium, webkit]) {
      steps.reset();
      results[engine.name()] = await run(engine, base, steps, shots);
    }

    writeFileSync(join(EVIDENCE, "lifecycle.json"), `${JSON.stringify(results, null, 2)}\n`);

    const failed = Object.entries(results).flatMap(([engine, list]) =>
      list.filter((step) => !step.ok).map((step) => `${engine} ${step.name}`),
    );

    say(failed.length === 0 ? "lifecycle checks passed" : `failed: ${failed.join(", ")}`);

    process.exitCode = failed.length === 0 ? 0 : 1;
  } finally {
    await server.stop();
  }
};

await main();
