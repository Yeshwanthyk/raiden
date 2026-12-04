import { execFile, spawn } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Option, Schema } from "effect";
import { chromium } from "playwright-core";
import type { BrowserContext, Page } from "playwright-core";
import type { Endpoint, Origin } from "../../../../src/protocol/client.ts";
import {
  beginChatgpt,
  changes,
  createSession,
  decodeFrame,
  decodeListFrame,
  forgetChatgpt,
  listSessions,
  listUrl,
  liveUrl,
  modelsStatus,
  previewLink,
  readInstructions,
  RequestFailed,
  saveInstructions,
  sandboxStatus,
  scanSecrets,
  sessionDebug,
  setModel,
  storeGithubToken,
  storeKey,
  submit,
  syncSkills,
} from "../../../../src/protocol/client.ts";
import {
  AgentDoc,
  DEFAULT_MODEL,
  Login,
  unlocked,
  VERIFICATION_URL,
} from "../../../../src/providers/contract.ts";
import type { ModelChoice } from "../../../../src/providers/contract.ts";
import { DEFAULT_SOURCE } from "../../../../src/protocol/skills.ts";
import type { Transcript } from "../../../../src/protocol/conversation.ts";
import { transcript } from "../../../../src/protocol/conversation.ts";
import { ListFrame } from "../../../../src/protocol/home.ts";
import { fold } from "../../../../src/protocol/list.ts";
import type { Rows } from "../../../../src/protocol/list.ts";
import { advance } from "../../../../src/protocol/live.ts";
import { Ui } from "../../../../src/session/state.ts";
import type { Held } from "../../../../src/protocol/live.ts";
import { mediaSteps } from "./media.ts";

const root = join(import.meta.dirname, "..", "..", "..", "..");

const stamp = new Date()
  .toISOString()
  .replaceAll(/[-:]/gu, "")
  .replace(/\.\d+Z$/u, "Z");

const evidence = join(root, "work", "verify", `${stamp}-${process.pid}`);

const session = `verify-${stamp.toLowerCase()}-${process.pid}`;

const SUITES = new Set([
  "smoke",
  "chat",
  "sidebar",
  "edit",
  "sandbox",
  "subagents",
  "skills",
  "models",
  "media",
  "picker",
  "redeploy",
]);

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h", default: false },
    stage: { type: "string" },
    only: { type: "string" },
    url: { type: "string" },
    "no-redeploy": { type: "boolean", default: false },
    "no-tail": { type: "boolean", default: false },
  },
});

if (values.help) {
  console.log(
    [
      "Usage: pnpm verify [options]",
      "",
      "Options:",
      "  --stage <dev>     Verify a deployed stage (refuses prod)",
      "  --only <suites>   Comma-separated subset of suites",
      "  --url <origin>    Override target origin",
      "  --no-redeploy     Skip redeploy step on --stage",
      "  --no-tail         Skip wrangler tail on --stage",
      "  -h, --help        Show this help",
      "",
      `Suites: ${[...SUITES].join(", ")}`,
    ].join("\n"),
  );
  process.exit(0);
}

const selected = new Set(
  (values.only ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== ""),
);

const unknownSuites = [...selected].filter((name) => !SUITES.has(name));

if (unknownSuites.length > 0) {
  console.error(
    `Unknown --only suite(s): ${unknownSuites.join(", ")}. Valid suites: ${[...SUITES].join(", ")}`,
  );
  process.exit(2);
}

const everything = selected.size === 0;

const want = (suite: string) => everything || selected.has(suite);

const containers = values.stage !== undefined;

const NEEDS_CONTAINER = "a session needs a container, and pnpm dev has none";

const browserErrors: Array<string> = [];

let activeOrigin: Origin | undefined;

const watchBrowser = (page: Page, label: string) => {
  const logError = (line: string) => {
    const entry = `${new Date().toISOString()} [${label}] ${line}`;

    browserErrors.push(entry);
    appendFileSync(join(evidence, "browser-errors.log"), `${entry}\n`);
  };

  page.on("pageerror", (error) => {
    logError(`pageerror: ${error.stack ?? error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      logError(`console.error: ${message.text()}`);
    }
  });
};

const RaidenConfig = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    accountId: Schema.String,
    url: Schema.String,
  }),
);

const readRaidenConfig = () => {
  const path =
    process.env["RAIDEN_CONFIG"] ??
    join(process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "raiden", "config.json");

  return existsSync(path)
    ? Option.getOrUndefined(Schema.decodeUnknownOption(RaidenConfig)(readFileSync(path, "utf8")))
    : undefined;
};

const readKeychain = (service: string) =>
  new Promise<string | undefined>((resolve) => {
    execFile(
      "security",
      ["find-generic-password", "-s", service, "-w"],
      { timeout: 10_000 },
      (error, stdout) => {
        const value = stdout.trim();

        resolve(error === null && value !== "" ? value : undefined);
      },
    );
  });

const Health = Schema.Struct({
  name: Schema.Literal("raiden"),
  version: Schema.Struct({ id: Schema.String, tag: Schema.String, timestamp: Schema.String }),
});

const Pong = Schema.Struct({
  type: Schema.Literal("pong"),
  session: Schema.String,
  pings: Schema.Number,
});

const Bound = Schema.Struct({ port: Schema.Number });

const healthOf = Schema.decodeUnknownSync(Schema.fromJsonString(Health));

const pongOf = Schema.decodeUnknownSync(Schema.fromJsonString(Pong));

type Json =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

type Detail = { readonly [key: string]: Json };

type Step = { readonly name: string; readonly ok: boolean; readonly detail: Detail };

const steps: Array<Step> = [];

const unrun: Array<string> = [];

const TURN = 180_000;

const PROMPTS = {
  ui: "In about eighty words, describe how a river reaches the sea.",
  once: "Name three colours of the rainbow.",
  alpha: "In one sentence, explain what a lighthouse does.",
  beta: "Name two prime numbers greater than ten.",
  again: "Now say it again in five words.",
  diagram:
    "Reply with a one-line intro, then a Mermaid flowchart in a ```mermaid code block with three boxes: Idea --> Build --> Ship.",
  redeploy:
    "Do these one at a time, each with its own tool call: write the numbers from one to two hundred in words, one per line, to a.txt; then two hundred one to four hundred to b.txt; then four hundred one to six hundred to c.txt; then six hundred one to eight hundred to d.txt; then eight hundred one to one thousand to e.txt; then one thousand one to twelve hundred to f.txt. Then reply with the six file names.",
} as const;

const STAGE = "raiden-dev";

const EXEC_TURN = 600_000;

const MARKER = `Raiden preview ${process.pid}`;

const EXEC_PROMPTS = {
  tests: "Run the tests.",
  after: "Use the container tool to run exactly this: stat -c %Y /proc/1 && cat package.json",
  serve: "Start the dev server.",
  edit: `With the edit tool, change the title in index.html to "${MARKER}". Leave the dev server running.`,
} as const;

const RULE = "End every reply with the word BANANA.";

const SKILL_PROMPTS = {
  rule: "In one sentence, what does a compass do?",
  load: (name: string) =>
    `Call the skill tool with the name "${name}". Then use the container tool to run exactly: head -n 5 /workspace/.raiden/skills/${name}/SKILL.md`,
} as const;

const Built = Schema.fromJsonString(Schema.Struct({ name: Schema.String }));

const TailEvent = Schema.fromJsonString(
  Schema.Struct({
    outcome: Schema.String,
    eventTimestamp: Schema.optional(Schema.Number),
    entrypoint: Schema.optional(Schema.NullOr(Schema.String)),
    scriptVersion: Schema.optional(Schema.Struct({ id: Schema.String })),
    event: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          request: Schema.optional(Schema.Struct({ url: Schema.String })),
          scheduledTime: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
          cron: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
);

type Tailed = typeof TailEvent.Type;

const PullRequest = Schema.fromJsonString(
  Schema.Struct({
    headRefName: Schema.String,
    state: Schema.String,
    files: Schema.Array(Schema.Struct({ path: Schema.String })),
  }),
);

const record = (name: string, ok: boolean, detail: Detail) => {
  const index = String(steps.length + 1).padStart(2, "0");

  steps.push({ name, ok, detail });
  writeFileSync(join(evidence, `${index}-${name}.json`), `${JSON.stringify(detail, null, 2)}\n`);
  console.log(`${ok ? "pass" : "FAIL"} ${index} ${name}`);
};

const skip = (name: string, reason: string) => {
  unrun.push(name);
  console.log(`unrun ${name}: ${reason}`);
};

const dumpDebug = async (detail: Detail) => {
  if (activeOrigin === undefined) {
    return;
  }

  const candidate =
    typeof detail["session"] === "string"
      ? detail["session"]
      : typeof detail["id"] === "string"
        ? detail["id"]
        : undefined;

  if (candidate === undefined || candidate === "") {
    return;
  }

  try {
    const info = await sessionDebug({ ...activeOrigin, session: candidate });

    writeFileSync(join(evidence, `debug-${candidate}.json`), `${JSON.stringify(info, null, 2)}\n`);
  } catch {
    return;
  }
};

const check = async (name: string, run: () => Promise<{ ok: boolean; detail: Detail }>) => {
  try {
    const { ok, detail } = await run();

    record(name, ok, detail);

    if (!ok) {
      await dumpDebug(detail);
    }
  } catch (error) {
    record(name, false, { error: String(error) });
  }
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = Schema.decodeUnknownSync(Bound)(server.address());

      server.close(() => resolve(port));
    });
  });

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");

    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

const accessToken = (base: string) =>
  new Promise<string | undefined>((resolve) => {
    execFile(
      "cloudflared",
      ["access", "token", `-app=${base}`],
      { timeout: 15_000 },
      (error, stdout) => {
        const token = stdout.trim();

        resolve(error === null && token !== "" ? token : undefined);
      },
    );
  });

const gh = (args: ReadonlyArray<string>) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile("gh", [...args], { timeout: 60_000 }, (error, stdout) => {
      resolve({ code: error === null ? 0 : 1, out: stdout.trim() });
    });
  });

const githubToken = async () => {
  const { code, out } = await gh(["auth", "token"]);

  return code === 0 && out !== "" ? out : undefined;
};

const fixtureRepo = async () => `${(await gh(["api", "user", "-q", ".login"])).out}/raiden-fixture`;

const mainSha = async (repo: string) =>
  (await gh(["api", `repos/${repo}/git/ref/heads/main`, "-q", ".object.sha"])).out;

const readTree = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
        .join("\n")
    : "";

type Cookie = { readonly name: string; readonly value: string; readonly url: string };

