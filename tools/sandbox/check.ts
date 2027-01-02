import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { wallEnv, walled } from "./wall.ts";

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }));

const LIMIT_MS = 20_000;

const serving = async () => {
  const server = createServer((_, response) => response.end("reached"));

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return { port: portOf(server.address()).port, close: () => server.close() };
};

const passes = async (argv: ReadonlyArray<string>, cwd: string, env: NodeJS.ProcessEnv) => {
  const [command = "true", ...args] = argv;

  const child = spawn(command, args, { cwd, env, stdio: "ignore", timeout: LIMIT_MS });

  await once(child, "close");

  return child.exitCode === 0;
};

export const check = async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "raiden-wall-")));

  const box = join(root, "box");

  for (const name of ["workspace", "home", "tmp"]) {
    mkdirSync(join(box, name), { recursive: true });
  }

  writeFileSync(join(root, "other-box"), "secret");

  const [git, other] = await Promise.all([serving(), serving()]);

  const victim = spawn("sleep", ["60"], { stdio: "ignore" });

  const inside = [
    ["run git", "git init -q repo && git -C repo status"],
    ["run node", "node -e 'require(`fs`).writeFileSync(`made`, `1`)'"],
    ["run npm", "npm --version"],
    ["make a temporary file", 'f=$(mktemp) && echo 1 > "$f" && d=$(mktemp -d) && [ -d "$d" ]'],
    ["compare two outputs", "diff <(echo 1) <(echo 1)"],
    ["reach its git port", `curl -sf http://127.0.0.1:${git.port}`],
  ] as const;

  const worksOnlyOutside = [
    ["read another box", `cat '${join(root, "other-box")}'`],
    ["list your home folder", `ls '${homedir()}'`],
    ["write outside the box", `echo 1 > '${join(root, "escaped")}'`],
    ["reach another local port", `curl -sf http://127.0.0.1:${other.port}`],
    ["reach the internet", "curl -sf -m 10 -o /dev/null https://1.1.1.1"],
    ["signal another process", `kill -0 ${victim.pid}`],
    ["ask the keychain", "security list-keychains"],
  ] as const;

  const within = async (script: string) =>
    passes(walled(box, git.port, ["bash", "-c", script]), box, wallEnv(box, git.port));

  const results = await Promise.all([
    ...inside.map(async ([name, script]) => ({
      name: `can ${name}`,
      ok: await within(script),
      why: "the walls stop it",
    })),
    ...worksOnlyOutside.map(async ([name, script]) => {
      const escaped = await within(script);

      const real = await passes(["bash", "-c", script], root, process.env);

      return {
        name: `cannot ${name}`,
        ok: !escaped && real,
        why: escaped ? "it got out" : "it fails without the walls too, so this proves nothing",
      };
    }),
  ]);

  for (const { name, ok, why } of results) {
    process.stdout.write(ok ? `ok    ${name}\n` : `FAIL  ${name}: ${why}\n`);
  }

  victim.kill();
  git.close();
  other.close();
  rmSync(root, { recursive: true, force: true });

  return results.every(({ ok }) => ok);
};
