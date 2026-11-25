import { existsSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { openGuard, overage } from "./guard.ts";

const TOKEN = "sk-ant-oat01-guard-test";

const limit = (info: Readonly<Record<string, string | number | boolean>>) =>
  JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", ...info } });

const printing = (lines: ReadonlyArray<string>) =>
  `for (const line of ${JSON.stringify(lines)}) process.stdout.write(line + "\\n");setInterval(() => {}, 1000);`;

const started = async (script: string, guard = openGuard()) => {
  const root = await mkdtemp(join(tmpdir(), "raiden-guard-"));
  const cwd = join(root, "work");

  await mkdir(cwd);

  const abort = new AbortController();

  const child = guard.start({
    command: process.execPath,
    args: ["-e", script],
    cwd,
    env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN },
    signal: abort.signal,
  });

  return { guard, child, root, abort };
};

describe("Claude usage guard", () => {
  it("reads overage out of a rate limit line and nothing else", () => {
    expect(Option.isSome(overage(limit({ isUsingOverage: true })))).toBe(true);
    expect(Option.isSome(overage(limit({ overageInUse: true })))).toBe(true);
    expect(Option.isNone(overage(limit({ isUsingOverage: false, overageEnabled: true })))).toBe(
      true,
    );
    expect(
      Option.isNone(overage(String.raw`{"type":"assistant","text":"\"rate_limit_event\""}`)),
    ).toBe(true);
    expect(Option.isNone(overage('"rate_limit_event" isUsingOverage true'))).toBe(true);
  });

  it("passes Claude Code's output through unchanged", async () => {
    const lines = [limit({}), '{"type":"assistant","text":"naïve"}'];

    const { child, guard } = await started(
      `process.stdout.write(${JSON.stringify(lines.join("\n"))});`,
    );

    expect(await text(child.stdout)).toBe(lines.join("\n"));
    expect(guard.charging(TOKEN)).toBe(false);
  });

  it("stops Claude Code and holds the token until the limit resets", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 600;

    const { child, guard, root } = await started(
      printing([limit({ isUsingOverage: true, resetsAt }), '{"type":"assistant"}']),
    );

    expect(await text(child.stdout)).not.toContain('"assistant"');

    await expect.poll(() => child.signalCode).toBe("SIGTERM");
    expect(guard.charging(TOKEN)).toBe(true);
    expect(guard.charging("sk-ant-oat01-other")).toBe(false);
    await expect.poll(() => existsSync(root)).toBe(false);
  });

  it("lets the token run again once the limit has reset", async () => {
    const { child, guard } = await started(printing([limit({ overageInUse: true, resetsAt: 1 })]));

    await text(child.stdout);

    expect(guard.charging(TOKEN)).toBe(false);
  });

  it("ends the process and removes its directory when the session aborts", async () => {
    const { child, root, abort } = await started(printing(["ready"]));

    abort.abort();

    await expect.poll(() => child.signalCode).toBe("SIGTERM");
    await expect.poll(() => existsSync(root)).toBe(false);
  });
});
