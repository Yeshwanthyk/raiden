import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Option, Result } from "effect";
import { Base64 } from "effect/encoding";
import { CHUNK_BYTES, Down, downOf, kept, relative, Up } from "../src/runner/contract.ts";
import type { ExecFrame, FilePart } from "../src/runner/contract.ts";

export type Wire = { readonly send: (frame: Up) => void };

type Local = { readonly hash: string; readonly mode: number };

type Job = {
  readonly frame: ExecFrame;
  readonly dir: string;
  readonly incoming: Map<string, Array<Uint8Array>>;
  readonly arrived: PromiseWithResolvers<boolean>;
  child: ChildProcess | undefined;
  killed: boolean;
};

const KILL_GRACE_MS = 5000;

const SKIPPED = new Set([".git", "node_modules"]);

const hashes = new Map<
  string,
  { readonly size: number; readonly mtime: number; readonly hash: string }
>();

const hashOf = async (file: string, size: number, mtime: number) => {
  const cached = hashes.get(file);

  if (cached?.size === size && cached.mtime === mtime) {
    return cached.hash;
  }

  const hash = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

  hashes.set(file, { size, mtime, hash });

  return hash;
};

export const scan = async (dir: string) => {
  const found = new Map<string, Local>();

  const walk = async (prefix: string) => {
    const entries = await readdir(join(dir, prefix), { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;

      if (entry.isDirectory() && !SKIPPED.has(entry.name)) {
        await walk(path);
      } else if (entry.isFile() && relative(path) && kept(path)) {
        const stat = await lstat(join(dir, path));

        found.set(path, {
          hash: await hashOf(join(dir, path), stat.size, stat.mtimeMs),
          mode: stat.mode & 0o777,
        });
      }
    }
  };

  await walk("");

  return found;
};

export const diffOf = (before: ReadonlyMap<string, Local>, after: ReadonlyMap<string, Local>) => ({
  changed: [...after].flatMap(([path, local]) => {
    const was = before.get(path);

    return was?.hash === local.hash && was.mode === local.mode ? [] : [path];
  }),
  deleted: [...before.keys()].filter((path) => !after.has(path)),
});

export const partsOf = (path: string, mode: number, bytes: Uint8Array) => {
  const parts: Array<FilePart> = [];

  if (bytes.length === 0) {
    parts.push({ path, mode, data: "", done: true });
  }

  for (let at = 0; at < bytes.length; at += CHUNK_BYTES) {
    parts.push({
      path,
      mode,
      data: Base64.encode(bytes.subarray(at, at + CHUNK_BYTES)),
      done: at + CHUNK_BYTES >= bytes.length,
    });
  }

  return parts;
};

const joined = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));

  let at = 0;

  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }

  return out;
};

const inside = (path: string) => relative(path) && kept(path);