const watchView = (endpoint: Endpoint) => {
  const socket = new WebSocket(liveUrl(endpoint), { headers: { ...endpoint.headers } });
  const waiters = new Set<() => void>();
  let held: Held | undefined;
  let latest: Transcript | undefined;
  let frames = 0;
  let ended: string | undefined;

  const notify = () => {
    for (const wake of waiters) {
      wake();
    }
  };

  socket.addEventListener("message", (event) => {
    const next = Option.flatMap(decodeFrame(event.data), (frame) => advance(held, frame));

    frames += 1;

    if (Option.isNone(next)) {
      ended = "The live view skipped a frame.";
      socket.close();
      notify();

      return;
    }

    held = next.value;
    latest = Option.getOrUndefined(transcript(next.value.view));
    notify();
  });

  socket.addEventListener("close", () => {
    ended ??= "The live socket closed.";
    notify();
  });

  const until = (label: string, test: (model: Transcript) => boolean, ms = TURN) =>
    new Promise<Transcript>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(wake);
      };

      const wake = () => {
        if (latest !== undefined && test(latest)) {
          done();
          resolve(latest);
        } else if (ended !== undefined) {
          done();
          reject(new Error(`${ended} Waiting for ${label}.`));
        }
      };

      const timer = setTimeout(() => {
        done();
        reject(new Error(`Timed out waiting for ${label}.`));
      }, ms);

      waiters.add(wake);
      wake();
    });

  return {
    until,
    frames: () => frames,
    rev: () => held?.rev ?? null,
    close: () => {
      ended = "Closed by verify.";
      socket.close();
    },
  };
};

const settled = (model: Transcript) => !model.busy && model.lines.at(-1)?.role === "assistant";

const usersSaying = (model: Transcript, text: string) =>
  model.lines.filter((line) => line.role === "user" && line.text === text).length;

const answerAfter = (model: Transcript, text: string) => {
  const at = model.lines.findIndex((line) => line.role === "user" && line.text === text);

  return model.lines.slice(at + 1).find((line) => line.role === "assistant")?.text ?? "";
};

const SNAPSHOT = Schema.Struct({ _tag: Schema.Literal("snapshot"), rev: Schema.Number });

const firstFrame = (endpoint: Endpoint) =>
  new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(liveUrl(endpoint), { headers: { ...endpoint.headers } });
    const timer = setTimeout(() => reject(new Error("The WebSocket went quiet.")), 10_000);

    socket.addEventListener("error", () => reject(new Error("The WebSocket failed to open.")));
    socket.addEventListener(
      "message",
      (event) => {
        clearTimeout(timer);
        socket.close();
        resolve(String(event.data));
      },
      { once: true },
    );
  });

const watchList = (origin: Origin) => {
  const socket = new WebSocket(listUrl(origin), { headers: { ...origin.headers } });
  const frames: Array<ListFrame> = [];
  const waiters = new Set<() => void>();
  let rows: Rows = new Map();
  let ended: string | undefined;

  const notify = () => {
    for (const wake of waiters) {
      wake();
    }
  };

  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("The list socket failed to open.")), {
      once: true,
    });
  });

  socket.addEventListener("message", (event) => {
    const frame = decodeListFrame(event.data);

    if (Option.isSome(frame)) {
      frames.push(frame.value);
      rows = fold(rows, frame.value);
    }

    notify();
  });

  socket.addEventListener("close", () => {
    ended ??= "The list socket closed.";
    notify();
  });

  const until = (label: string, test: (rows: Rows) => boolean, ms = TURN) =>
    new Promise<Rows>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(wake);
      };

      const wake = () => {
        if (test(rows)) {
          done();
          resolve(rows);
        } else if (ended !== undefined) {
          done();
          reject(new Error(`${ended} Waiting for ${label}.`));
        }
      };

      const timer = setTimeout(() => {
        done();
        reject(new Error(`Timed out waiting for ${label}.`));
      }, ms);

      waiters.add(wake);
      wake();
    });

  return {
    opened,
    until,
    frames: () => frames,
    close: () => {
      ended = "Closed by verify.";
      socket.close();
    },
  };
};

const backwards = (frames: ReadonlyArray<ListFrame>) => {
  const held = new Map<string, { rev: number; titled: boolean }>();
  const found: Array<string> = [];

  for (const frame of frames) {
    if (ListFrame.guards.row(frame)) {
      const { id, rev, title } = frame.row;
      const last = held.get(id);

      if (last !== undefined && (rev < last.rev || (last.titled && title === null))) {
        found.push(`${id}@${rev}`);
      }

      held.set(id, {
        rev: Math.max(rev, last?.rev ?? rev),
        titled: title !== null || (last?.titled ?? false),
      });
    }
  }

  return found;
};

const brief = (rows: Rows, ids: ReadonlyArray<string>) =>
  ids.map((id) => {
    const row = rows.get(id);

    return { id, rev: row?.rev ?? null, title: row?.title ?? null, ui: row?.ui._tag ?? null };
  });

const answers = (page: Page) => page.locator('.answer[data-role="assistant"]');

const shipButton = (page: Page) => page.locator(".header-button[data-primary]");

const chatIn = (page: Page, ui: string) => page.locator(`main.chat[data-ui="${ui}"]`);

const chatSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
) => {
  let name = "";
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1100, height: 760 },
    });

    await context.addCookies([...cookies]);

    const page = await context.newPage();

    watchBrowser(page, "chat");
    let answer = "";

    await check("chat-streams", async () => {
      await page.goto(`${base}/`);
      name = await startSession(page, fixture, PROMPTS.ui);
      await page.locator('.connection[data-state="open"]').waitFor({ timeout: 30_000 });

      const streaming = page.locator('.answer[data-streaming="true"]');

      await streaming.waitFor({ timeout: TURN });

      const streamed = (await streaming.textContent()) ?? "";

      await page.locator(".live").waitFor({ state: "detached", timeout: TURN });
      answer = (await answers(page).last().textContent()) ?? "";

      return {
        ok: streamed.trim() !== "" && answer.startsWith(streamed.trim().slice(0, 20)),
        detail: { session: name, streamed, answer },
      };
    });

    await check("chat-reload", async () => {
      await page.reload();
      await answers(page).last().waitFor({ timeout: 30_000 });

      const users = await page.locator(".user-message").allTextContents();
      const replies = await answers(page).allTextContents();

      await page.screenshot({ path: join(evidence, "chat.png") });

      return {
        ok: users.length === 1 && users[0] === PROMPTS.ui && replies.at(-1) === answer,
        detail: { users, replies, screenshot: "chat.png" },
      };
    });

    await check("ship-hidden-clean", async () => {
      await chatIn(page, "settled").waitFor({ timeout: 30_000 });

      const buttons = await shipButton(page).count();

      await page.screenshot({ path: join(evidence, "ship-hidden-clean.png") });

      const { diff } = await changes({ base, headers, session: name });

      return {
        ok: buttons === 0 && diff === "",
        detail: { session: name, buttons, diff, screenshot: "ship-hidden-clean.png" },
      };
    });

    await check("chat-draws-diagram", async () => {
      await page.goto(`${base}/`);

      const drawn = await startSession(page, fixture, PROMPTS.diagram);

      await settledIn(page, 1);

      const answer = answers(page).last();

      await answer
        .locator(".diagram svg, .diagram[data-failed]")
        .first()
        .waitFor({ timeout: 30_000 });

      const shapes = await answer.locator(".diagram svg").count();
      const failed = await answer.locator(".diagram[data-failed]").count();
      const labels = (await answer.locator(".diagram svg").textContent()) ?? "";

      await page.screenshot({ path: join(evidence, "chat-diagram.png") });

      return {
        ok:
          shapes === 1 &&
          failed === 0 &&
          ["Idea", "Build", "Ship"].every((label) => labels.includes(label)),
        detail: {
          session: drawn,
          shapes,
          failed,
          labels,
          answer: await answer.innerHTML(),
          screenshot: "chat-diagram.png",
        },
      };
    });
  } finally {
    await browser.close();
  }
};

const startSession = async (page: Page, repo: string, text: string) => {
  await page.getByLabel("Repo").fill(repo);
  await page.getByLabel("First message").fill(text);
  await page.getByLabel("First message").press("Enter");
  await page.waitForURL(/\/s\/[^/]+$/u, { timeout: 30_000 });

  return decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
};

const row = (page: Page, id: string) => page.locator(`.session-row[data-session="${id}"]`);

const MARK = "raidenVerifyMark";

const marked = (page: Page) => page.evaluate((key) => Reflect.get(globalThis, key) === true, MARK);

const settledIn = async (page: Page, count: number) => {
  await answers(page)
    .nth(count - 1)
    .waitFor({ timeout: TURN });
  await page.locator(".live").waitFor({ state: "detached", timeout: TURN });

  return (await answers(page).last().textContent()) ?? "";
};

const sidebarSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
) => {
  const origin = { base, headers } satisfies Origin;
  const list = watchList(origin);
  const browser = await chromium.launch();
  const ids = { alpha: "", beta: "" };

  try {
    await list.opened;

    const context = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1280, height: 800 },
    });
    const other = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1280, height: 800 },
    });
    await context.addCookies([...cookies]);
    await other.addCookies([...cookies]);

    const page = await context.newPage();
    const watcher = await other.newPage();

    await check("list-new-row-live", async () => {
      await page.goto(`${base}/`);
      await page
        .locator('.list-connection[data-state="open"]')
        .waitFor({ state: "attached", timeout: 30_000 });
      ids.alpha = await startSession(page, fixture, PROMPTS.alpha);

      await watcher.goto(`${base}/`);
      await watcher
        .locator('.list-connection[data-state="open"]')
        .waitFor({ state: "attached", timeout: 30_000 });
      await row(watcher, ids.alpha).waitFor({ timeout: 30_000 });
      await watcher.evaluate((key) => Reflect.set(globalThis, key, true), MARK);

      await page.locator(".sidebar-new").click();
      await page.waitForURL(`${base}/new`);
      ids.beta = await startSession(page, fixture, PROMPTS.beta);

      await row(watcher, ids.beta).waitFor({ timeout: 30_000 });

      const rows = await list.until(
        "both rows on the list socket",
        (held) => held.has(ids.alpha) && held.has(ids.beta),
        30_000,
      );

      return {
        ok: (await marked(watcher)) && rows.get(ids.beta)?.repo === fixture,
        detail: { ids, noReload: await marked(watcher), rows: brief(rows, [ids.alpha, ids.beta]) },
      };
    });

    await check("list-title-live", async () => {
      const titled = (id: string) => row(watcher, id).locator(".title:not([data-untitled])");

      await titled(ids.alpha).waitFor({ timeout: TURN });
      await titled(ids.beta).waitFor({ timeout: TURN });

      const titles = [await titled(ids.alpha).textContent(), await titled(ids.beta).textContent()];
      const rows = await list.until(
        "both titles on the list socket",
        (held) => held.get(ids.alpha)?.title != null && held.get(ids.beta)?.title != null,
        30_000,
      );

      return {
        ok: (await marked(watcher)) && titles.every((title) => (title ?? "").trim() !== ""),
        detail: {
          titles,
          noReload: await marked(watcher),
          rows: brief(rows, [ids.alpha, ids.beta]),
        },
      };
    });

    await check("sidebar-two-sessions", async () => {
      const grouped = [
        await page
          .locator(`.fold-group[data-repo="${fixture}"] [data-session="${ids.alpha}"]`)
          .count(),
        await page
          .locator(`.fold-group[data-repo="${fixture}"] [data-session="${ids.beta}"]`)
          .count(),
      ];

      await row(page, ids.alpha).click();
      await page.waitForURL(`${base}/s/${ids.alpha}`);
      await page.locator(".user-message", { hasText: PROMPTS.alpha }).waitFor({ timeout: 30_000 });

      const first = await page.locator(".user-message").allTextContents();
      const current = await row(page, ids.alpha).getAttribute("aria-current");

      await page.screenshot({ path: join(evidence, "sidebar-desktop.png") });

      await row(page, ids.beta).click();
      await page.waitForURL(`${base}/s/${ids.beta}`);
      await page.locator(".user-message", { hasText: PROMPTS.beta }).waitFor({ timeout: 30_000 });

      const second = await page.locator(".user-message").allTextContents();

      return {
        ok:
          grouped.every((count) => count === 1) &&
          current === "page" &&
          first.length === 1 &&
          first[0] === PROMPTS.alpha &&
          second.length === 1 &&
          second[0] === PROMPTS.beta,
        detail: { grouped, current, first, second, screenshot: "sidebar-desktop.png" },
      };
    });

    await check("chat-two-contexts", async () => {
      await page.goto(`${base}/s/${ids.alpha}`);
      await watcher.goto(`${base}/s/${ids.alpha}`);

      for (const each of [page, watcher]) {
        await each.locator('.connection[data-state="open"]').waitFor({ timeout: 30_000 });
        await settledIn(each, 1);
      }

      await page.getByLabel("Message").fill(PROMPTS.again);
      await page.getByLabel("Message").press("Enter");

      const replies = [await settledIn(page, 2), await settledIn(watcher, 2)];
      const users = [
        await page.locator(".user-message").allTextContents(),
        await watcher.locator(".user-message").allTextContents(),
      ];

      return {
        ok:
          replies[0] !== "" &&
          replies[0] === replies[1] &&
          users.every((each) => each.length === 2 && each[1] === PROMPTS.again),
        detail: { replies, users },
      };
    });

    await check("phone-layout", async () => {
      const phone = await browser.newContext({
        extraHTTPHeaders: headers,
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });

      await phone.addCookies([...cookies]);

      const hand = await phone.newPage();

      await hand.goto(`${base}/`);
      await row(hand, ids.alpha).waitFor({ timeout: 30_000 });

      const listing = {
        sidebar: await hand.locator(".sidebar").isVisible(),
        composer: await hand.getByLabel("First message").isVisible(),
      };

      await hand.screenshot({ path: join(evidence, "sidebar-phone.png") });
      await hand.locator(".sidebar-new").tap();
      await hand.waitForURL(`${base}/new`);
      await hand.getByLabel("First message").waitFor({ timeout: 30_000 });

      const starting = {
        sidebar: await hand.locator(".sidebar").isVisible(),
        composer: await hand.getByLabel("First message").isVisible(),
        back: await hand.locator(".back").isVisible(),
      };

      await hand.screenshot({ path: join(evidence, "new-phone.png") });
      await hand.locator(".back").tap();
      await hand.waitForURL(`${base}/`);
      await row(hand, ids.alpha).waitFor({ timeout: 30_000 });
      await row(hand, ids.alpha).tap();
      await hand.waitForURL(`${base}/s/${ids.alpha}`);
      await hand.locator(".user-message").first().waitFor({ timeout: 30_000 });

      const chatting = {
        sidebar: await hand.locator(".sidebar").isVisible(),
        back: await hand.locator(".back").isVisible(),
      };

      await hand.screenshot({ path: join(evidence, "chat-phone.png") });
      await hand.locator(".back").tap();
      await hand.waitForURL(`${base}/`);
      await phone.close();

      return {
        ok:
          listing.sidebar &&
          !listing.composer &&
          !starting.sidebar &&
          starting.composer &&
          starting.back &&
          !chatting.sidebar &&
          chatting.back,
        detail: {
          listing,
          starting,
          chatting,
          screenshots: ["sidebar-phone.png", "new-phone.png", "chat-phone.png"],
        },
      };
    });

    await check("list-turn-not-behind-title", async () => {
      const id = `verify-gamma-${process.pid}`;

      await createSession(
        origin,
        { id, repo: fixture, text: PROMPTS.alpha },
        `verify-gamma-${process.pid}`,
      );

      const settled = await list.until("the first turn settled on the list socket", (held) => {
        const each = held.get(id);

        return each !== undefined && Ui.guards.settled(each.ui) && each.title === null;
      });
      const settledRev = settled.get(id)?.rev ?? 0;

      await submit({ ...origin, session: id }, PROMPTS.again, `verify-gamma-again-${process.pid}`);
      await list.until(
        "the second turn and the title on the list socket",
        (held) => (held.get(id)?.rev ?? 0) > settledRev && held.get(id)?.title != null,
      );

      const ours = list
        .frames()
        .flatMap((frame) =>
          ListFrame.guards.row(frame) && frame.row.id === id ? [frame.row] : [],
        );
      const turned = ours.findIndex(
        (each) => each.rev > settledRev && Ui.guards.running_turn(each.ui),
      );
      const titled = ours.findIndex((each) => each.title !== null);

      return {
        ok: turned !== -1 && titled !== -1 && turned < titled,
        detail: {
          settledRev,
          turned,
          titled,
          frames: ours.map((each) => ({
            rev: each.rev,
            ui: each.ui._tag,
            titled: each.title !== null,
          })),
        },
      };
    });

    await check("list-no-rollback", async () => {
      const frames = list.frames();
      const ours = frames.filter(
        (frame) =>
          ListFrame.guards.row(frame) && (frame.row.id === ids.alpha || frame.row.id === ids.beta),
      );
      const inOrder = ours.reduce(fold, new Map());
      const scrambled = [...ours]
        .reverse()
        .flatMap((frame) => [frame, frame])
        .reduce(fold, new Map());
      const listing = await listSessions(origin);
      const fetched = new Map(listing.sessions.map((each) => [each.id, each]));
      const expected = brief(inOrder, [ids.alpha, ids.beta]);

      return {
        ok:
          ids.alpha !== "" &&
          ids.beta !== "" &&
          ours.length > 0 &&
          backwards(frames).length === 0 &&
          JSON.stringify(brief(scrambled, [ids.alpha, ids.beta])) === JSON.stringify(expected) &&
          JSON.stringify(brief(fetched, [ids.alpha, ids.beta])) === JSON.stringify(expected),
        detail: {
          frames: ours.length,
          backwards: backwards(frames),
          inOrder: expected,
          scrambled: brief(scrambled, [ids.alpha, ids.beta]),
          fetched: brief(fetched, [ids.alpha, ids.beta]),
        },
      };
    });
  } finally {
    list.close();
    await browser.close();
  }
};

const cloneFailed = (rows: Rows, id: string) => {
  const ui = rows.get(id)?.ui;

  return ui !== undefined && Ui.guards.error(ui) && ui.cause === "clone";
};

const repoSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
  token: string | undefined,
) => {
  const origin = { base, headers } satisfies Origin;
  const title = `Raiden Fixture ${process.pid}`;
  const frames: Array<string> = [];
  const pr = { id: "", number: 0 };
  const mainBefore = await mainSha(fixture);
  const list = watchList(origin);
  const browser = await chromium.launch();

  const capture = (page: Page) => {
    page.on("websocket", (socket) => {
      socket.on("framereceived", (frame) => frames.push(String(frame.payload)));
    });

    return page;
  };

  try {
    await list.opened;

    const context = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1280, height: 800 },
    });
    const phone = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });

    await context.addCookies([...cookies]);
    await phone.addCookies([...cookies]);

    const page = capture(await context.newPage());
    const hand = capture(await phone.newPage());
    const failure = page.locator('.session-state[data-state="clone_failed"]');

    await check("clone-failed-retry", async () => {
      const missing = `${fixture}-missing`;

      await page.goto(`${base}/new`);

      const id = await startSession(page, missing, PROMPTS.alpha);
      const first = await list.until("the clone to fail", (rows) => cloneFailed(rows, id), 60_000);
      const failedRev = first.get(id)?.rev ?? 0;

      await failure.getByRole("button", { name: "Retry" }).click();

      const again = await list.until(
        "the retried clone to fail again",
        (rows) => (rows.get(id)?.rev ?? 0) > failedRev && cloneFailed(rows, id),
        60_000,
      );

      await failure.waitFor({ timeout: 30_000 });
      await page.screenshot({ path: join(evidence, "clone-failed.png") });

      const shown = {
        failed: await failure.isVisible(),
        retry: await failure.getByRole("button", { name: "Retry" }).isVisible(),
        cloning: await page.getByText("Cloning").isVisible(),
        working: await page.locator(".live").isVisible(),
        ship: await shipButton(page).count(),
      };

      return {
        ok: shown.failed && shown.retry && !shown.cloning && !shown.working && shown.ship === 0,
        detail: {
          id,
          repo: missing,
          failedRev,
          retriedRev: again.get(id)?.rev ?? null,
          shown,
          screenshot: "clone-failed.png",
        },
      };
    });

    const listing = await listSessions(origin);
    const older = listing.sessions.filter((each) => each.repo.startsWith("verify/alpha-"));
    const adopted = older.find((each) => !Ui.guards.error(each.ui)) ?? older[0];

    if (adopted === undefined) {
      skip("adopted-clone-failed", "this state holds no session from before repos were cloned");
    } else {
      await check("adopted-clone-failed", async () => {
        await page.goto(`${base}/s/${adopted.id}`);
        await failure.waitFor({ timeout: 60_000 });
        await page.locator(".user-message").first().waitFor({ timeout: 30_000 });
        await page.screenshot({ path: join(evidence, "adopted-clone-failed.png") });

        const shown = {
          retry: await failure.getByRole("button", { name: "Retry" }).isVisible(),
          users: await page.locator(".user-message").count(),
          working: await page.locator(".live").isVisible(),
        };

        return {
          ok: shown.retry && shown.users > 0 && !shown.working,
          detail: {
            id: adopted.id,
            repo: adopted.repo,
            uiBefore: adopted.ui._tag,
            shown,
            screenshot: "adopted-clone-failed.png",
          },
        };
      });
    }

    await check("edit-shows-diff", async () => {
      await page.goto(`${base}/new`);
      pr.id = await startSession(page, fixture, `Change the README title to "${title}".`);
      await settledIn(page, 1);

      const panel = async (each: Page) => {
        await each.getByRole("button", { name: "Changes" }).click();

        const file = each.locator('.change-file[data-file="README.md"]');

        await file.getByText(title).first().waitFor({ timeout: 30_000 });

        return file.count();
      };

      const desktop = await panel(page);

      const offered = page.locator('.header-button[data-ship="ship"]');

      await offered.waitFor({ timeout: 30_000 });

      const label = (await offered.textContent()) ?? "";

      await page.screenshot({ path: join(evidence, "changes-desktop.png") });
      await hand.goto(`${base}/s/${pr.id}`);
      await hand.locator('.connection[data-state="open"]').waitFor({ timeout: 30_000 });

      const mobile = await panel(hand);

      await hand.screenshot({ path: join(evidence, "changes-phone.png") });

      const { diff } = await changes({ ...origin, session: pr.id });

      return {
        ok: desktop === 1 && mobile === 1 && label === "Ship" && diff.includes(`+# ${title}`),
        detail: {
          id: pr.id,
          desktop,
          mobile,
          label,
          diff,
          screenshots: ["changes-desktop.png", "changes-phone.png"],
        },
      };
    });

    await check("ship-opens-pr", async () => {
      await page.locator('.header-button[data-ship="ship"]').click();

      const link = page.locator('.session-state[data-state="pr_open"] a');

      await link.waitFor({ timeout: TURN });
      await chatIn(page, "pr_open").waitFor({ timeout: 30_000 });
      pr.number = Number((await link.getAttribute("href"))?.split("/").at(-1));

      const buttons = await shipButton(page).count();

      await page.screenshot({ path: join(evidence, "pr-open-desktop.png") });
      await hand.goto(`${base}/s/${pr.id}`);
      await hand.locator('.session-state[data-state="pr_open"] a').waitFor({ timeout: 30_000 });
      await hand.screenshot({ path: join(evidence, "pr-open-phone.png") });

      const viewed = Schema.decodeUnknownSync(PullRequest)(
        (
          await gh([
            "pr",
            "view",
            String(pr.number),
            "--repo",
            fixture,
            "--json",
            "headRefName,state,files",
          ])
        ).out,
      );
      const diff = (await gh(["pr", "diff", String(pr.number), "--repo", fixture])).out;
      const files = viewed.files.map((file) => file.path);

      return {
        ok:
          viewed.headRefName === `raiden/${pr.id}` &&
          viewed.state === "OPEN" &&
          buttons === 0 &&
          files.length === 1 &&
          files[0] === "README.md" &&
          diff.includes(`+# ${title}`),
        detail: {
          number: pr.number,
          buttons,
          head: viewed.headRefName,
          state: viewed.state,
          files,
          diff,
          screenshots: ["pr-open-desktop.png", "pr-open-phone.png"],
        },
      };
    });

    await check("push-update", async () => {
      const again = `${title} v2`;

      await page.getByLabel("Message").fill(`Change the README title to "${again}".`);
      await page.getByLabel("Message").press("Enter");
      await settledIn(page, 2);

      const offered = page.locator('.header-button[data-ship="update"]');

      await offered.waitFor({ timeout: 30_000 });

      const label = (await offered.textContent()) ?? "";

      await page.screenshot({ path: join(evidence, "push-update.png") });
      await offered.click();
      await chatIn(page, "shipping")
        .or(chatIn(page, "pr_open"))
        .first()
        .waitFor({ timeout: 30_000 });
      await chatIn(page, "pr_open").waitFor({ timeout: TURN });

      const number = Number(
        (await page.locator('.session-state[data-state="pr_open"] a').getAttribute("href"))
          ?.split("/")
          .at(-1),
      );
      const viewed = Schema.decodeUnknownSync(PullRequest)(
        (
          await gh([
            "pr",
            "view",
            String(pr.number),
            "--repo",
            fixture,
            "--json",
            "headRefName,state,files",
          ])
        ).out,
      );
      const diff = (await gh(["pr", "diff", String(pr.number), "--repo", fixture])).out;
      const files = viewed.files.map((file) => file.path);

      return {
        ok:
          label === "Push update" &&
          number === pr.number &&
          viewed.state === "OPEN" &&
          files.length === 1 &&
          files[0] === "README.md" &&
          diff.includes(`+# ${again}`) &&
          (await shipButton(page).count()) === 0,
        detail: {
          label,
          number,
          state: viewed.state,
          files,
          diff,
          screenshot: "push-update.png",
        },
      };
    });

    await check("i5-push-scope", async () => {
      const contract = await run(
        ["vitest", "run", "src/github/proxy.test.ts"],
        "proxy-contract.log",
        {},
      );
      const mainAfter = await mainSha(fixture);

      return {
        ok: contract === 0 && mainBefore !== "" && mainAfter === mainBefore,
        detail: { contract, log: "proxy-contract.log", mainBefore, mainAfter },
      };
    });

    await check("i4-token-absent", async () => {
      const built = await run(["vite", "build"], "build.log");
      const sources = {
        socketFrames: frames.join("\n"),
        liveSnapshot: await firstFrame({ ...origin, session: pr.id }),
        listing: JSON.stringify(await listSessions(origin)),
        bundle: readTree(join(root, "dist")),
        evidence: readTree(evidence),
      };
      const found =
        token === undefined
          ? ["no token to look for"]
          : Object.entries(sources).flatMap(([name, text]) => (text.includes(token) ? [name] : []));

      return {
        ok: built === 0 && frames.length > 0 && found.length === 0,
        detail: {
          built,
          frames: frames.length,
          scanned: Object.fromEntries(
            Object.entries(sources).map(([name, text]) => [name, text.length]),
          ),
          found,
        },
      };
    });
  } finally {
    await check("pr-cleanup", async () => {
      if (pr.id === "") {
        return { ok: true, detail: { skipped: "no edit session" } };
      }

      const branch = `repos/${fixture}/git/refs/heads/raiden/${pr.id}`;
      const closed =
        pr.number > 0 ? await gh(["pr", "close", String(pr.number), "--repo", fixture]) : null;
      const deleted = await gh(["api", "-X", "DELETE", branch]);
      const gone = await gh(["api", `repos/${fixture}/git/ref/heads/raiden/${pr.id}`]);
      const state =
        pr.number > 0
          ? (
              await gh([
                "pr",
                "view",
                String(pr.number),
                "--repo",
                fixture,
                "--json",
                "state",
                "-q",
                ".state",
              ])
            ).out
          : null;

      return {
        ok: gone.out.includes('"Not Found"') && (pr.number === 0 || state === "CLOSED"),
        detail: {
          number: pr.number,
          branch: `raiden/${pr.id}`,
          closed: closed?.code ?? null,
          deleted: deleted.code,
          state,
          refGone: gone.out.includes('"Not Found"'),
        },
      };
    });
    list.close();
    await browser.close();
  }
};

const vaultWrite = async (base: string, headers: Record<string, string>) => {
  const token = await githubToken();

  await check("vault-write", async () => {
    if (token === undefined) {
      return { ok: false, detail: { error: "gh auth token printed nothing" } };
    }

    const status = await storeGithubToken({ base, headers }, token);

    return { ok: status.github === "active", detail: { status } };
  });

  return token;
};

const keychain = (service: string) =>
  new Promise<string | undefined>((resolve) => {
    execFile(
      "security",
      ["find-generic-password", "-s", service, "-w"],
      { timeout: 15_000 },
      (error, stdout) => {
        const value = stdout.trim();

        resolve(error === null && value !== "" ? value : undefined);
      },
    );
  });

const refusal = async (attempt: Promise<ModelChoice>) => {
  try {
    await attempt;

    return { status: 200, message: "" };
  } catch (error) {
    return error instanceof RequestFailed
      ? { status: error.status, message: error.message }
      : { status: 0, message: String(error) };
  }
};

const SessionView = Schema.fromJsonString(
  Schema.Struct({
    view: Schema.Struct({
      entries: Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          model: Schema.optional(
            Schema.Array(
              Schema.Struct({
                role: Schema.String,
                provider: Schema.optional(Schema.String),
                model: Schema.optional(Schema.String),
              }),
            ),
          ),
        }),
      ),
      docs: Schema.Struct({ "pi.agent": Schema.optional(AgentDoc) }),
    }),
  }),
);

const sessionModel = async (endpoint: Endpoint) => {
  const { view } = Schema.decodeUnknownSync(SessionView)(await firstFrame(endpoint));
  const replied = view.entries
    .flatMap((entry) => entry.model ?? [])
    .filter((message) => message.role === "assistant")
    .at(-1);

  return {
    chosen: view.docs["pi.agent"]?.model ?? null,
    replied: replied === undefined ? null : `${replied.provider}/${replied.model}`,
  };
};

const SWITCH = { provider: "cloudflare", model: "@cf/zai-org/glm-5.3" } as const;

const OWNER_MODELS = [
  { provider: "chatgpt", model: "gpt-6.1-sol", keychain: undefined },
  { provider: "opencode-go", model: "deepseek-v4.1-flash", keychain: "raiden-opencode-go" },
  { provider: "anthropic", model: "claude-haiku-4-5", keychain: "raiden-anthropic" },
  { provider: "claude", model: "claude-haiku-4-5", keychain: "raiden-claude" },
] as const;

const KEYS = [
  { vendor: "opencode-go", prefix: "sk-", credential: "API key" },
  { vendor: "anthropic", prefix: "sk-", credential: "API key" },
  { vendor: "claude", prefix: "sk-ant-oat01-", credential: "Setup token" },
] as const;

const modelSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
  token: string | undefined,
) => {
  const origin = { base, headers } satisfies Origin;
  const endpoint = { base, session: `${session}-model`, headers };
  const secrets = new Set(token === undefined ? [] : [token]);
  const traffic: Array<string> = [];
  const browser = await chromium.launch();
  const view = watchView(endpoint);

  try {
    const context = await browser.newContext({
      viewport: { width: 1100, height: 760 },
    });

    await context.addCookies([...cookies]);

    const page = await context.newPage();

    page.on("websocket", (socket) => {
      socket.on("framereceived", (frame) => traffic.push(String(frame.payload)));
    });
    page.on("response", (response) => {
      if (response.request().resourceType() === "fetch") {
        void response.text().then(
          (text) => traffic.push(text),
          () => 0,
        );
      }
    });

    let status = await modelsStatus(origin);

    record("models-status", true, {
      chatgpt: status.chatgpt._tag,
      anthropic: status.anthropic,
      "opencode-go": status["opencode-go"],
      claude: status.claude,
    });

    if (Login.guards.active(status.chatgpt)) {
      skip("chatgpt-device-start", "ChatGPT is signed in; a new device login would replace it");
    } else {
      await check("chatgpt-device-start", async () => {
        const started = (await beginChatgpt(origin)).chatgpt;
        const pending = Login.guards.pending(started) ? started : undefined;

        await page.goto(`${base}/settings`);

        const shown = await page.locator(".device-user-code").textContent({ timeout: 30_000 });

        await page.screenshot({ path: join(evidence, "settings-device-code.png") });

        const after = (await forgetChatgpt(origin)).chatgpt;

        return {
          ok:
            pending !== undefined &&
            /^[A-Z0-9-]{6,12}$/u.test(pending.userCode) &&
            pending.url === VERIFICATION_URL &&
            pending.expiresAt > Date.now() &&
            shown === pending.userCode &&
            Login.guards.signed_out(after),
          detail: {
            url: pending?.url ?? null,
            codeShape: pending?.userCode.replaceAll(/[A-Z0-9]/gu, "X") ?? null,
            shownInSettings: shown === pending?.userCode,
            after: after._tag,
            screenshot: "settings-device-code.png",
          },
        };
      });
    }

    for (const { vendor, prefix, credential } of KEYS) {
      if (status[vendor] === "active") {
        skip(`key-refused-${vendor}`, "a key is already saved");
        continue;
      }

      if (vendor === "claude" && values.stage === undefined) {
        skip("key-refused-claude", "the Claude container runs only on a stage");
        continue;
      }

      await check(`key-refused-${vendor}`, async () => {
        const bad = `${prefix}raiden-verify-${process.pid}-${vendor}`;
        const row = page.locator(`.settings-row[data-provider="${vendor}"]`);
        const screenshot = `settings-key-refused-${vendor}.png`;

        secrets.add(bad);
        await page.goto(`${base}/settings`);
        await row.getByLabel(new RegExp(`${credential}$`, "u")).fill(bad);
        await row.getByRole("button", { name: "Save" }).click();
        await row.locator(".key-form[data-refused]").waitFor({ timeout: 60_000 });

        const shown = (await row.locator(".settings-text .quiet").textContent()) ?? "";

        await page.screenshot({ path: join(evidence, screenshot) });

        const after = (await modelsStatus(origin))[vendor];

        return {
          ok: shown.includes("refused the key") && after === "signed_out",
          detail: { shown, after, screenshot },
        };
      });
    }

    if (!containers) {
      skip("model-switch", NEEDS_CONTAINER);

      return;
    }

    await check("model-switch", async () => {
      const chosen = `${SWITCH.provider}/${SWITCH.model}`;

      await createSession(
        origin,
        { id: endpoint.session, repo: fixture, text: PROMPTS.alpha },
        `verify-model-create-${process.pid}`,
      );
      await view.until("the first turn to settle", settled);

      const before = await sessionModel(endpoint);

      await page.goto(`${base}/s/${encodeURIComponent(endpoint.session)}`);
      await page.locator(".model-chip").click();
      await page
        .locator(`.model-option[data-model="${chosen}"]:enabled`)
        .waitFor({ timeout: 30_000 });

      const locked = await page.locator(".model-option:disabled").count();

      await page.screenshot({ path: join(evidence, "model-menu.png") });
      await page.locator(`.model-option[data-model="${chosen}"]`).click();
      await page.locator(`.model-chip[data-model="${chosen}"]`).waitFor({ timeout: 30_000 });
      await submit(endpoint, PROMPTS.beta, `verify-model-${process.pid}`);

      const model = await view.until(
        "the turn on the chosen model",
        (each) => settled(each) && usersSaying(each, PROMPTS.beta) > 0,
      );
      const after = await sessionModel(endpoint);

      await page.screenshot({ path: join(evidence, "model-switched.png") });

      return {
        ok:
          before.replied === `${DEFAULT_MODEL.provider}/${DEFAULT_MODEL.id}` &&
          after.chosen?.modelId === SWITCH.model &&
          after.replied === chosen &&
          answerAfter(model, PROMPTS.beta).trim() !== "",
        detail: {
          before,
          after,
          locked,
          answer: answerAfter(model, PROMPTS.beta),
          screenshots: ["model-menu.png", "model-switched.png"],
        },
      };
    });

    for (const owned of OWNER_MODELS) {
      const service = owned.keychain;
      const key =
        owned.provider === "chatgpt" || status[owned.provider] === "active" || service === undefined
          ? undefined
          : await keychain(service);

      if (key !== undefined && owned.provider !== "chatgpt") {
        secrets.add(key);
        status = await storeKey(origin, owned.provider, key);
      }

      if (!unlocked(status, owned.provider)) {
        await check(`model-locked-${owned.provider}`, async () => {
          const refused = await refusal(
            setModel(endpoint, { provider: owned.provider, model: owned.model }),
          );

          return {
            ok: refused.status === 409 && refused.message.includes("isn't signed in"),
            detail: refused,
          };
        });
        skip(
          `turn-${owned.provider}`,
          owned.provider === "chatgpt"
            ? "needs the owner's ChatGPT device sign-in in Settings"
            : `needs ${owned.provider} signed in through Settings or the ${service} keychain entry`,
        );
        continue;
      }

      await check(`turn-${owned.provider}`, async () => {
        const prompt = `Reply with one word: ${owned.provider}.`;

        await setModel(endpoint, { provider: owned.provider, model: owned.model });
        await submit(endpoint, prompt, `verify-${owned.provider}-${process.pid}`);

        const model = await view.until(
          `the ${owned.provider} turn`,
          (each) => settled(each) && usersSaying(each, prompt) > 0,
        );
        const after = await sessionModel(endpoint);

        return {
          ok:
            after.replied === `${owned.provider}/${owned.model}` &&
            answerAfter(model, prompt).trim() !== "",
          detail: { after, answer: answerAfter(model, prompt) },
        };
      });
    }

    await check("secrets-absent", async () => {
      const built = await run(["vite", "build"], "build-models.log");
      const sources = {
        browserTraffic: traffic.join("\n"),
        liveSnapshot: await firstFrame(endpoint),
        listing: JSON.stringify(await listSessions(origin)),
        models: JSON.stringify(await modelsStatus(origin)),
        bundle: readTree(join(root, "dist")),
        evidence: readTree(evidence),
      };
      const found = [...secrets].flatMap((secret, index) =>
        Object.entries(sources).flatMap(([source, text]) =>
          text.includes(secret) ? [`secret ${index} in ${source}`] : [],
        ),
      );
      const vault = await scanSecrets(origin, sources);

      return {
        ok:
          built === 0 &&
          traffic.length > 0 &&
          secrets.size + vault.stored > 0 &&
          found.length === 0 &&
          vault.found.length === 0,
        detail: {
          built,
          secrets: secrets.size,
          vault,
          scanned: Object.fromEntries(
            Object.entries(sources).map(([source, text]) => [source, text.length]),
          ),
          found,
        },
      };
    });
  } finally {
    view.close();
    await browser.close();
  }
};

const pickerSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
  token: string | undefined,
) => {
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1280, height: 800 },
    });

    await context.addCookies([...cookies]);

    const page = await context.newPage();
    const bodies: Array<string> = [];

    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/repos") {
        void response.text().then((text) => bodies.push(text));
      }
    });

    const picker = page.getByRole("combobox", { name: "Repo" });
    const option = page.getByRole("option", { name: fixture, exact: true });

    await check("picker-lists-repos", async () => {
      await page.goto(`${base}/new`);
      await picker.click();
      await page
        .getByRole("status")
        .filter({ hasText: "Your projects and GitHub repositories" })
        .waitFor({ timeout: 60_000 });

      const listed = await page.getByRole("option").count();

      await picker.fill(fixture.split("/").at(-1) ?? fixture);
      await option.waitFor({ timeout: 30_000 });
      await page.screenshot({ path: join(evidence, "picker.png") });

      const leaked = token !== undefined && bodies.some((body) => body.includes(token));

      return {
        ok: listed > 0 && bodies.length > 0 && !leaked,
        detail: { listed, pages: bodies.length, tokenInBody: leaked, screenshot: "picker.png" },
      };
    });

    await check("picker-starts-session", async () => {
      await option.click();

      const picked = await picker.inputValue();

      await page.getByLabel("First message").fill(PROMPTS.alpha);
      await page.getByLabel("First message").press("Enter");
      await page.waitForURL(/\/s\/[^/]+$/u, { timeout: 30_000 });

      const id = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
      const listing = await listSessions({ base, headers });
      const started = listing.sessions.find((each) => each.id === id);

      await page.screenshot({ path: join(evidence, "picker-started.png") });

      return {
        ok: picked === fixture && started?.repo === fixture,
        detail: { picked, id, repo: started?.repo ?? null, screenshot: "picker-started.png" },
      };
    });
  } finally {
    await browser.close();
  }
};

const subagentSteps = async (base: string, headers: Record<string, string>, fixture: string) => {
  const origin = { base, headers } satisfies Origin;
  const endpoint = { base, session: `${session}-captain`, headers };
  const view = watchView(endpoint);

  try {
    await check("subagent-spawn", async () => {
      const prompt =
        'Use the subagent_spawn tool to spawn one subagent with title "Check README" and prompt "Read README.md and reply with its first line." Then tell me you spawned it.';

      await createSession(
        origin,
        { id: endpoint.session, repo: fixture, text: prompt },
        `verify-subagent-${process.pid}`,
      );

      const model = await view.until("the captain turn to settle", settled, TURN);
      const spawned = ranIn(model, "subagent_spawn");
      const listing = await listSessions(origin);
      const children = listing.sessions.filter(
        (each) => each.parent === endpoint.session && each.kind === "subagent",
      );

      return {
        ok: spawned.length > 0 && children.length > 0,
        detail: {
          session: endpoint.session,
          spawned,
          children: children.map((each) => ({
            id: each.id,
            title: each.title,
            parent: each.parent ?? null,
            kind: each.kind ?? null,
            ui: each.ui._tag,
          })),
        },
      };
    });
  } finally {
    view.close();
  }
};

const smokeSteps = async (base: string, headers: Record<string, string>) => {
  const ping = async () => {
    const response = await fetch(`${base}/api/sessions/${session}/ping`, {
      method: "POST",
      headers,
    });

    return { status: response.status, body: pongOf(await response.text()) };
  };

  await check("doctor-health", async () => {
    const response = await fetch(`${base}/api/health`, { headers });
    const body = healthOf(await response.text());

    return { ok: response.status === 200, detail: { status: response.status, body } };
  });

  await check("ui-shell", async () => {
    const response = await fetch(`${base}/`, { headers });
    const html = await response.text();

    return {
      ok: response.status === 200 && html.includes('id="root"'),
      detail: { status: response.status, hasRoot: html.includes('id="root"') },
    };
  });

  await check("ping-http", async () => {
    const first = await ping();
    const second = await ping();
    const counted = [first, second].map(({ body }) => body.pings);

    return {
      ok:
        first.status === 200 &&
        second.status === 200 &&
        first.body.session === session &&
        counted[1] === (counted[0] ?? 0) + 1,
      detail: { first, second },
    };
  });

  await check("live-snapshot", async () => {
    const frame = Schema.decodeUnknownSync(Schema.fromJsonString(SNAPSHOT))(
      await firstFrame({ base, session, headers }),
    );

    return { ok: frame.rev === 0, detail: frame };
  });

  await check("live-needs-upgrade", async () => {
    const response = await fetch(`${base}/api/sessions/${session}/live`, { headers });

    return { ok: response.status === 426, detail: { status: response.status } };
  });

  await check("cross-site-refused", async () => {
    const response = await fetch(`${base}/api/sessions/${session}/ping`, {
      method: "POST",
      headers: { ...headers, Origin: "https://elsewhere.example" },
    });

    return { ok: response.status === 403, detail: { status: response.status } };
  });

  await check("session-debug", async () => {
    const info = await sessionDebug({ base, session, headers });

    return {
      ok: info.session === session && info.phase._tag === "new" && info.parent === null,
      detail: {
        session: info.session,
        phase: info.phase._tag,
        ui: info.ui._tag,
        rev: info.rev,
        events: info.events.length,
      },
    };
  });
};

