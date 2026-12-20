import { MEMO_URL } from "../../src/home/memo.ts";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { writeFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { DIR, GIT_ENV, serveOrigin } from "./origin.ts";
import type { Origin } from "./origin.ts";
import { FRAMES, HEAD_BYTES, SANDBOX_HOST } from "./contract.ts";

const ROOT = "/workspace";

const Call = Schema.Struct({
  argv: Schema.Array(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
});

const callOf = Schema.decodeUnknownSync(Schema.fromJsonString(Call));

const children = new Map<string, Map<string, ChildProcess>>();

let origin: Promise<number> | undefined;

const dirOf = (id: string) => join(DIR, "sandbox", id);

const frame = (kind: number, bytes: Uint8Array) => {
  const out = new Uint8Array(HEAD_BYTES + bytes.length);

  const head = new DataView(out.buffer);

  head.setUint8(0, kind);
  head.setUint32(1, bytes.length);
  out.set(bytes, HEAD_BYTES);

  return out;
};

const stop = (pid: number) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
};

const runsIn = (id: string) => {
  const at = join(dirOf(id), "workspace/.git/raiden/run");

  try {
    return readdirSync(at).map((name) => Number(readFileSync(join(at, name), "utf8")));
  } catch {
    return [];
  }
};

const destroy = (id: string) => {
  for (const pid of runsIn(id)) {
    stop(pid);
  }

  for (const child of children.get(id)?.values() ?? []) {
    if (child.pid !== undefined) {
      stop(child.pid);
    }
  }

  rmSync(dirOf(id), { recursive: true, force: true });
};

process.on("exit", () => {
  for (const id of children.keys()) {
    destroy(id);
  }
});

const run = (id: string, key: string, body: Uint8Array, port: number) => {
  const end = body.indexOf(10);

  const call = callOf(new TextDecoder().decode(body.subarray(0, end)));

  const dir = dirOf(id);

  const here = (text: string) => text.replaceAll(ROOT, join(dir, "workspace"));

  mkdirSync(join(dir, "workspace"), { recursive: true });

  const [command = "true", ...args] = call.argv.map(here);

  const child = spawn(command, args, {
    cwd: dir,
    detached: true,
    env: {
      ...GIT_ENV,
      ...Object.fromEntries(Object.entries(call.env).map(([name, value]) => [name, here(value)])),
      http_proxy: `http://127.0.0.1:${port}`,
    },
  });

  const running = children.get(id) ?? new Map<string, ChildProcess>();

  running.set(key, child);
  children.set(id, running);

  child.stdin.on("error", () => undefined);
  child.stdin.end(body.subarray(end + 1));

  return new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        child.stdout.on("data", (chunk: Uint8Array) =>
          controller.enqueue(frame(FRAMES.stdout, chunk)),
        );
        child.stderr.on("data", (chunk: Uint8Array) =>
          controller.enqueue(frame(FRAMES.stderr, chunk)),
        );
        child.on("error", (error) => controller.error(error));
        child.on("close", (code) => {
          running.delete(key);
          controller.enqueue(frame(FRAMES.exit, new TextEncoder().encode(String(code ?? 137))));
          controller.close();
        });
      },
      cancel: () => undefined,
    }),
  );
};

export const sandboxes = (hooks: Origin) => async (url: URL, body: ArrayBuffer) => {
  const memo = process.env.RAIDEN_OPTMEM_TEST;

  if (memo && url.href === MEMO_URL) {
    return new Response(readFileSync(memo, "utf8"));
  }

  if (memo && url.href === "http://memo/trace") {
    mkdirSync("work/optmem", { recursive: true });
    writeFileSync("work/optmem/home.jsonl", new Uint8Array(body));

    return new Response("");
  }

  if (memo && url.href === "http://memo/run") {
    return fetch("http://127.0.0.1:8789/run", { method: "POST", body });
  }

  if (url.host !== SANDBOX_HOST) {
    return undefined;
  }

  const [, id = "", act = "", key = ""] = url.pathname.split("/");

  if (act === "destroy") {
    destroy(id);

    return new Response("");
  }

  if (act === "kill") {
    const pid = children.get(id)?.get(key)?.pid;

    if (pid !== undefined) {
      stop(pid);
    }

    return new Response("");
  }

  origin ??= serveOrigin(hooks);

  return run(id, key, new Uint8Array(body), await origin);
};