export const openJobs = (root: string, wire: Wire) => {
  const jobs = new Map<string, Job>();

  const output = (id: string, stream: "stdout" | "stderr", chunk: string) =>
    wire.send(Up.cases.output.make({ id, stream, chunk }));

  const sync = async (job: Job) => {
    const local = await scan(job.dir);

    const listed = new Map(job.frame.manifest.map((entry) => [entry.path, entry]));

    for (const path of local.keys()) {
      if (!listed.has(path)) {
        await rm(join(job.dir, path), { force: true });
      }
    }

    const need = job.frame.manifest
      .filter((entry) => inside(entry.path) && local.get(entry.path)?.hash !== entry.hash)
      .map((entry) => entry.path);

    if (need.length > 0) {
      wire.send(Up.cases.need.make({ id: job.frame.id, paths: need }));

      if (!(await job.arrived.promise)) {
        return false;
      }
    }

    for (const path of need) {
      const target = join(job.dir, path);

      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, joined(job.incoming.get(path) ?? []));
    }

    for (const entry of job.frame.manifest.filter((each) => inside(each.path))) {
      if (local.get(entry.path)?.mode !== entry.mode || need.includes(entry.path)) {
        await chmod(join(job.dir, entry.path), entry.mode);
      }
    }

    job.incoming.clear();

    return true;
  };

  const run = async (job: Job) => {
    const before = await scan(job.dir);

    const cwd = job.frame.cwd === "" ? job.dir : join(job.dir, job.frame.cwd);

    await mkdir(cwd, { recursive: true });

    const code = await new Promise<number>((resolve) => {
      const child = spawn("/bin/sh", ["-c", job.frame.command], {
        cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: job.dir,
          RAIDEN_SESSION: job.frame.session,
        },
      });

      job.child = child;

      const stdout = new TextDecoder();

      const stderr = new TextDecoder();

      child.stdout.on("data", (chunk: Uint8Array) =>
        output(job.frame.id, "stdout", stdout.decode(chunk, { stream: true })),
      );
      child.stderr.on("data", (chunk: Uint8Array) =>
        output(job.frame.id, "stderr", stderr.decode(chunk, { stream: true })),
      );

      const timer =
        job.frame.timeoutMs > 0 ? setTimeout(() => stop(job), job.frame.timeoutMs) : undefined;

      child.on("error", (error) => {
        output(job.frame.id, "stderr", `${error.message}\n`);
      });

      child.on("close", (exit, signal) => {
        clearTimeout(timer);
        resolve(exit ?? (signal === null ? -1 : 128 + 15));
      });
    });

    const after = await scan(job.dir);

    const { changed, deleted } = diffOf(before, after);

    for (const path of changed) {
      const local = after.get(path);

      for (const part of partsOf(path, local?.mode ?? 0o644, await readFile(join(job.dir, path)))) {
        wire.send(Up.cases.changed.make({ id: job.frame.id, files: [part] }));
      }
    }

    wire.send(Up.cases.exit.make({ id: job.frame.id, code, changed, deleted }));
  };

  const stop = (job: Job) => {
    job.killed = true;
    job.arrived.resolve(false);

    const pid = job.child?.pid;

    if (pid === undefined || job.child?.exitCode !== null) {
      return;
    }

    const signal = (name: NodeJS.Signals) => {
      try {
        process.kill(-pid, name);
      } catch {
        job.child?.kill(name);
      }
    };

    signal("SIGTERM");
    setTimeout(() => {
      if (job.child?.exitCode === null) {
        signal("SIGKILL");
      }
    }, KILL_GRACE_MS).unref();
  };

  const exec = async (frame: ExecFrame) => {
    if (jobs.has(frame.id)) {
      return;
    }

    const job: Job = {
      frame,
      dir: join(root, "sessions", frame.session),
      incoming: new Map(),
      arrived: Promise.withResolvers<boolean>(),
      child: undefined,
      killed: false,
    };

    jobs.set(frame.id, job);

    try {
      await mkdir(job.dir, { recursive: true, mode: 0o700 });

      if (!(await sync(job)) || job.killed) {
        wire.send(Up.cases.refused.make({ id: frame.id, reason: "stopped before it started" }));

        return;
      }

      await run(job);
    } catch (error) {
      wire.send(Up.cases.refused.make({ id: frame.id, reason: String(error) }));
    } finally {
      jobs.delete(frame.id);
    }
  };

  const files = (id: string, parts: ReadonlyArray<FilePart>, last: boolean) => {
    const job = jobs.get(id);

    if (job === undefined) {
      return;
    }

    for (const part of parts) {
      const bytes = Base64.decode(part.data);

      if (Result.isFailure(bytes) || !inside(part.path)) {
        job.arrived.resolve(false);

        return;
      }

      job.incoming.set(part.path, [...(job.incoming.get(part.path) ?? []), bytes.success]);
    }

    if (last) {
      job.arrived.resolve(true);
    }
  };

  const down = (frame: Down) =>
    Down.match(frame, {
      exec: (each) => {
        void exec(each);
      },
      files: (each) => files(each.id, each.files, each.last),
      kill: (each) => {
        const job = jobs.get(each.id);

        if (job !== undefined) {
          stop(job);
        }
      },
      pong: () => undefined,
      revoked: () => undefined,
    });

  return {
    receive: (text: string) => Option.isSome(Option.map(downOf(text), down)),
    close: () => {
      for (const job of jobs.values()) {
        stop(job);
      }
    },
    running: () => jobs.size,
  };
};
