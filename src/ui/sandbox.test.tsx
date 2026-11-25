import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Setup } from "../protocol/session.ts";
import type { SandboxState } from "./sandbox.tsx";
import { SetupRow } from "./sandbox.tsx";

const FAILED = {
  code: 1,
  reason: "first run in this container",
  at: 0,
  ms: 41_000,
  tail: ["ERR_PNPM_OUTDATED_LOCKFILE"],
} satisfies Setup;

const row = (setup: Setup | null, running: SandboxState | "setup") =>
  renderToStaticMarkup(
    <SetupRow
      endpoint={{ base: "", headers: {}, session: "s" }}
      setup={setup}
      running={running}
      onStatus={() => undefined}
      onStop={() => undefined}
    />,
  );

describe("the setup row", () => {
  it("offers a run when nothing has run", () => {
    const html = row(null, "on");

    expect(html).toContain("Run setup");
    expect(html).not.toContain("<details");
    expect(html).not.toContain('disabled=""');
  });

  it("opens on a failure with its last output", () => {
    const html = row(FAILED, "on");

    expect(html).toContain('data-failed="true"');
    expect(html).toContain("<details open");
    expect(html).toContain("ERR_PNPM_OUTDATED_LOCKFILE");
  });

  it("offers Stop while a setup runs, and holds its button while a command runs", () => {
    expect(row(FAILED, "setup")).toContain("Stop setup");
    expect(row(FAILED, "setup")).not.toContain("<details");
    expect(row(FAILED, "running")).toContain('disabled=""');
  });
});
