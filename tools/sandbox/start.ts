import { parseArgs } from "node:util";

const USAGE = `Usage: pnpm local:box [check | clean] [--port <port>] [--on <ssh host>] [--state <folder>]

On a Mac each session is a walled folder. On Linux, or with --on, it is raiden's real image
in a private Docker. --state keeps a Mac run's state; Linux runs never keep any.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string", default: "5197" },
    state: { type: "string" },
    on: { type: "string" },
  },
});

const port = Number(values.port);

const [mode = "start", ...extra] = positionals;

const yard = values.on !== undefined || process.platform === "linux";

const valid =
  extra.length === 0 &&
  ["start", "check", "clean"].includes(mode) &&
  Number.isInteger(port) &&
  port >= 1024 &&
  port <= 65_535 &&
  /^[\w@.][\w@.-]*$/u.test(values.on ?? "local") &&
  !(yard && values.state !== undefined) &&
  !(mode === "clean" && !yard);

const run = async () => {
  if (yard) {
    const { cleanYard, startYard } = await import("./remote.ts");

    return mode === "clean"
      ? cleanYard(values.on)
      : startYard(values.on, port, mode === "check" ? "check" : "");
  }

  if (process.platform !== "darwin") {
    throw new Error("The local box needs macOS or Linux.");
  }

  if (mode === "check") {
    const { check } = await import("./check.ts");

    return check();
  }

  const { startMac } = await import("./mac.ts");

  await startMac(port, values.state);

  return true;
};

if (valid) {
  process.exitCode = (await run()) ? 0 : 1;
} else {
  process.stderr.write(`${USAGE}\n`);
  process.exitCode = 2;
}
