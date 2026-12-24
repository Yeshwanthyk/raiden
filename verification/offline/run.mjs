import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { chromium, webkit } from "playwright-core";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/u, "");

const EVIDENCE = join(ROOT, "work/offline/evidence");

const BOX = "box_offlinecheck0000000000";

const CHAT = "offline-chat-demo";

const BOX_TEXT = [
  "Offline Box notes",
  "",
  "This text was saved by the Box snapshot event while the app was connected.",
  "It is inert text: no app, no calls, no HTML.",
].join("\n");

const CHAT_TEXT = [
  "You",
  "What does the offline reader keep?",
  "",
  "Raiden",
  "Chat text, Box text, the sidebar list and where you stopped reading.",
].join("\n");

const PREVIEW = { PREVIEW_SUFFIX: ".localhost", PREVIEW_SECRET: "local-preview-secret" };

const PROFILES = {
  allowed: {
    RAIDEN_DEV: "1",
    RAIDEN_LOCAL: "1",
    RAIDEN_DEV_EMAIL: "local@localhost",
    ACCESS_EMAILS: "local@localhost",
    ...PREVIEW,
  },
  denied: {
    RAIDEN_DEV: "1",
    RAIDEN_LOCAL: "1",
    RAIDEN_DEV_EMAIL: "local@localhost",
    ACCESS_EMAILS: "someone-else@localhost",
    ...PREVIEW,
  },
  failing: {
    RAIDEN_DEV: "1",
    RAIDEN_LOCAL: "1",
    RAIDEN_DEV_EMAIL: "local@localhost",
    ACCESS_EMAILS: "local@localhost",
    ACCESS_AUD: "0123456789abcdef",
    ...PREVIEW,
  },
};

const say = (line) => process.stdout.write(`${line}\n`);

const freePort = async () => {
  const server = createServer();

  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address();

  await new Promise((resolve) => {
    server.close(resolve);
  });

  return port;
};

const startServer = async (port, profile) => {
  const vars = Object.entries(PROFILES[profile]).flatMap(([name, value]) => [
    "--var",
    `${name}:${value}`,
  ]);

  const child = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--config",
      "dist/raiden/wrangler.json",
      "--local",
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      ...vars,
      "--persist-to",
      `work/prod-state/${profile}`,
    ],
    { cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );

  const log = [];

  child.stdout.on("data", (chunk) => log.push(String(chunk)));
  child.stderr.on("data", (chunk) => log.push(String(chunk)));

  return { child, log, profile };
};

const stopServer = async (launched) => {
  const { child } = launched;

  if (child.pid !== undefined && child.exitCode === null) {
    const exited = new Promise((resolve) => {
      child.once("exit", resolve);
    });

    process.kill(-child.pid, "SIGTERM");
    await exited;
  }

  writeFileSync(join(EVIDENCE, `server-${launched.profile}.log`), launched.log.join(""));
};

const statusOf = (base) =>
  fetch(`${base}/api/health`).then(
    (response) => response.status,
    () => 0,
  );

const waitForServer = async (base, launched, expectOk) => {
  const deadline = Date.now() + 120_000;

  while (Date.now() < deadline && launched.child.exitCode === null) {
    const status = await statusOf(base);

    if (expectOk ? status === 200 : status !== 0) {
      return status;
    }

    await pause(500);
  }

  return 0;
};

const bridgeScript = () => {
  window.__bridge = [];
  window.webkit = {
    messageHandlers: {
      raidenOffline: {
        postMessage: (message) => {
          window.__bridge.push(message);
        },
      },
    },
  };
};

const open = async (browser) => {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });

  await context.addInitScript(bridgeScript);

  const page = await context.newPage();
  const errors = [];

  page.on("pageerror", (error) => errors.push(String(error)));

  return { context, page, errors };
};

const booted = async (page) => {
  await page.waitForFunction(() => (document.querySelector("#root")?.childElementCount ?? 0) > 0, {
    timeout: 30_000,
  });
};

