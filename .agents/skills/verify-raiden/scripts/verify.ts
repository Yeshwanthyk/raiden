import { execFile, spawn } from "node:child_process";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Option, Schema } from "effect";
import { chromium } from "playwright-core";
import type { Page } from "playwright-core";
import type { Endpoint } from "../../../../src/protocol/client.ts";
import { decodeFrame, liveUrl, submit } from "../../../../src/protocol/client.ts";
import { advance } from "../../../../src/protocol/live.ts";
import type { Held } from "../../../../src/protocol/live.ts";
import type { Transcript } from "../../../../src/ui/transcript.ts";
import { transcript } from "../../../../src/ui/transcript.ts";

const root = join(import.meta.dirname, "..", "..", "..", "..");

const stamp = new Date()
  .toISOString()
  .replaceAll(/[-:]/gu, "")
  .replace(/\.\d+Z$/u, "Z");

const evidence = join(root, "work", "verify", `${stamp}-${process.pid}`);

const session = `verify-${stamp.toLowerCase()}-${process.pid}`;

const { values } = parseArgs({ options: { stage: { type: "string" } } });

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
  restart: "Write the numbers from one to sixty in words, one per line.",
  redeploy: "Write the numbers from one to two hundred in words, one per line.",
} as const;

const STAGE = "raiden-dev";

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
          scheduledTime: Schema.optional(Schema.Number),
          cron: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
);

type Tailed = typeof TailEvent.Type;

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

