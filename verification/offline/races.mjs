import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright-core";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/u, "");

const EVIDENCE = join(ROOT, "work/offline/evidence");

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

const startDev = async (port) => {
  const vars = join(ROOT, ".dev.vars");
  const scaffolded = !existsSync(vars);

  if (scaffolded) {
    copyFileSync(join(ROOT, ".dev.vars.example"), vars);
  }

  const child = spawn(
    "pnpm",
    ["dev", "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, RAIDEN_LOCAL: "1", CLOUDFLARE_ENV: "" },
    },
  );

  const log = [];

  child.stdout.on("data", (chunk) => log.push(String(chunk)));
  child.stderr.on("data", (chunk) => log.push(String(chunk)));

  return { child, log, vars, scaffolded };
};

const stopDev = async (launched) => {
  const { child } = launched;

  if (child.pid !== undefined && child.exitCode === null) {
    const exited = new Promise((resolve) => {
      child.once("exit", resolve);
    });

    process.kill(-child.pid, "SIGTERM");
    await exited;
  }

  if (launched.scaffolded) {
    rmSync(launched.vars, { force: true });
  }

  writeFileSync(join(EVIDENCE, "races-dev.log"), launched.log.join(""));
};

const waitForDev = async (base, launched) => {
  const deadline = Date.now() + 180_000;

  while (Date.now() < deadline && launched.child.exitCode === null) {
    const status = await fetch(`${base}/api/health`).then(
      (response) => response.status,
      () => 0,
    );

    if (status === 200) {
      return true;
    }

    await pause(500);
  }

  return false;
};

const saved = (page) =>
  page.evaluate(async () => {
    const module = await import("/src/ui/offline.ts");

    return (await module.savedItems()).map((item) => ({
      id: item.id,
      pinned: item.pinned,
      fresh: item.fresh,
      position: item.position,
      text: item.text.slice(0, 40),
    }));
  });