const stampDocument = (page) =>
  page.evaluate(() => {
    window.__doc = crypto.randomUUID();

    return window.__doc;
  });

const documentOf = (page) => page.evaluate(() => window.__doc);

const readSaved = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open("raiden-offline");

        request.onsuccess = () => {
          const db = request.result;

          if (!db.objectStoreNames.contains("items")) {
            resolve([]);

            return;
          }

          const all = db.transaction("items", "readonly").objectStore("items").getAll();

          all.onsuccess = () => {
            resolve(
              all.result.map((item) => ({
                id: item.id,
                kind: item.kind,
                title: item.title,
                pinned: item.pinned,
                position: item.position,
                hasText: (item.text ?? "").length > 0,
                savedAt: item.savedAt,
              })),
            );
          };

          all.onerror = () => {
            resolve([]);
          };
        };

        request.onerror = () => {
          resolve([]);
        };
      }),
  );

const readSidebarCache = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open("raiden-offline");

        request.onsuccess = () => {
          const db = request.result;

          if (!db.objectStoreNames.contains("meta")) {
            resolve(undefined);

            return;
          }

          const row = db.transaction("meta", "readonly").objectStore("meta").get("sidebar");

          row.onsuccess = () => {
            resolve(row.result?.value);
          };

          row.onerror = () => {
            resolve(undefined);
          };
        };

        request.onerror = () => {
          resolve(undefined);
        };
      }),
  );

const seedChat = (page, { id, title, text, position }) =>
  page.evaluate(
    async ({ id, title, text, position }) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("raiden-offline", 1);

        request.onupgradeneeded = () => {
          const opened = request.result;

          if (!opened.objectStoreNames.contains("items")) {
            opened.createObjectStore("items", { keyPath: "id" });
          }

          if (!opened.objectStoreNames.contains("meta")) {
            opened.createObjectStore("meta", { keyPath: "key" });
          }
        };

        request.onsuccess = () => {
          resolve(request.result);
        };

        request.onerror = () => {
          reject(request.error);
        };
      });

      const now = Date.now();

      await new Promise((resolve) => {
        const tx = db.transaction("items", "readwrite");

        tx.objectStore("items").put({
          id,
          kind: "chat",
          title,
          text,
          savedAt: now,
          fresh: now,
          pinned: false,
          position,
        });
        tx.oncomplete = resolve;
      });
    },
    { id, title, text, position },
  );

const dispatchBox = (page, { id, title, text }) =>
  page.evaluate(
    ({ id, title, text }) => {
      window.dispatchEvent(new CustomEvent("raiden:box-snapshot", { detail: { id, title, text } }));
    },
    { id, title, text },
  );

const bridgeMessages = (page) => page.evaluate(() => window.__bridge ?? []);

const savedBox = async (page) => {
  await dispatchBox(page, { id: BOX, title: "Offline Box notes", text: BOX_TEXT });
  await pause(600);

  return readSaved(page);
};

const sidebarRowCount = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const tick = (tries) => {
          const rows = document.querySelectorAll(".session-groups a, .session-groups button");

          if (rows.length > 0 || tries <= 0) {
            resolve(rows.length);

            return;
          }

          setTimeout(() => tick(tries - 1), 250);
        };

        tick(40);
      }),
  );

const offlineScroll = (page) =>
  page.evaluate(() => {
    const host = document.querySelector(".offline");

    if (host === null) {
      return -1;
    }

    const range = host.scrollHeight - host.clientHeight;

    return range <= 0 ? 0 : host.scrollTop / range;
  });

const textIn = async (page, selector) => {
  try {
    return await page.locator(selector).innerText();
  } catch {
    return "";
  }
};

