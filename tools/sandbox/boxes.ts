import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { FRAMES, HEAD_BYTES } from "./contract.ts";
import { wallEnv, walled } from "./wall.ts";

const Call = Schema.Struct({
  argv: Schema.Array(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
});

const callOf = Schema.decodeUnknownSync(Schema.fromJsonString(Call));

const BOX_PATHS = /(?<![\w.~}-])\/(?<name>workspace|tmp)(?![\w-])/gu;

const KILLED = 137;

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

const runsIn = (dir: string) => {
  const at = join(dir, "workspace/.git/raiden/run");

  try {
    return readdirSync(at).map((name) => Number(readFileSync(join(at, name), "utf8")));
  } catch {
    return [];
  }
};

const pidsLeftIn = (dir: string) => {
  const { stdout } = spawnSync("lsof", ["-w", "-a", "-d", "cwd", "-Fpn"], { encoding: "utf8" });

  return stdout.split("\np").flatMap((entry) => {
    const at = entry.split("\nn")[1]?.trim();

    return at === dir || at?.startsWith(`${dir}/`)
      ? [Number.parseInt(entry.replace("p", ""), 10)]
      : [];
  });
};

const end = (pid: number) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    return;
  }
};

export type Place = {
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly walls: boolean;
};

export const boxesIn = ({ root, env, walls }: Place) => {
  const children = new Map<string, Map<string, ChildProcess>>();

  const dirOf = (id: string) => join(root, id);

  const made = (id: string) => {
    for (const name of ["workspace", "home", "tmp"]) {
      mkdirSync(join(dirOf(id), name), { recursive: true });
    }

    return realpathSync(dirOf(id));
  };

  const halt = (id: string) => {
    for (const pid of runsIn(dirOf(id))) {
      stop(pid);
    }

    for (const child of children.get(id)?.values() ?? []) {
      if (child.pid !== undefined) {
        stop(child.pid);
      }
    }

    children.delete(id);

    if (walls && existsSync(dirOf(id))) {
      for (const pid of pidsLeftIn(realpathSync(dirOf(id)))) {
        end(pid);
      }
    }
  };

  const destroy = (id: string) => {
    halt(id);
    rmSync(dirOf(id), { recursive: true, force: true });
  };

  const kill = (id: string, key: string) => {
    const pid = children.get(id)?.get(key)?.pid;

    if (pid !== undefined) {
      stop(pid);
    }
  };

  const run = (id: string, key: string, body: Uint8Array, port: number) => {
    const end = body.indexOf(10);

    const call = callOf(new TextDecoder().decode(body.subarray(0, end)));

    const dir = made(id);

    const here = (text: string) => text.replaceAll(BOX_PATHS, (_, name: string) => join(dir, name));

    const argv = call.argv.map(here);

    const [command = "true", ...args] = walls ? walled(dir, port, argv) : argv;

    const child = spawn(command, args, {
      cwd: dir,
      detached: true,
      env: {
        ...env,
        ...(walls ? wallEnv(dir, port) : undefined),
        ...Object.fromEntries(Object.entries(call.env).map(([name, value]) => [name, here(value)])),
        http_proxy: `http://127.0.0.1:${port}`,
      },
    });

    const running = children.get(id) ?? new Map<string, ChildProcess>();

    running.set(key, child);
    children.set(id, running);

    child.stdin.on("error", () => undefined);
    child.stdin.end(body.subarray(end + 1));

    return new ReadableStream<Uint8Array>({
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
          controller.enqueue(frame(FRAMES.exit, new TextEncoder().encode(String(code ?? KILLED))));
          controller.close();
        });
      },
      cancel: () => undefined,
    });
  };

  const stopAll = () => {
    for (const id of children.keys()) {
      halt(id);
    }
  };

  return { run, kill, destroy, stopAll };
};
