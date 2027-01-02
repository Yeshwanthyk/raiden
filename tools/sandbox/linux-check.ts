import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

const passes = async (command: string, args: ReadonlyArray<string>) =>
  exec(command, [...args], { timeout: 60_000 }).then(
    () => true,
    () => false,
  );

const opens = (address: string) => {
  const [host = "", port = ""] = address.split(":");

  return `timeout 3 bash -c 'echo > /dev/tcp/${host}/${port}'`;
};

export const check = async (image: string, run: string) => {
  await exec("docker", ["pull", "--quiet", image]);

  const { stdout } = await exec("docker", [
    "run",
    "--detach",
    "--entrypoint",
    "sleep",
    image,
    "infinity",
  ]);

  const box = stdout.trim();

  const inBox = async (command: string) => passes("docker", ["exec", box, "bash", "-c", command]);

  const neighbours = readFileSync(join(run, "reachable"), "utf8").split("\n").filter(Boolean);

  const cases = [
    [
      "ok",
      "the box runs git, node, pnpm and gh",
      "git --version && node -v && pnpm -v && gh --version",
    ],
    [
      "ok",
      "the box reaches the npm registry",
      "curl -sf -m 10 https://registry.npmjs.org/is-odd/latest",
    ],
    [
      "ok",
      "the box reaches GitHub",
      "curl -sf -m 10 https://api.github.com/zen || curl -s -m 10 -o /dev/null https://github.com",
    ],
    ["ok", "the box opens a public address the same way", opens("1.1.1.1:443")],
    ...neighbours.map(
      (address) =>
        ["refused", `the box reaches ${address}, which this host can`, opens(address)] as const,
    ),
    ["refused", "the box sees the Docker socket", "ls /run/docker.sock /var/run/docker.sock"],
    ["refused", "the box sees this run's folder on the host", `ls -d '${run}'`],
    ["refused", "the box can mount", "mount -t tmpfs tmpfs /mnt"],
  ] as const;

  const results = await Promise.all([
    ...cases.map(async ([want, name, command]) => ({ name, want, passed: await inBox(command) })),
    ...neighbours.map(async (address) => ({
      name: `raiden itself reaches ${address}`,
      want: "refused",
      passed: await passes("bash", ["-c", opens(address)]),
    })),
    {
      name: "the test found neighbours to try",
      want: "ok",
      passed: neighbours.length > 0,
    },
  ]);

  for (const { name, want, passed } of results) {
    const good = passed === (want === "ok");

    process.stdout.write(`${good ? "ok  " : "FAIL"} ${want === "ok" ? "" : "refused: "}${name}\n`);
  }

  return results.every(({ passed, want }) => passed === (want === "ok"));
};