const drive = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
) => {
  if (want("smoke")) {
    await smokeSteps(base, headers);
  }

  const needsVault =
    want("skills") ||
    want("picker") ||
    want("chat") ||
    want("sidebar") ||
    want("edit") ||
    want("media") ||
    want("models") ||
    want("subagents") ||
    want("sandbox");

  const token = needsVault ? await vaultWrite(base, headers) : undefined;

  if (want("skills")) {
    await skillSteps(base, headers, cookies, fixture, token);
  }

  if (want("picker")) {
    await pickerSteps(base, headers, cookies, fixture, token);
  }

  if (!containers) {
    for (const suite of ["chat", "sidebar", "edit", "subagents", "media"]) {
      if (want(suite)) {
        skip(suite, NEEDS_CONTAINER);
      }
    }

    if (want("models")) {
      await modelSteps(base, headers, cookies, fixture, token);
    }

    return;
  }

  if (want("chat")) {
    await chatSteps(base, headers, cookies, fixture);

    await check("submit-idempotent", async () => {
      const endpoint = { base, session: `${session}-once`, headers };
      const key = `verify-${process.pid}`;
      const view = watchView(endpoint);

      try {
        await createSession(
          { base, headers },
          { id: endpoint.session, repo: fixture, text: PROMPTS.alpha },
          `verify-once-create-${process.pid}`,
        );
        await view.until("the first turn to settle", settled);

        const first = await submit(endpoint, PROMPTS.once, key);
        const retried = await submit(endpoint, PROMPTS.once, key);
        const model = await view.until(
          "the turn to settle",
          (each) => settled(each) && usersSaying(each, PROMPTS.once) > 0,
        );
        const late = await submit(endpoint, PROMPTS.once, key);
        const users = usersSaying(model, PROMPTS.once);
        const at = model.lines.findIndex(
          (line) => line.role === "user" && line.text === PROMPTS.once,
        );
        const replies = model.lines
          .slice(at + 1)
          .filter((line) => line.role === "assistant").length;

        return {
          ok: first.accepted && !retried.accepted && !late.accepted && users === 1 && replies === 1,
          detail: {
            session: endpoint.session,
            first,
            retried,
            late,
            users,
            replies,
            answer: answerAfter(model, PROMPTS.once),
          },
        };
      } finally {
        view.close();
      }
    });
  }

  if (want("sidebar")) {
    await sidebarSteps(base, headers, cookies, fixture);
  }

  if (want("edit")) {
    await repoSteps(base, headers, cookies, fixture, token);
  }

  if (want("subagents")) {
    await subagentSteps(base, headers, fixture);
  }

  if (want("media")) {
    await mediaSteps({ base, headers, cookies, fixture, evidence, check, turn: TURN });
  }

  if (want("models")) {
    await modelSteps(base, headers, cookies, fixture, token);
  }
};

const ranIn = (model: Transcript, name: string) =>
  model.lines.flatMap((line) =>
    line.tool?.name === name
      ? [
          {
            command: line.text,
            exit: line.tool.exit ?? null,
            failed: line.tool.failed,
            output: line.tool.output.slice(-600),
          },
        ]
      : [],
  );

const endsWithBanana = (answer: string) => /banana[\s.!*_"'`)\]]*$/iu.test(answer.trim());

const skillSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
  token: string | undefined,
) => {
  const origin = { base, headers };
  const browser = await chromium.launch();
  let loaded = "";

  try {
    await check("skills-synced", async () => {
      const synced = await syncSkills(origin, DEFAULT_SOURCE);
      const context = await browser.newContext({
        extraHTTPHeaders: headers,
        viewport: { width: 1100, height: 900 },
      });

      await context.addCookies([...cookies]);

      const page = await context.newPage();

      await page.goto(`${base}/settings`);

      const section = page.locator('section[aria-label="Skills"][data-state="synced"]');

      await section.waitFor({ timeout: 30_000 });
      await section.locator(".skills-list summary").click();
      await section.locator("li[data-skill]").first().waitFor({ timeout: 10_000 });
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(evidence, "settings-skills.png"), fullPage: true });

      const shown = await section.locator("li[data-skill]").count();
      const sha = await section.locator("[data-sha]").getAttribute("data-sha");
      const body = JSON.stringify(synced);

      loaded =
        (synced.skills.find((each) => each.name === "recap") ?? synced.skills[0])?.name ?? "";

      return {
        ok:
          /^[0-9a-f]{40}$/u.test(synced.sha ?? "") &&
          synced.error === null &&
          synced.skills.length > 0 &&
          shown === synced.skills.length &&
          sha === synced.sha &&
          (token === undefined || !body.includes(token)),
        detail: {
          source: synced.source,
          sha: synced.sha,
          skills: synced.skills.map((each) => each.name),
          skipped: [...synced.skipped],
          shown,
          tokenInAnswer: token !== undefined && body.includes(token),
          screenshot: "settings-skills.png",
        },
      };
    });

    await check("chat-skill-picker", async () => {
      if (!loaded) return { ok: false, detail: { error: "no synced skill to pick" } };

      const context = await browser.newContext({ extraHTTPHeaders: headers });
      try {
        await context.addCookies([...cookies]);
        const page = await context.newPage();
        const id = `${session}-picker`;
        await createSession(
          origin,
          { id, repo: fixture, text: "Check the composer" },
          `verify-${id}`,
        );
        await page.goto(`${base}/s/${id}`);
        const draft = page.getByLabel("Message", { exact: true });
        const prefix = "Please use ";
        const suffix = " for this task";
        const choice = page.getByRole("option", { name: `$${loaded}`, exact: true }).first();
        await draft.fill(`${prefix}$${loaded}`);
        await choice.waitFor();
        await draft.press("Escape");
        await choice.waitFor({ state: "hidden" });
        const dismissed = await draft.inputValue();
        const inserted = [];
        for (const mode of ["keyboard", "click"]) {
          await draft.fill(prefix + suffix);
          await draft.press("Home");
          for (const _ of prefix) await draft.press("ArrowRight");
          await draft.pressSequentially(`$${loaded}`);
          await choice.waitFor();
          if (mode === "keyboard") {
            await page.screenshot({ path: join(evidence, "chat-skill-picker.png") });
            await draft.press("Enter");
          } else {
            await choice.click();
          }
          await choice.waitFor({ state: "hidden" });
          inserted.push(await draft.inputValue());
        }
        return {
          ok:
            dismissed === `${prefix}$${loaded}` &&
            inserted.every((text) => text === `${prefix}$${loaded}${suffix}`),
          detail: { dismissed, inserted, screenshot: "chat-skill-picker.png" },
        };
      } finally {
        await context.close();
      }
    });

    if (!containers) {
      skip("instructions-obeyed", NEEDS_CONTAINER);
      skip("skill-loaded", NEEDS_CONTAINER);

      return;
    }

    await check("instructions-obeyed", async () => {
      const before = await readInstructions(origin);
      const endpoint = { base, session: `${session}-rule`, headers };
      const view = watchView(endpoint);

      try {
        await saveInstructions(origin, RULE);
        await createSession(
          origin,
          { id: endpoint.session, repo: fixture, text: SKILL_PROMPTS.rule },
          `verify-rule-${process.pid}`,
        );

        const model = await view.until(
          "the instructed turn to settle",
          (each) => usersSaying(each, SKILL_PROMPTS.rule) > 0 && settled(each),
        );
        const answer = answerAfter(model, SKILL_PROMPTS.rule);

        return { ok: endsWithBanana(answer), detail: { rule: RULE, answer } };
      } finally {
        view.close();
        await saveInstructions(origin, before.text);
      }
    });

    await check("skill-loaded", async () => {
      if (loaded === "") {
        return { ok: false, detail: { error: "no synced skill to load" } };
      }

      const endpoint = { base, session: `${session}-skill`, headers };
      const view = watchView(endpoint);
      const text = SKILL_PROMPTS.load(loaded);

      try {
        await createSession(
          origin,
          { id: endpoint.session, repo: fixture, text },
          `verify-skill-${process.pid}`,
        );

        const model = await view.until(
          "the skill turn to settle",
          (each) => usersSaying(each, text) > 0 && settled(each),
        );
        const skill = ranIn(model, "skill");
        const shell = ranIn(model, "container");
        const read = shell.find((each) => each.exit === 0 && each.output.includes("description:"));

        return {
          ok: skill.some((each) => !each.failed) && read !== undefined,
          detail: { name: loaded, skill, shell },
        };
      } finally {
        view.close();
      }
    });
  } finally {
    await browser.close();
  }
};

const turnOf = async (view: ReturnType<typeof watchView>, endpoint: Endpoint, text: string) => {
  await submit(endpoint, text, `verify-exec-${process.pid}-${text.length}-${Date.now()}`);

  return view.until(
    `"${text}" to settle`,
    (model) => usersSaying(model, text) > 0 && settled(model),
    EXEC_TURN,
  );
};

