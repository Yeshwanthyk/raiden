import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { hash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Option } from "effect";
import { joined } from "../src/core/bytes.ts";
import { partsOf, takeParts, Down, downOf, kept, relative, Up } from "../src/runner/contract.ts";
import type { ExecFrame, FilePart, Incoming } from "../src/runner/contract.ts";

export type Wire = { readonly send: (frame: Up) => void };

type Local = { readonly hash: string; readonly mode: number };

type Job = {
  readonly frame: ExecFrame;
  readonly dir: string;
  readonly incoming: Map<string, Incoming>;
  readonly arrived: PromiseWithResolvers<boolean>;
  child: ChildProcess | undefined;
  killed: boolean;
};

const KILL_GRACE_MS = 5000;

const hashOf = (bytes: Uint8Array) => hash("sha256", bytes);

export const scan = async (dir: string) => {
  const paths: Array<string> = [];

  const walk = async (prefix: string) => {
    const entries = await readdir(join(dir, prefix), { withFileTypes: true });

    for (const entry of entries) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;

      if (entry.isDirectory() && kept(entry.name)) {
        await walk(path);
      } else if (entry.isFile() && relative(path) && kept(path)) {
        paths.push(path);
      }
    }
  };

  await walk("");

  const found = new Map<string, Local>();
  const batch = 16;

  for (let i = 0; i < paths.length; i += batch) {
    const entries = await Promise.all(
      paths.slice(i, i + batch).map(async (path) => {
        const file = join(dir, path);
        const [stat, bytes] = await Promise.all([lstat(file), readFile(file)]);

        return [path, { hash: hashOf(bytes), mode: stat.mode & 0o777 }] as const;
      }),
    );

    for (const [path, entry] of entries) {
      found.set(path, entry);
    }
  }

  return found;
};

export const diffOf = (before: ReadonlyMap<string, Local>, after: ReadonlyMap<string, Local>) => ({
  changed: [...after].flatMap(([path, local]) => {
    const was = before.get(path);

    return was?.hash === local.hash && was.mode === local.mode ? [] : [path];
  }),
  deleted: [...before.keys()].filter((path) => !after.has(path)),
});

export const openJobs = (root: string, wire: Wire) => {
  const jobs = new Map<string, Job>();

  const output = (id: string, stream: "stdout" | "stderr", chunk: string) =>
    wire.send(Up.cases.output.make({ id, stream, chunk }));

  const sync = async (job: Job) => {
    const local = await scan(job.dir);

    const listed = new Map(
      job.frame.manifest.filter(({ path }) => kept(path)).map((entry) => [entry.path, entry]),
    );

    const need = [...listed.values()].filter((entry) => local.get(entry.path)?.hash !== entry.hash);

    if (need.length > 0) {
      wire.send(Up.cases.need.make({ id: job.frame.id, paths: need.map(({ path }) => path) }));

      if (!(await job.arrived.promise)) {
        return false;
      }
    }

    if (job.incoming.size !== need.length) {
      return false;
    }

    const writes = new Map<string, Uint8Array>();

    for (const { path, hash } of need) {
      const file = job.incoming.get(path);

      if (!file?.done) {
        throw new Error("Incomplete runner input: " + path);
      }

      const bytes = joined(file.chunks);
      job.incoming.delete(path);

      if (hashOf(bytes) !== hash) {
        throw new Error("Runner input does not match the manifest: " + path);
      }

      writes.set(path, bytes);
    }

    for (const path of local.keys()) {
      if (!listed.has(path)) {
        await rm(join(job.dir, path), { force: true });
      }
    }

    for (const [path, bytes] of writes) {
      const target = join(job.dir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }

    for (const { path, mode } of listed.values()) {
      if (local.get(path)?.mode !== mode || writes.has(path)) {
        await chmod(join(job.dir, path), mode);
      }
    }

    return listed;
  };

  const run = async (job: Job, before: ReadonlyMap<string, Local>) => {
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

      const before = await sync(job);

      if (!before || job.killed) {
        wire.send(
          Up.cases.refused.make({
            id: frame.id,
            reason: job.killed ? "stopped before it started" : "invalid runner input",
          }),
        );

        return;
      }

      await run(job, before);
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

    if (!takeParts(job.incoming, parts)) {
      job.arrived.resolve(false);
    } else if (last) {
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