const check = async (name: string, run: () => Promise<{ ok: boolean; detail: Detail }>) => {
  try {
    const { ok, detail } = await run();

    record(name, ok, detail);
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

const answers = (page: Page) => page.locator('.answer[data-role="assistant"]');

const chatSteps = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
) => {
  const name = `${session}-ui`;
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({
      extraHTTPHeaders: headers,
      viewport: { width: 1100, height: 760 },
    });

    await context.addCookies([...cookies]);

    const page = await context.newPage();
    let answer = "";

    await check("chat-streams", async () => {
      await page.goto(`${base}/s/${name}`);
      await page.locator('.connection[data-state="open"]').waitFor({ timeout: 30_000 });
      await page.getByLabel("Message").fill(PROMPTS.ui);
      await page.getByLabel("Message").press("Enter");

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
  } finally {
    await browser.close();
  }
};

const drive = async (
  base: string,
  headers: Record<string, string>,
  cookies: ReadonlyArray<Cookie>,
) => {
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

  await chatSteps(base, headers, cookies);

  await check("submit-idempotent", async () => {
    const endpoint = { base, session: `${session}-once`, headers };
    const key = `verify-${process.pid}`;
    const view = watchView(endpoint);

    try {
      const first = await submit(endpoint, PROMPTS.once, key);
      const retried = await submit(endpoint, PROMPTS.once, key);
      const model = await view.until("the turn to settle", settled);
      const late = await submit(endpoint, PROMPTS.once, key);
      const users = usersSaying(model, PROMPTS.once);
      const replies = model.lines.filter((line) => line.role === "assistant").length;

      return {
        ok: first.accepted && !retried.accepted && !late.accepted && users === 1 && replies === 1,
        detail: { first, retried, late, users, replies, answer: answerAfter(model, PROMPTS.once) },
      };
    } finally {
      view.close();
    }
  });
};

const restartMidTurn = (base: string, restart: () => Promise<void>) =>
  check("restart-mid-turn", async () => {
    const endpoint = { base, session: `${session}-restart`, headers: {} };
    const before = watchView(endpoint);
    let streamed = "";

    try {
      const receipt = await submit(endpoint, PROMPTS.restart, `verify-restart-${process.pid}`);
      const mid = await before.until("streamed text", (model) => model.streaming !== "");

      streamed = mid.streaming;

      if (!receipt.accepted) {
        return { ok: false, detail: { receipt } };
      }
    } finally {
      before.close();
    }

    const killedAt = new Date().toISOString();

    await restart();

    const restartedAt = new Date().toISOString();
    const after = watchView(endpoint);

    try {
      const opened = await after.until("the first view after restart", () => true, 30_000);
      const model = await after.until("the turn to finish after restart", settled);
      const answer = answerAfter(model, PROMPTS.restart);

      return {
        ok:
          opened.busy &&
          usersSaying(model, PROMPTS.restart) === 1 &&
          answer !== "" &&
          model.failure === undefined,
        detail: {
          streamedBeforeKill: streamed,
          killedAt,
          restartedAt,
          finishedAt: new Date().toISOString(),
          busyWhenReopened: opened.busy,
          users: usersSaying(model, PROMPTS.restart),
          answer,
          failure: model.failure ?? null,
        },
      };
    } finally {
      after.close();
    }
  });

const run = (args: ReadonlyArray<string>, logName: string) =>
  new Promise<number | null>((resolve, reject) => {
    const log = createWriteStream(join(evidence, logName), { flags: "a" });

    const child = spawn("pnpm", ["exec", ...args], {
      cwd: root,
      env: { ...process.env, CLOUDFLARE_ENV: "dev" },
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

const redeployMidTurn = (base: string, headers: Record<string, string>) =>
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
        accepted = (await submit(endpoint, PROMPTS.redeploy, `verify-redeploy-${process.pid}`))
          .accepted;
        streamed = (await before.until("streamed text", (model) => model.streaming !== ""))
          .streaming;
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

      const liveAt = new Date().toISOString();

      if (deployed !== 0 || versionAfter === versionBefore) {
        return { ok: false, detail: { deployed, versionBefore, versionAfter, streamed } };
      }

      const alarm = await tailed.until(
        "an alarm on the new version",
        (event) => event.scriptVersion?.id === versionAfter && isAlarm(event),
        TURN,
      );

      const alarmedAt = new Date().toISOString();
      const after = watchView(endpoint);

      try {
        const first = await after.until("the first view after the redeploy", () => true, 30_000);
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

  const vars = join(root, ".dev.vars");
  const scaffolded = !existsSync(vars);

  if (scaffolded) {
    copyFileSync(join(root, ".dev.vars.example"), vars);
  }

  const port = await freePort();
  const base = `http://localhost:${port}`;
  const pids: Array<number | null> = [];
  let current = launch(port, "dev.log");

  const own = () => {
    pids.push(current.child.pid ?? null);
    writeFileSync(join(evidence, "owned.json"), `${JSON.stringify({ pids, port, scaffolded })}\n`);
  };

  const restart = async () => {
    await stop(current, "SIGKILL");

    while (await listening(port)) {
      await pause(200);
    }

    current = launch(port, "dev-restarted.log");
    own();

    if (!(await ready(base, current))) {
      throw new Error(
        "pnpm dev never answered /api/health after the restart; see dev-restarted.log",
      );
    }
  };

  own();

  try {
    if (await ready(base, current)) {
      await drive(base, {}, []);
      await restartMidTurn(base, restart);
      skip("redeploy-mid-turn", "only a stage is redeployed");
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
  const url = process.env["RAIDEN_URL"];

  if (stage !== "dev" || !url) {
    console.error(
      "--stage dev needs RAIDEN_URL=https://raiden-dev.yeshyendamuri.dev; see docs/setup.md.",
    );
    process.exitCode = 3;

    return;
  }

  if (!process.env["CLOUDFLARE_API_TOKEN"] || !process.env["CLOUDFLARE_ACCOUNT_ID"]) {
    console.error(
      "--stage dev redeploys raiden-dev mid-turn, so it needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID; see docs/setup.md.",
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

  await check("access-refuses-anonymous", async () => {
    const response = await fetch(`${base}/api/health`, { redirect: "manual" });
    const location = response.headers.get("location");
    const login = location === null ? null : new URL(location).host;

    return {
      ok: response.status !== 200 && login?.endsWith(".cloudflareaccess.com") === true,
      detail: { status: response.status, login },
    };
  });

  await drive(base, { "cf-access-token": token }, [
    { name: "CF_Authorization", value: token, url: base },
  ]);
  skip("restart-mid-turn", "a stage cannot be killed from here; redeploy-mid-turn covers it");
  await redeployMidTurn(base, { "cf-access-token": token });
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
    `${JSON.stringify({ session, failed, unrun, steps }, null, 2)}\n`,
  );
  console.log(
    `${failed.length === 0 ? "passed" : `failed: ${failed.join(", ")}`}${unrun.length === 0 ? "" : ` · unrun: ${unrun.join(", ")}`} · evidence ${evidence}`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}
