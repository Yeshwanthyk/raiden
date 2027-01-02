import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const HERE = realpathSync(import.meta.dirname);

const BIN = join(HERE, "bin");

const NODE = dirname(dirname(realpathSync(process.execPath)));

const PATH = [
  BIN,
  join(NODE, "bin"),
  "/opt/homebrew/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(":");

export const walled = (dir: string, port: number, argv: ReadonlyArray<string>) => [
  "/usr/bin/sandbox-exec",
  "-f",
  join(HERE, "wall.sb"),
  ...[`DIR=${dir}`, `GIT=localhost:${port}`, `NODE=${NODE}`, `BIN=${BIN}`].flatMap((value) => [
    "-D",
    value,
  ]),
  ...argv,
];

export const wallEnv = (dir: string, port: number) => ({
  PATH,
  HOME: join(dir, "home"),
  TMPDIR: join(dir, "tmp"),
  LANG: "C.UTF-8",
  DEVELOPER_DIR: "/Library/Developer/CommandLineTools",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
  https_proxy: `http://127.0.0.1:${port}`,
});