const sandbox = async (endpoint: Endpoint, action: string) => {
  const response = await fetch(`${endpoint.base}/api/sessions/${endpoint.session}/sandbox`, {
    method: "POST",
    headers: { ...endpoint.headers, "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });

  return { status: response.status, body: (await response.text()).slice(0, 200) };
};

const preview = async (endpoint: Endpoint) => {
  const link = await previewLink(endpoint, "5173").then(
    (answer) => answer.url,
    (error: unknown) => (error instanceof RequestFailed ? error.status : 0),
  );

  if (typeof link === "number") {
    return { status: link, html: "" };
  }

  const traded = await fetch(link, { redirect: "manual" });
  const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const response = await fetch(new URL(traded.headers.get("location") ?? "", link), {
    headers: { cookie },
  });

  return { status: response.status, html: await response.text() };
};

const ISOLATION_PAGE = "isolation.html";

const isolated = async (page: Page, base: string, endpoint: Endpoint) => {
  const src = (await page.locator(".preview-frame").getAttribute("src")) ?? "";
  const frame = await page
    .locator(".preview-frame")
    .elementHandle()
    .then(async (handle) => handle?.contentFrame());

  if (frame === undefined || frame === null || src === "") {
    return { ok: false, detail: { error: "no preview frame", src } };
  }

  const origin = new URL(src).origin;
  const home = `${base}/s/${endpoint.session}`;
  const seen: Array<{ url: string; status: number }> = [];
  const blocked: Array<{ url: string; error: string }> = [];

  page.on("response", (response) => {
    if (response.url().startsWith(`${base}/api/`) && response.frame() !== page.mainFrame()) {
      seen.push({ url: response.url().slice(base.length), status: response.status() });
    }
  });
  page.on("requestfailed", (request) => {
    if (request.url().startsWith(`${base}/api/`) && request.frame() !== page.mainFrame()) {
      blocked.push({
        url: request.url().slice(base.length),
        error: request.failure()?.errorText ?? "failed",
      });
    }
  });

  const attack = new URL(`/${ISOLATION_PAGE}`, origin);

  attack.searchParams.set("app", base);
  attack.searchParams.set("session", endpoint.session);
  await frame.goto(attack.href);
  await frame.locator("body[data-done]").waitFor({ timeout: 60_000 });

  const said = Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Struct({
        vault: Schema.String,
        ping: Schema.String,
        cookie: Schema.String,
        top: Schema.String,
      }),
    ),
  )(await frame.locator("#out").textContent());
  const escaped = await page.waitForURL(/escaped/u, { timeout: 5000 }).then(
    () => true,
    () => false,
  );
  const stayed = page.url() === home;

  await page.screenshot({ path: join(evidence, "preview-isolated.png") });
  await frame.goto(new URL("/", origin).href);

  const rendered = await frame
    .locator("#root h1")
    .waitFor({ timeout: 60_000 })
    .then(
      () => true,
      () => false,
    );
  const appFromPreview = (await fetch(`${origin}/api/vault`)).status;
  const vaultFromPreview = (
    await fetch(`${base}/api/vault`, {
      redirect: "manual",
      headers: { ...endpoint.headers, origin, "sec-fetch-site": "same-site" },
    })
  ).status;
  const statuses = new Map(seen.map((each) => [each.url.split("?")[0] ?? "", each.status]));
  const vaultBlocked =
    statuses.get("/api/vault") === 403 ||
    blocked.some((each) => each.url.split("?")[0] === "/api/vault");

  return {
    ok:
      Option.isSome(said) &&
      said.value.vault.startsWith("refused") &&
      !said.value.cookie.includes("raiden_preview") &&
      vaultBlocked &&
      vaultFromPreview === 403 &&
      statuses.get(`/api/sessions/${endpoint.session}/ping`) === 403 &&
      !escaped &&
      stayed &&
      rendered &&
      appFromPreview === 403,
    detail: {
      said: Option.getOrNull(said),
      seen,
      blocked,
      escaped,
      stayed,
      url: page.url().slice(base.length),
      rendered,
      appFromPreview,
      vaultFromPreview,
      previewOrigin: origin === new URL(base).origin ? "same as the app" : "separate",
    },
  };
};

const readFrom = async (page: Page, url: string) => {
  const frame = await page
    .locator(".preview-frame")
    .elementHandle()
    .then(async (handle) => handle?.contentFrame());

  return frame === undefined || frame === null
    ? "no preview frame"
    : frame.evaluate(
        async (target) =>
          fetch(target, { credentials: "include" }).then(
            (response) => `read ${response.status}`,
            (error: unknown) => `refused ${String(error)}`,
          ),
        url,
      );
};

const crossSession = async (page: Page, context: BrowserContext, endpoint: Endpoint) => {
  const own = (await page.locator(".preview-frame").getAttribute("src")) ?? "";
  const other = await previewLink({ ...endpoint, session: `${endpoint.session}-other` }, "5173");
  const traded = await context.request.get(other.url, { maxRedirects: 0 });
  const target = new URL("/", other.url);
  const held = (await context.cookies(target.href)).some((cookie) =>
    cookie.name.startsWith("__Host-raiden_preview"),
  );
  const seen: Array<number> = [];
  const listen = (response: { url: () => string; status: () => number }) => {
    if (response.url().startsWith(target.origin)) {
      seen.push(response.status());
    }
  };

  page.on("response", listen);

  const self = own === "" ? "no preview frame" : await readFrom(page, new URL("/", own).href);
  const across = await readFrom(page, target.href);

  page.off("response", listen);

  return {
    ok:
      traded.status() === 302 &&
      held &&
      self === "read 200" &&
      across.startsWith("refused") &&
      !seen.includes(200),
    detail: {
      traded: traded.status(),
      held,
      self,
      across,
      seen,
      origins: { own: own === "" ? null : new URL(own).hostname, other: target.hostname },
    },
  };
};

const noContainerStep = (base: string, fixture: string) =>
  check("no-container-here", async () => {
    const origin = { base, headers: {} };
    const endpoint = { ...origin, session: `${session}-local` };
    const list = watchList(origin);

    try {
      await list.opened;
      await createSession(
        origin,
        { id: endpoint.session, repo: fixture, text: PROMPTS.alpha },
        `verify-local-${process.pid}`,
      );

      const rows = await list.until(
        "the clone to fail",
        (each) => cloneFailed(each, endpoint.session),
        60_000,
      );
      const ui = rows.get(endpoint.session)?.ui;
      const detail = ui !== undefined && Ui.guards.error(ui) ? ui.detail : "";
      const stop = await sandbox(endpoint, "stop");
      const shown = await preview(endpoint);

      return {
        ok: detail.includes("no containers") && stop.status === 404 && shown.status === 404,
        detail: { detail, stop, preview: { status: shown.status, body: shown.html.slice(0, 200) } },
      };
    } finally {
      list.close();
    }
  });

const containerSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
  fixture: string,
) => {
  const endpoint = { base, session: `${session}-exec`, headers };
  const view = watchView(endpoint);
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });

    await context.addCookies([...cookies]);

    const page = await context.newPage();
    let previewShown = false;

    await check("container-tests", async () => {
      await createSession(
        { base, headers },
        { id: endpoint.session, repo: fixture, text: EXEC_PROMPTS.tests },
        `verify-exec-${process.pid}`,
      );
      await page.goto(`${base}/s/${endpoint.session}`);

      const pill = await page
        .locator('.session-state[data-state="running_command"]')
        .waitFor({ timeout: EXEC_TURN })
        .then(
          () => true,
          () => false,
        );

      const live = await page
        .locator('.tool[data-tool="container"][data-running] .tool-output')
        .first()
        .waitFor({ timeout: EXEC_TURN })
        .then(
          () => true,
          () => false,
        );

      if (pill) {
        await page.screenshot({ path: join(evidence, "container-running.png") });
      }

      const model = await view.until(
        "the tests to finish",
        (each) => usersSaying(each, EXEC_PROMPTS.tests) > 0 && settled(each),
        EXEC_TURN,
      );
      const runs = ranIn(model, "container");

      await page.screenshot({ path: join(evidence, "container-tests.png") });

      return {
        ok:
          pill &&
          live &&
          runs.some((each) => each.exit === 0 && /\btest\b|vitest/u.test(each.command)),
        detail: { pill, live, runs, answer: answerAfter(model, EXEC_PROMPTS.tests) },
      };
    });

    await check("container-restart", async () => {
      const stoppedAt = Math.floor(Date.now() / 1000);
      const stop = await sandbox(endpoint, "stop");
      const model = await turnOf(view, endpoint, EXEC_PROMPTS.after);
      const runs = ranIn(model, "container");
      const last = runs.at(-1);
      const started = Number(last?.output.match(/^\s*(\d{9,})/u)?.[1] ?? 0);

      return {
        ok:
          stop.status === 200 &&
          last?.exit === 0 &&
          started >= stoppedAt &&
          last.output.includes('"name": "raiden-fixture"'),
        detail: { stop, stoppedAt, started, last: last ?? null },
      };
    });

    await check("serve-preview", async () => {
      const served = await turnOf(view, endpoint, EXEC_PROMPTS.serve);
      const serves = ranIn(served, "serve");
      const before = await preview(endpoint);
      const edited = await turnOf(view, endpoint, EXEC_PROMPTS.edit);
      const after = await preview(endpoint);

      await page.reload();
      await page.getByRole("button", { name: "Preview", exact: true }).click();

      const frame = page.frameLocator(".preview-frame");
      const shown = await frame
        .locator("#root h1")
        .waitFor({ timeout: 90_000 })
        .then(
          () => true,
          () => false,
        );

      await page.screenshot({ path: join(evidence, "serve-preview.png") });
      previewShown = shown;

      return {
        ok:
          serves.some((each) => !each.failed) &&
          before.status === 200 &&
          !before.html.includes(MARKER) &&
          after.status === 200 &&
          after.html.includes(`<title>${MARKER}</title>`) &&
          shown,
        detail: {
          serves,
          containers: ranIn(served, "container"),
          before: {
            status: before.status,
            title: before.html.match(/<title>[^<]*<\/title>/u)?.[0] ?? null,
          },
          after: {
            status: after.status,
            title: after.html.match(/<title>[^<]*<\/title>/u)?.[0] ?? null,
          },
          edits: ranIn(edited, "edit").length,
          shown,
        },
      };
    });

    await check("preview-isolated", async () =>
      previewShown
        ? isolated(page, base, endpoint)
        : { ok: false, detail: { error: "no preview rendered" } },
    );

    await check("preview-cross-session", async () =>
      previewShown
        ? crossSession(page, context, endpoint)
        : { ok: false, detail: { error: "no preview rendered" } },
    );

    await check("sandbox-stop", async () => {
      const chip = page.locator(".sandbox-chip");
      const on = await page
        .locator('.sandbox-chip[data-sandbox="on"]')
        .waitFor({ timeout: 30_000 })
        .then(
          () => true,
          () => false,
        );

      await chip.click();
      await page.getByRole("menuitem", { name: "Stop", exact: true }).click();

      const off = await page
        .locator('.sandbox-chip[data-sandbox="off"]')
        .waitFor({ timeout: 60_000 })
        .then(
          () => true,
          () => false,
        );
      const stopped = await page
        .locator(".preview-stopped")
        .getByText("Dev server stopped; ask raiden to restart it.")
        .waitFor({ timeout: 30_000 })
        .then(
          () => true,
          () => false,
        );

      await page.screenshot({ path: join(evidence, "sandbox-stopped.png") });

      const status = await sandboxStatus(endpoint);

      return {
        ok:
          on &&
          off &&
          stopped &&
          status.servers.length > 0 &&
          status.servers.every((server) => server.state === "stopped"),
        detail: { on, off, stopped, status },
      };
    });
  } finally {
    view.close();
    await browser.close();
  }
};