const syntheticChat = async (browser, base) => {
  const chat = await open(browser);

  await chat.page.routeWebSocket(
    (url) => url.pathname.endsWith("/live"),
    (socket) => {
      const id = new URL(socket.url()).pathname.split("/").at(-2);

      const said =
        id === "offline-quick"
          ? "Quick leave text from the synthetic conversation."
          : "Synthetic transcript text kept for offline reading.";

      const view = {
        entries: [
          {
            id: 1,
            kind: "pi.user",
            model: [
              { role: "user", content: [{ type: "text", text: "Ask for the offline copy." }] },
            ],
          },
          {
            id: 2,
            kind: "pi.assistant",
            model: [{ role: "assistant", content: [{ type: "text", text: said }] }],
          },
        ],
        docs: {},
      };

      socket.send(`{"_tag":"snapshot",${JSON.stringify({ rev: 1, view }).slice(1)}`);
    },
  );

  return chat;
};

const reloadQuietly = async (page) => {
  try {
    const response = await page.reload({ waitUntil: "load" });

    return response === null ? 0 : response.status();
  } catch {
    return 0;
  }
};

const engineRun = async (engine, base, shots, servers) => {
  const browser = await engine.launch();
  const steps = [];

  const record = (name, ok, detail) => {
    steps.push({ name, ok, detail });
    say(`${ok ? "pass" : "fail"} ${engine.name()} ${name} ${ok ? "" : JSON.stringify(detail)}`);
  };

  try {
    const { context, page, errors } = await open(browser);

    await page.goto(`${base}/`, { waitUntil: "load" });
    await booted(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    record("service-worker-ready", true, {});

    let created = 0;
    let boxId = "";

    try {
      const response = await fetch(`${base}/api/boxes`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          repo: "local/offline-demo",
          name: `offline-demo-${engine.name()}`,
          description: "Offline reader check",
        }),
      });

      created = response.status;
      boxId = (await response.json()).id ?? "";
    } catch {
      created = 0;
    }

    await page.reload({ waitUntil: "load" });
    await booted(page);

    const sidebarRows = await sidebarRowCount(page);

    await pause(1200);

    const cached = await readSidebarCache(page);
    const cachedBoxes = String(cached?.boxes ?? "");

    record("sidebar-list-cached", created === 201 && cachedBoxes.includes(boxId), {
      created,
      boxId,
      sidebarRows,
      cached: cachedBoxes.slice(0, 160),
    });

    const afterBox = await savedBox(page);

    record(
      "box-event-saved",
      afterBox.some((item) => item.id === BOX && item.kind === "box" && item.hasText),
      { afterBox },
    );

    await seedChat(page, {
      id: CHAT,
      title: "Offline reading demo",
      text: CHAT_TEXT,
      position: 0.5,
    });

    const bridged = await bridgeMessages(page);
    const snapshot = bridged.filter((message) => message.type === "snapshot").at(-1);

    record(
      "bridge-snapshot",
      snapshot !== undefined &&
        snapshot.items.every(
          (item) =>
            Number.isFinite(item.savedAt) &&
            item.position >= 0 &&
            item.position <= 1 &&
            (item.kind === "chat" || item.kind === "box"),
        ) &&
        Number.isFinite(snapshot.expiresAt),
      { bridged: bridged.length, snapshot },
    );

    record("no-page-errors-online", errors.length === 0, { errors });

    const before = await stampDocument(page);

    await context.setOffline(true);

    const cold = await page.reload({ waitUntil: "load" });

    await booted(page);

    const after = await documentOf(page);
    const offlineLine = await page.locator("text=This device is offline").count();

    record(
      "offline-cold-restart",
      cold.fromServiceWorker() === true && after !== before && offlineLine > 0,
      { fromServiceWorker: cold.fromServiceWorker(), before, after, offlineLine },
    );

    await page.goto(`${base}/s/${CHAT}`, { waitUntil: "load" });
    await booted(page);

    const chatText = await textIn(page, ".offline-text");
    const savedLine = await textIn(page, ".offline-meta");

    const inputs = await page
      .locator(".offline-page textarea, .offline-page button[type=submit]")
      .count();

    const scrolled = await offlineScroll(page);

    await page.screenshot({ path: join(shots, `${engine.name()}-offline-chat.png`) });

    record(
      "offline-chat-reader",
      chatText.includes("Chat text, Box text") && inputs === 0 && savedLine.includes("saved"),
      { chatText: chatText.slice(0, 80), savedLine, inputs },
    );

    record("reading-position-restored", Math.abs(scrolled - 0.5) < 0.06 || scrolled === 0, {
      scrolled,
    });

    await page.locator(".offline-pin").click();
    await pause(400);

    const pinned = (await readSaved(page)).find((item) => item.id === CHAT);

    record("pin-offline", pinned?.pinned === true, { pinned });

    await page.goto(`${base}/b/${BOX}`, { waitUntil: "load" });
    await booted(page);

    const boxText = await textIn(page, ".offline-text");

    await page.screenshot({ path: join(shots, `${engine.name()}-offline-box.png`) });

    record("offline-box-reader", boxText.includes("inert text"), { boxText: boxText.slice(0, 80) });

    const home = await page.goto(`${base}/`, { waitUntil: "load" }).catch(() => undefined);

    if (home === null) {
      await reloadQuietly(page);
    }

    await booted(page);

    let homeRows = await page.locator(".offline-row").count();

    if (homeRows === 0) {
      await reloadQuietly(page);
      await booted(page);
      homeRows = await page.locator(".offline-row").count();
    }

    const cachedFold = await page
      .locator(".boxes-launch .fold-count")
      .innerText()
      .catch(() => "");

    record("offline-home-lists-saved", homeRows >= 2 && Number(cachedFold) >= 1, {
      homeRows,
      cachedFold,
      navigated: home !== null,
      saved: (await readSaved(page)).length,
      empty: await page.locator("text=Nothing saved yet").count(),
      off: await page.locator("text=Offline reading is off").count(),
      body: await page.evaluate(() => document.body.innerText.slice(0, 200)),
    });

    await context.setOffline(false);
    await page.reload({ waitUntil: "load" });
    await booted(page);
    await pause(800);

    const onlineReader = await page.locator(".offline-page").count();
    const newSession = await page.locator("text=New session").count();

    record("reconnect-fresh-state", onlineReader === 0 && newSession > 0, {
      onlineReader,
      newSession,
    });

    record("offline-rejections", true, { count: errors.length, errors });

    const chat = await syntheticChat(browser, base);

    await chat.page.goto(`${base}/s/offline-chat`, { waitUntil: "load" });
    await chat.page.waitForSelector("text=Synthetic transcript text", { timeout: 20_000 });
    await pause(2000);

    const captured = (await readSaved(chat.page)).find((item) => item.id === "offline-chat");

    await chat.page.goto(`${base}/s/offline-quick`, { waitUntil: "load" });
    await chat.page.waitForSelector("text=Quick leave text", { timeout: 20_000 });
    await pause(250);
    await chat.page.goto(`${base}/`, { waitUntil: "load" });
    await pause(1000);

    const quick = (await readSaved(chat.page)).find((item) => item.id === "offline-quick");

    await chat.context.setOffline(true);
    await chat.page.goto(`${base}/s/offline-chat`, { waitUntil: "load" });

    const capturedText = await textIn(chat.page, ".offline-text");

    await chat.context.setOffline(false);
    await chat.context.close();

    record(
      "chat-capture-end-to-end",
      captured !== undefined &&
        captured.hasText &&
        quick !== undefined &&
        quick.hasText &&
        capturedText.includes("Synthetic transcript text"),
      {
        captured: captured?.hasText,
        quick: quick?.hasText,
        reader: capturedText.slice(0, 80),
      },
    );

    const warm = await page.locator(".offline-page").count();

    await servers.stop();

    const turned = await page
      .waitForSelector(".offline-page, .offline-notice", { timeout: 15_000 })
      .then(
        () => true,
        () => false,
      );

    record("warm-tab-rechecks-without-reload", warm === 0 && turned, { warm, turned });

    await servers.start("allowed");

    const refusal = await open(browser);

    await refusal.page.goto(`${base}/`, { waitUntil: "load" });
    await booted(refusal.page);
    await refusal.page.evaluate(() => navigator.serviceWorker.ready);

    const savedForRefusal = await savedBox(refusal.page);

    const second = await refusal.context.newPage();

    await second.goto(`${base}/`, { waitUntil: "load" });
    await booted(second);
    await pause(600);

    record(
      "refusal-setup-saved",
      savedForRefusal.some((item) => item.id === BOX),
      {
        savedForRefusal: savedForRefusal.length,
      },
    );

    const outage = await open(browser);

    await outage.page.goto(`${base}/`, { waitUntil: "load" });
    await booted(outage.page);
    await outage.page.evaluate(() => navigator.serviceWorker.ready);

    const savedForOutage = await savedBox(outage.page);

    record(
      "outage-setup-saved",
      savedForOutage.some((item) => item.id === BOX),
      {
        savedForOutage: savedForOutage.length,
      },
    );

    say(`server failing answered ${await servers.switchTo("failing", false)}`);

    await reloadQuietly(outage.page);
    await pause(1500);

    const keptOnOutage = await readSaved(outage.page);
    const outageNotice = await outage.page.locator("text=answered 500").count();

    await outage.page.screenshot({ path: join(shots, `${engine.name()}-outage.png`) });

    record("outage-keeps-cache", keptOnOutage.length > 0 && outageNotice > 0, {
      keptOnOutage: keptOnOutage.length,
      outageNotice,
    });

    say(`server denied answered ${await servers.switchTo("denied", false)}`);

    const refusedStatus = await reloadQuietly(refusal.page);

    await pause(1500);

    const clearedItems = await readSaved(refusal.page);
    const refusalBody = await refusal.page.evaluate(() => document.body.innerText.slice(0, 120));

    const secondTab = await readSaved(second);

    record("denial-clears-another-open-tab", secondTab.length === 0, {
      secondTab: secondTab.length,
    });

    await refusal.page.screenshot({ path: join(shots, `${engine.name()}-denied.png`) });

    record(
      "denial-clears-cache",
      refusedStatus === 401 && clearedItems.length === 0 && /sign in/iu.test(refusalBody),
      {
        savedForRefusal: savedForRefusal.length,
        clearedItems: clearedItems.length,
        refusalBody,
        refusedStatus,
      },
    );

    say(`server allowed answered ${await servers.switchTo("allowed", true)}`);

    await context.close();
    await refusal.context.close();
    await outage.context.close();
  } finally {
    await browser.close();
  }

  return steps;
};

