import { execFileSync, spawn } from "node:child_process";
import type { StdioOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { lstatSync, readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { HOST } from "./serve.ts";

const BEAT_MS = 5000;

const SOMETHING_LEFT = 1;

const ROOT = join(import.meta.dirname, "../..");

const MOST_BYTES = 512 * 1024 * 1024;

const SCRIPT = readFileSync(join(import.meta.dirname, "yard.sh"), "utf8");

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

const machine = (host: string | undefined) => {
  const start = (command: string, stdio: StdioOptions, flags: ReadonlyArray<string> = []) =>
    host === undefined
      ? spawn("bash", ["-c", command], { stdio, detached: true })
      : spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...flags, host, command], {
          stdio,
          detached: true,
        });

  const yard = async (args: string) => {
    const child = start(`bash -s -- ${args}`, ["pipe", "pipe", "inherit"]);

    child.stdin?.end(SCRIPT);

    const [out] = await Promise.all([
      child.stdout === null ? "" : text(child.stdout),
      once(child, "close"),
    ]);

    return { ok: child.exitCode === 0, code: child.exitCode, out: out.trim() };
  };

  return { start, yard, name: host ?? "this machine" };
};

const tracked = () =>
  execFileSync("git", ["ls-files", "-coz", "--exclude-standard", "--", ".", ":!vendor"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file !== "" && lstatSync(join(ROOT, file), { throwIfNoEntry: false }));

const proven = async (on: ReturnType<typeof machine>, id = "") => {
  const { ok, code, out } = await on.yard(`left ${id}`);

  if (!ok && code !== SOMETHING_LEFT) {
    process.stdout.write(
      `Could not check ${on.name}. A run there ends within a minute of losing its link, then removes itself.\n`,
    );

    return false;
  }

  process.stdout.write(
    ok ? `Nothing left on ${on.name}\n` : `LEFT BEHIND on ${on.name}:\n${out}\n`,
  );

  return ok;
};

export const cleanYard = async (host: string | undefined) => {
  const on = machine(host);

  await on.yard("clean");

  return proven(on);
};

export const startYard = async (host: string | undefined, port: number, mode: "" | "check") => {
  const on = machine(host);

  const id = randomBytes(4).toString("hex");

  const stopped = new AbortController();

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => stopped.abort());
  }

  let good = false;

  try {
    const { ok, out: folder } = await on.yard(`prepare ${id}`);

    if (!ok) {
      throw new Error(`${on.name} is not ready for a local box.`);
    }

    const code = execFileSync(
      "tar",
      [
        ...(process.platform === "darwin" ? ["--no-mac-metadata", "--no-xattrs"] : []),
        "-c",
        "--null",
        "-T",
        "-",
      ],
      { cwd: ROOT, input: tracked().join("\0"), maxBuffer: MOST_BYTES },
    );

    const door = `${folder}/door.sock`;

    if (host === undefined && mode === "") {
      createServer((visitor) => {
        const raiden = connect(door);

        visitor.pipe(raiden).pipe(visitor);
        visitor.on("error", () => raiden.destroy());
        raiden.on("error", () => visitor.destroy());
      })
        .listen(port, HOST)
        .unref();
    }

    if (!stopped.signal.aborted) {
      const box = on.start(
        `bash -c ${quoted(SCRIPT)} yard up ${id} ${port} ${mode}`,
        ["pipe", "inherit", "inherit"],
        mode === ""
          ? [
              "-o",
              "ExitOnForwardFailure=yes",
              "-o",
              "ServerAliveInterval=15",
              "-L",
              `${HOST}:${port}:${door}`,
            ]
          : [],
      );

      box.stdin?.on("error", () => stopped.abort());

      box.stdin?.write(`${code.byteLength}\n`);
      box.stdin?.write(code);

      const beat = setInterval(() => box.stdin?.write("\n"), BEAT_MS);

      stopped.signal.addEventListener("abort", () => box.stdin?.end());
      await once(box, "close");
      clearInterval(beat);
      good = box.exitCode === 0;
    }
  } finally {
    await on.yard(`drop ${id}`);
    good = (await proven(on, id)) && good;
  }

  return good;
};