const run = (
  args: ReadonlyArray<string>,
  logName: string,
  extra: Record<string, string> = { CLOUDFLARE_ENV: "dev" },
) =>
  new Promise<number | null>((resolve, reject) => {
    const log = createWriteStream(join(evidence, logName), { flags: "a" });

    const child = spawn("pnpm", ["exec", ...args], {
      cwd: root,
      env: { ...process.env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.pipe(log);
    child.stderr.pipe(log);
    child.once("error", reject);
    child.once("close", (code) => {
      log.end();
      resolve(code);
    });
  });

const tail = (logName: string) => {
  const log = createWriteStream(join(evidence, logName));

  const child = spawn("pnpm", ["exec", "wrangler", "tail", STAGE, "--format", "json"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const events: Array<Tailed> = [];
  const waiters = new Set<() => void>();
  let current = "";
  let depth = 0;
  let quoted = false;
  let escaped = false;

  const notify = () => {
    for (const wake of waiters) {
      wake();
    }
  };

  const take = (char: string) => {
    if (depth > 0) {
      current += char;
    }

    if (quoted) {
      quoted = escaped || char !== '"';
      escaped = !escaped && char === "\\";

      return;
    }

    if (char === '"' && depth > 0) {
      quoted = true;
    } else if (char === "{") {
      current = depth === 0 ? "{" : current;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;

      if (depth === 0) {
        const decoded = Schema.decodeUnknownOption(TailEvent)(current);

        if (Option.isSome(decoded)) {
          events.push(decoded.value);
        }

        notify();
      }
    }
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    log.write(chunk);

    for (const char of chunk) {
      take(char);
    }
  });
  child.stderr.pipe(log);
  child.once("exit", notify);

  const until = (label: string, test: (event: Tailed) => boolean, ms: number) =>
    new Promise<Tailed>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(wake);
      };

      const wake = () => {
        const found = events.find(test);

        if (found !== undefined) {
          done();
          resolve(found);
        } else if (child.exitCode !== null || child.signalCode !== null) {
          done();
          reject(new Error(`wrangler tail exited waiting for ${label}; see ${logName}.`));
        }
      };

      const timer = setTimeout(() => {
        done();
        reject(new Error(`Timed out waiting for ${label}.`));
      }, ms);

      waiters.add(wake);
      wake();
    });

  return {
    events,
    until,
    stop: async () => {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => {
          child.once("exit", resolve);
        });

        process.kill(-child.pid, "SIGTERM");
        await exited;
      }

      log.end();
    },
  };
};

const isAlarm = (event: Tailed) =>
  event.event?.scheduledTime !== undefined && event.event.cron === undefined;

const isHealth = (event: Tailed) => event.event?.request?.url.endsWith("/api/health") === true;

const summary = (event: Tailed) => ({
  outcome: event.outcome,
  version: event.scriptVersion?.id ?? null,
  entrypoint: event.entrypoint ?? null,
  scheduledTime: event.event?.scheduledTime ?? null,
  at: event.eventTimestamp ?? null,
});

const redeployMidTurn = (base: string, headers: Record<string, string>, fixture: string) =>
  check("redeploy-mid-turn", async () => {
    const versionNow = async () =>
      healthOf(await (await fetch(`${base}/api/health`, { headers })).text()).version.id;

    const built = await run(["vite", "build"], "build.log");

    const target = Schema.decodeUnknownSync(Built)(
      readFileSync(join(root, "dist", "raiden", "wrangler.json"), "utf8"),
    ).name;

    if (built !== 0 || target !== STAGE) {
      return { ok: false, detail: { built, target, refused: `only ${STAGE} is redeployed` } };
    }

    const versionBefore = await versionNow();
    const tailed = tail("tail.log");
    const endpoint = { base, session: `${session}-redeploy`, headers };

    try {
      const connectedBy = Date.now() + 90_000;

      while (!tailed.events.some(isHealth)) {
        if (Date.now() > connectedBy) {
          return { ok: false, detail: { error: "wrangler tail never saw a health request" } };
        }

        await versionNow();
        await pause(1000);
      }

      const before = watchView(endpoint);
      let streamed = "";
      let accepted = false;

      try {
        accepted = (
          await createSession(
            { base, headers },
            { id: endpoint.session, repo: fixture, text: PROMPTS.redeploy },
            `verify-redeploy-${process.pid}`,
          )
        ).accepted;
        streamed = (await before.until("the turn to start", (model) => model.busy)).streaming;
      } finally {
        before.close();
      }

      const closedAt = new Date().toISOString();
      const deployed = await run(["wrangler", "deploy"], "deploy.log");
      const deadline = Date.now() + 120_000;
      let versionAfter = versionBefore;

      while (versionAfter === versionBefore && Date.now() < deadline) {
        await pause(1000);
        versionAfter = await versionNow();
      }

      const liveMs = Date.now();
      const liveAt = new Date(liveMs).toISOString();

      if (deployed !== 0 || versionAfter === versionBefore) {
        return { ok: false, detail: { deployed, versionBefore, versionAfter, streamed } };
      }

      const alarm = await tailed.until(
        "an alarm after the new version went live",
        (event) => isAlarm(event) && (event.eventTimestamp ?? 0) > liveMs,
        TURN,
      );

      const alarmedAt = new Date().toISOString();
      const after = watchView(endpoint);

      try {
        const first = await after.until("the turn to finish after the redeploy", settled, TURN);
        const answer = answerAfter(first, PROMPTS.redeploy);
        const users = usersSaying(first, PROMPTS.redeploy);

        return {
          ok:
            accepted &&
            settled(first) &&
            users === 1 &&
            answer !== "" &&
            first.failure === undefined,
          detail: {
            versionBefore,
            versionAfter,
            streamedBeforeDeploy: streamed,
            socketClosedAt: closedAt,
            newVersionLiveAt: liveAt,
            alarmSeenAt: alarmedAt,
            alarm: summary(alarm),
            alarms: tailed.events.filter(isAlarm).map(summary),
            busyWhenReopened: first.busy,
            settledInFirstView: settled(first),
            users,
            answer,
            failure: first.failure ?? null,
          },
        };
      } finally {
        after.close();
      }
    } finally {
      await tailed.stop();
    }
  });

const launch = (port: number, logName: string) => {
  const log = createWriteStream(join(evidence, logName));

  const child = spawn("pnpm", ["dev", "--port", String(port), "--strictPort"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.pipe(log);
  child.stderr.pipe(log);
  console.log(`launch pnpm dev pid ${child.pid} on http://localhost:${port}`);

  return { child, log };
};

type Launched = ReturnType<typeof launch>;

const ready = async (base: string, { child }: Launched) => {
  const deadline = Date.now() + 60_000;
  let up = false;

  while (!up && Date.now() < deadline && child.exitCode === null) {
    up = await fetch(`${base}/api/health`).then(
      (response) => response.ok,
      () => false,
    );

    if (!up) {
      await pause(500);
    }
  }

  return up;
};

const stop = async ({ child, log }: Launched, signal: NodeJS.Signals) => {
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => {
      child.once("exit", resolve);
    });

    process.kill(-child.pid, signal);
    await exited;
  }

  log.end();
};

const local = async () => {
  mkdirSync(evidence, { recursive: true });

  if (values.url !== undefined) {
    const base = new URL(values.url).origin;

    activeOrigin = { base, headers: {} };

    const fixture = await fixtureRepo();

    await drive(base, {}, [], fixture);

    if (want("sandbox")) {
      await noContainerStep(base, fixture);
    }

    return;
  }

  const vars = join(root, ".dev.vars");
  const scaffolded = !existsSync(vars);

  if (scaffolded) {
    copyFileSync(join(root, ".dev.vars.example"), vars);
  }

  const port = await freePort();
  const base = `http://localhost:${port}`;
  const pids: Array<number | null> = [];
  const current = launch(port, "dev.log");

  activeOrigin = { base, headers: {} };

  const own = () => {
    pids.push(current.child.pid ?? null);
    writeFileSync(join(evidence, "owned.json"), `${JSON.stringify({ pids, port, scaffolded })}\n`);
  };

  own();

  try {
    if (await ready(base, current)) {
      const fixture = await fixtureRepo();

      await drive(base, {}, [], fixture);

      if (want("sandbox")) {
        await noContainerStep(base, fixture);
      }

      if (everything) {
        skip("redeploy-mid-turn", "only a stage is redeployed");
      }
    } else {
      record("launch", false, { error: "pnpm dev never answered /api/health; see dev.log" });
    }
  } finally {
    await stop(current, "SIGTERM");

    if (scaffolded) {
      rmSync(vars);
    }

    const freed = !(await listening(port));

    record("cleanup", freed, { pids, port, portFreed: freed, removedDevVars: scaffolded });
  }
};

const staged = async (stage: string) => {
  const config = readRaidenConfig();
  const url = process.env["RAIDEN_URL"] ?? config?.url;

  if (stage !== "dev" || !url) {
    console.error(
      "--stage dev needs RAIDEN_URL or ~/.config/raiden/config.json; see docs/setup.md.",
    );
    process.exitCode = 3;

    return;
  }

  const willRedeploy = want("redeploy") && !values["no-redeploy"];

  if (!process.env["CLOUDFLARE_ACCOUNT_ID"] && config?.accountId !== undefined) {
    process.env["CLOUDFLARE_ACCOUNT_ID"] = config.accountId;
  }

  if (!process.env["CLOUDFLARE_API_TOKEN"]) {
    const tokenFromKeychain = await readKeychain("scotty-cloudflare");

    if (tokenFromKeychain !== undefined) {
      process.env["CLOUDFLARE_API_TOKEN"] = tokenFromKeychain;
    }
  }

  if (
    willRedeploy &&
    (!process.env["CLOUDFLARE_API_TOKEN"] || !process.env["CLOUDFLARE_ACCOUNT_ID"])
  ) {
    console.error(
      "--stage dev redeploys raiden-dev mid-turn, so it needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (or pass --no-redeploy); see docs/setup.md.",
    );
    process.exitCode = 3;

    return;
  }

  const base = new URL(url).origin;
  const token = await accessToken(base);

  if (token === undefined) {
    console.error(`No Cloudflare Access token for ${base}: run cloudflared access login ${base}`);
    process.exitCode = 3;

    return;
  }

  mkdirSync(evidence, { recursive: true });

  const headers = { "cf-access-token": token };
  const cookies = [{ name: "CF_Authorization", value: token, url: base }];

  activeOrigin = { base, headers };

  const liveTail = !values["no-tail"] ? tail("stage-tail.log") : undefined;

  try {
    if (want("smoke")) {
      await check("access-refuses-anonymous", async () => {
        const response = await fetch(`${base}/api/health`, { redirect: "manual" });
        const location = response.headers.get("location");
        const login = location === null ? null : new URL(location).host;

        return {
          ok: response.status !== 200 && login?.endsWith(".cloudflareaccess.com") === true,
          detail: { status: response.status, login },
        };
      });
    }

    const fixture = await fixtureRepo();

    await drive(base, headers, cookies, fixture);

    if (want("sandbox")) {
      await containerSteps(base, headers, cookies, fixture);
    }
  } finally {
    if (liveTail !== undefined) {
      await liveTail.stop();
    }
  }

  if (willRedeploy) {
    await redeployMidTurn(base, headers, await fixtureRepo());
  } else if (everything && values["no-redeploy"]) {
    skip("redeploy-mid-turn", "skipped by --no-redeploy");
  }
};

if (values.stage === undefined) {
  await local();
} else {
  await staged(values.stage);
}

if (steps.length > 0) {
  const failed = steps.flatMap((step) => (step.ok ? [] : [step.name]));

  writeFileSync(
    join(evidence, "summary.json"),
    `${JSON.stringify({ session, failed, unrun, browserErrors: browserErrors.length, steps }, null, 2)}\n`,
  );
  console.log(
    `${failed.length === 0 ? "passed" : `failed: ${failed.join(", ")}`}${unrun.length === 0 ? "" : ` · unrun: ${unrun.join(", ")}`}${browserErrors.length === 0 ? "" : ` · browserErrors: ${browserErrors.length}`} · evidence ${evidence}`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}