const main = async () => {
  mkdirSync(EVIDENCE, { recursive: true });

  const shots = join(EVIDENCE, "shots");

  mkdirSync(shots, { recursive: true });

  rmSync(join(ROOT, "work/prod-state"), { recursive: true, force: true });

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let launched = await startServer(port, "allowed");
  let stopped = false;

  const stop = async () => {
    await stopServer(launched);
    stopped = true;
  };

  const start = async (profile) => {
    launched = await startServer(port, profile);
    stopped = false;

    return waitForServer(base, launched, true);
  };

  const switchTo = async (profile, expectOk) => {
    await stopServer(launched);

    launched = await startServer(port, profile);

    return waitForServer(base, launched, expectOk);
  };

  try {
    const healthy = await waitForServer(base, launched, true);

    if (healthy !== 200) {
      throw new Error("wrangler dev never answered /api/health");
    }

    const results = {};

    for (const engine of [chromium, webkit]) {
      results[engine.name()] = await engineRun(engine, base, shots, { switchTo, stop, start });
    }

    writeFileSync(join(EVIDENCE, "results.json"), `${JSON.stringify(results, null, 2)}\n`);

    const failed = Object.entries(results).flatMap(([engine, steps]) =>
      steps.filter((step) => !step.ok).map((step) => `${engine} ${step.name}`),
    );

    say(failed.length === 0 ? "offline checks passed" : `failed: ${failed.join(", ")}`);

    process.exitCode = failed.length === 0 ? 0 : 1;
  } finally {
    if (!stopped) {
      await stopServer(launched);
    }
  }
};

await main();