const main = async () => {
  mkdirSync(EVIDENCE, { recursive: true });

  const port = await freePort();
  const base = `http://localhost:${port}`;
  const launched = await startDev(port);
  const steps = [];

  const record = (name, ok, detail) => {
    steps.push({ name, ok, detail });
    say(`${ok ? "pass" : "fail"} ${name} ${ok ? "" : JSON.stringify(detail)}`);
  };

  try {
    if (!(await waitForDev(base, launched))) {
      throw new Error("the dev server never answered /api/health");
    }

    const browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(`${base}/`, { waitUntil: "load" });
    await page.waitForFunction(() => (document.querySelector("#root")?.childElementCount ?? 0) > 0);

    const seeded = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.refreshReach({ base: window.location.origin, headers: {} });

      const now = Date.now();

      await module.saveChatSnapshot({
        id: "race-one",
        title: "Race one",
        text: "First saved copy.",
        fresh: now - 5000,
      });
      await module.saveBoxSnapshot({ id: "box_race1", title: "Box one", text: "Box copy." });

      return (await module.savedItems()).map((item) => item.id);
    });

    record(
      "saves-through-the-contract",
      seeded.includes("race-one") && seeded.includes("box_race1"),
      {
        seeded,
      },
    );

    const staleAfterClear = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const stale = Date.now() - 60_000;

      await module.clearSaved();
      const cleared = await module.savedItems();

      await module.saveChatSnapshot({
        id: "race-one",
        title: "Race one",
        text: "A copy read before the clear.",
        fresh: stale,
      });

      const afterStale = await module.savedItems();

      await module.saveChatSnapshot({
        id: "race-one",
        title: "Race one",
        text: "A copy read after the clear.",
        fresh: Date.now(),
      });

      const afterFresh = await module.savedItems();

      return {
        cleared: cleared.length,
        afterStale: afterStale.length,
        afterFresh: afterFresh.map((item) => item.text),
      };
    });

    record(
      "clear-blocks-stale-saves",
      staleAfterClear.cleared === 0 &&
        staleAfterClear.afterStale === 0 &&
        staleAfterClear.afterFresh.length === 1,
      staleAfterClear,
    );

    const lostUpdate = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.saveBoxSnapshot({ id: "box_b", title: "B", text: "one" });
      await Promise.all([
        module.setPinned("box_b", true),
        module.saveBoxSnapshot({ id: "box_b", title: "B", text: "two" }),
      ]);

      const held = (await module.savedItems()).find((item) => item.id === "box_b");

      return { pinned: held?.pinned, text: held?.text };
    });

    record(
      "pin-and-save-do-not-lose-each-other",
      lostUpdate.pinned === true && lostUpdate.text === "two",
      lostUpdate,
    );

    const capturedAt = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const before = Date.now();

      await module.clearSaved();
      await module.saveBoxSnapshot({
        id: "box_stale",
        title: "Stale",
        text: "Captured before the clear.",
        capturedAt: before,
      });

      const stale = (await module.savedItems()).length;

      await module.saveBoxSnapshot({
        id: "box_stale",
        title: "Stale",
        text: "Captured after the clear.",
        capturedAt: Date.now(),
      });

      const fresh = (await module.savedItems()).length;
      const missing = module.snapshotOf({ id: "box_b", title: "B", text: "two" });

      return {
        stale,
        fresh,
        capturedAt: module.snapshotOf({ id: "box_b", title: "B", text: "two", capturedAt: 7 }).value
          ?.capturedAt,
        missing: missing.value?.capturedAt,
      };
    });

    record(
      "pre-clear-capture-rejected",
      capturedAt.stale === 0 &&
        capturedAt.fresh === 1 &&
        capturedAt.capturedAt === 7 &&
        capturedAt.missing === undefined,
      capturedAt,
    );

    const other = await context.newPage();

    await other.goto(`${base}/`, { waitUntil: "load" });
    await other.waitForFunction(
      () => (document.querySelector("#root")?.childElementCount ?? 0) > 0,
    );

    await other.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.refreshReach({ base: window.location.origin, headers: {} });
    });

    const twoTabs = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.saveBoxSnapshot({ id: "box_c", title: "C", text: "one" });

      return (await module.savedItems()).length;
    });

    await Promise.all([
      page.evaluate(async () => {
        const module = await import("/src/ui/offline.ts");

        await module.setPinned("box_c", true);
      }),
      other.evaluate(async () => {
        const module = await import("/src/ui/offline.ts");

        await module.saveBoxSnapshot({ id: "box_c", title: "C", text: "two" });
      }),
    ]);

    const heldC = (await saved(page)).find((item) => item.id === "box_c");

    record(
      "two-tab-pin-and-save",
      twoTabs >= 1 && heldC?.pinned === true && heldC?.text === "two",
      { twoTabs, heldC },
    );

    const crossTab = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.saveChatSnapshot({
        id: "race-two",
        title: "Race two",
        text: "Saved before the other tab clears.",
        fresh: Date.now(),
      });

      return (await module.savedItems()).length;
    });

    await other.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.clearSaved();
    });

    await pause(500);

    const afterOtherClear = await saved(page);

    const staleInFirstTab = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.saveChatSnapshot({
        id: "race-two",
        title: "Race two",
        text: "An in-flight save from before the other tab cleared.",
        fresh: Date.now() - 30_000,
      });

      return (await module.savedItems()).length;
    });

    record(
      "other-tab-clear-wins",
      crossTab >= 1 && afterOtherClear.length === 0 && staleInFirstTab === 0,
      { crossTab, afterOtherClear: afterOtherClear.length, staleInFirstTab },
    );

    const waiting = await context.newPage();
    const release = Promise.withResolvers();

    await waiting.route("**/api/health", async (route) => {
      await release.promise;
      await route.continue();
    });
    await waiting.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await waiting.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.saveBoxSnapshot({
        id: "box_wait",
        title: "W",
        text: "Queued before the clear.",
      });
    });
    await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.clearSaved();
    });
    await pause(50);
    release.resolve();
    await waiting.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.refreshReach({ base: window.location.origin, headers: {} });
    });

    const afterWaiting = await saved(page);

    await waiting.close();
    record("queued-save-does-not-outlive-a-clear", afterWaiting.length === 0, { afterWaiting });

    const disable = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.saveBoxSnapshot({ id: "box_race2", title: "Box two", text: "Before disable." });
      await module.setPinned("box_race2", true);

      const pinned = await module.savedItems();

      module.setOfflineEnabled(false);
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      await module.saveBoxSnapshot({ id: "box_race3", title: "Box three", text: "After disable." });

      const after = await module.savedItems();
      const enabled = module.offlineEnabled();

      module.setOfflineEnabled(true);

      return { pinned: pinned.map((item) => item.pinned), after: after.length, enabled };
    });

    record(
      "disable-clears-including-pins",
      disable.pinned[0] === true && disable.after === 0 && disable.enabled === false,
      disable,
    );

    const pins = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const now = Date.now();

      await module.saveChatSnapshot({
        id: "pinned",
        title: "Pinned",
        text: "Keep me.",
        fresh: now,
      });
      await module.setPinned("pinned", true);

      for (let index = 0; index < 30; index += 1) {
        await module.saveChatSnapshot({
          id: `bulk-${index}`,
          title: `Bulk ${index}`,
          text: "x".repeat(2000),
          fresh: now + index,
        });
      }

      const items = await module.savedItems();

      return { ids: items.map((item) => item.id), count: items.length };
    });

    record("pin-survives-eviction", pins.ids.includes("pinned") && pins.count <= 20, pins);

    const identity = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const now = Date.now();

      await module.saveChatSnapshot({ id: "mine", title: "Mine", text: "Mine.", fresh: now });
      await module.bindPrincipal(location.origin, "someone-else-principal");

      const after = await module.savedItems();

      return { after: after.length };
    });

    record("account-switch-wipes", identity.after === 0, identity);

    const position = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const now = Date.now();

      await module.saveChatSnapshot({
        id: "scrolled",
        title: "Scrolled",
        text: "Text.",
        fresh: now,
      });
      await module.savePosition("scrolled", 0.75);

      const items = await module.savedItems();
      const found = items.find((item) => item.id === "scrolled");

      await module.savePosition("scrolled", 42);

      const clamped = (await module.savedItems()).find((item) => item.id === "scrolled");

      return { position: found?.position, clamped: clamped?.position };
    });

    record(
      "reading-position-clamped",
      position.position === 0.75 && position.clamped === 1,
      position,
    );

    const bridge = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const sent = [];

      window.webkit = {
        messageHandlers: {
          raidenOffline: {
            postMessage: (message) => {
              sent.push(message);
            },
          },
        },
      };

      await module.saveBoxSnapshot({
        id: "box_bridge1",
        title: "Bridge",
        text: "Bridged text.",
      });
      await module.clearSaved();

      return sent.map((message) => message.type);
    });

    record(
      "bridge-gets-snapshot-and-clear",
      bridge.includes("snapshot") && bridge.includes("clear"),
      { bridge },
    );

    const expiry = await page.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");
      const now = Date.now();

      await module.saveChatSnapshot({
        id: "old",
        title: "Old",
        text: "Old copy.",
        fresh: now - module.EXPIRY_MS - 1000,
      });

      const items = await module.savedItems();

      return { count: items.length, expiresAt: module.expiresAt([], now) };
    });

    record("expiry-drops-old-copies", expiry.count === 0 && expiry.expiresAt > Date.now(), expiry);

    await page.screenshot({ path: join(EVIDENCE, "shots", "races.png") });

    const fallbackContext = await browser.newContext();

    await fallbackContext.addInitScript(() => {
      Object.defineProperty(window, "indexedDB", { value: undefined });
    });

    const fallbackPage = await fallbackContext.newPage();

    await fallbackPage.goto(`${base}/`, { waitUntil: "load" });

    const fallbackRace = await fallbackPage.evaluate(async () => {
      const module = await import("/src/ui/offline.ts");

      await module.refreshReach({ base: window.location.origin, headers: {} });

      await module.saveBoxSnapshot({ id: "box_f", title: "F", text: "one" });
      await Promise.all([
        module.setPinned("box_f", true),
        module.saveBoxSnapshot({ id: "box_f", title: "F", text: "two" }),
      ]);

      const held = (await module.savedItems()).find((item) => item.id === "box_f");

      return { pinned: held?.pinned, text: held?.text, stored: module.offlineEnabled() };
    });

    record(
      "fallback-store-keeps-both",
      fallbackRace.pinned === true && fallbackRace.text === "two",
      fallbackRace,
    );

    await fallbackContext.close();

    await other.close();
    await context.close();
    await browser.close();

    writeFileSync(join(EVIDENCE, "races.json"), `${JSON.stringify(steps, null, 2)}\n`);

    const failed = steps.filter((step) => !step.ok);

    say(
      failed.length === 0
        ? "race checks passed"
        : `failed: ${failed.map((s) => s.name).join(", ")}`,
    );

    process.exitCode = failed.length === 0 ? 0 : 1;
  } finally {
    await stopDev(launched);
  }
};

await main();
