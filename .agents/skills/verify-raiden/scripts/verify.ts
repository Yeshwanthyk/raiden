import { spawn } from "node:child_process";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Schema } from "effect";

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

const Refusal = Schema.Struct({ type: Schema.Literal("error"), message: Schema.String });

const Bound = Schema.Struct({ port: Schema.Number });

const healthOf = Schema.decodeUnknownSync(Schema.fromJsonString(Health));

const pongOf = Schema.decodeUnknownSync(Schema.fromJsonString(Pong));

const refusalOf = Schema.decodeUnknownSync(Schema.fromJsonString(Refusal));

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

const record = (name: string, ok: boolean, detail: Detail) => {
  const index = String(steps.length + 1).padStart(2, "0");

  steps.push({ name, ok, detail });
  writeFileSync(join(evidence, `${index}-${name}.json`), `${JSON.stringify(detail, null, 2)}\n`);
  console.log(`${ok ? "pass" : "FAIL"} ${index} ${name}`);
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

const accessHeaders = () => {
  const id = process.env["CF_ACCESS_CLIENT_ID"];
  const secret = process.env["CF_ACCESS_CLIENT_SECRET"];

  return id && secret
    ? { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret }
    : undefined;
};

const exchange = (url: string, headers: Record<string, string>) =>
  new Promise<Array<string>>((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    const frames = [JSON.stringify({ type: "ping" }), "hello"];
    const replies: Array<string> = [];
    const timer = setTimeout(() => reject(new Error("The WebSocket went quiet.")), 10_000);

    socket.addEventListener("open", () => socket.send(frames[0] ?? ""));
    socket.addEventListener("error", () => reject(new Error("The WebSocket failed to open.")));
    socket.addEventListener("message", (event) => {
      replies.push(String(event.data));

      const next = frames[replies.length];

      if (next === undefined) {
        clearTimeout(timer);
        socket.close();
        resolve(replies);
      } else {
        socket.send(next);
      }
    });
  });

const drive = async (base: string, headers: Record<string, string>) => {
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

  await check("ping-websocket", async () => {
    const [pong = "", refusal = ""] = await exchange(
      `${base.replace(/^http/u, "ws")}/api/sessions/${session}/live`,
      headers,
    );

    const answered = pongOf(pong);
    const refused = refusalOf(refusal);

    return {
      ok: answered.session === session && refused.message === "raiden expects a ping frame.",
      detail: { pong: answered, refusal: refused },
    };
  });

  await check("ping-persisted", async () => {
    const after = await ping();

    return { ok: after.status === 200 && after.body.pings >= 4, detail: after };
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
  const log = createWriteStream(join(evidence, "dev.log"));

  const child = spawn("pnpm", ["dev", "--port", String(port), "--strictPort"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.pipe(log);
  child.stderr.pipe(log);
  writeFileSync(
    join(evidence, "owned.json"),
    `${JSON.stringify({ pid: child.pid ?? null, port, scaffolded })}\n`,
  );
  console.log(`launch pnpm dev pid ${child.pid} on ${base}`);

  try {
    const deadline = Date.now() + 60_000;
    let ready = false;

    while (!ready && Date.now() < deadline && child.exitCode === null) {
      ready = await fetch(`${base}/api/health`).then(
        (response) => response.ok,
        () => false,
      );

      if (!ready) {
        await pause(500);
      }
    }

    if (ready) {
      await drive(base, {});
    } else {
      record("launch", false, { error: "pnpm dev never answered /api/health; see dev.log" });
    }
  } finally {
    if (child.pid !== undefined && child.exitCode === null) {
      process.kill(-child.pid, "SIGTERM");
      await new Promise((resolve) => {
        child.once("exit", resolve);
      });
    }

    if (scaffolded) {
      rmSync(vars);
    }

    const freed = !(await listening(port));

    record("cleanup", freed, {
      pid: child.pid ?? null,
      port,
      portFreed: freed,
      removedDevVars: scaffolded,
    });
    log.end();
  }
};

const staged = async (stage: string) => {
  const base = process.env["RAIDEN_URL"];
  const headers = accessHeaders();

  if (stage !== "dev" || !base || !headers) {
    console.error(
      "--stage dev needs RAIDEN_URL (the raiden-dev Worker URL) and an Access service token in CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET.",
    );
    process.exitCode = 3;

    return;
  }

  mkdirSync(evidence, { recursive: true });

  await check("access-refuses-anonymous", async () => {
    const response = await fetch(`${base}/api/health`, { redirect: "manual" });

    return { ok: response.status !== 200, detail: { status: response.status } };
  });

  await drive(base, headers);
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
    `${JSON.stringify({ session, failed, steps }, null, 2)}\n`,
  );
  console.log(
    `${failed.length === 0 ? "passed" : `failed: ${failed.join(", ")}`} · evidence ${evidence}`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}
