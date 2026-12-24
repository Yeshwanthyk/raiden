import { describe, expect, it } from "vitest";
import type { Tool } from "../src/protocol/conversation.ts";
import { desktopLine } from "./desktop-line.ts";

const line = (text: string, overrides: Partial<Tool>) =>
  desktopLine({
    id: 1,
    role: "tool",
    text,
    files: [],
    tool: {
      call: "call-1",
      name: "shell",
      output: "",
      running: false,
      failed: false,
      exit: undefined,
      backend: undefined,
      ...overrides,
    },
  }).tool;

describe("Rune tool activity", () => {
  it("keeps the original command behind the web summary and shows nonzero exits", () => {
    const command = "cd /workspace && pnpm test 2>&1";
    expect(line(command, { exit: 2, output: "logs\nmissing file\n" })).toMatchObject({
      verb: "Ran",
      target: "pnpm test",
      failure: "exit 2",
      tail: "missing file",
      detail: command + "\nlogs\nmissing file",
    });
  });
  it("keeps the end of long running output and the start of completed reads", () => {
    const output = "first\n" + "a".repeat(5000) + "\nlast";
    const live = line("pnpm test", { running: true, output });
    expect(live).toMatchObject({ verb: "Running", clipped: true, tail: "last" });
    expect(live?.detail.endsWith("last")).toBe(true);
    expect(line("src/a.ts", { name: "read", output })?.detail).toBe(output.slice(0, 4096));
  });
  it("caps tall previews and keeps clipped Unicode valid for the native decoder", () => {
    const live = line("test", { output: "repeat\n".repeat(250) + "end", running: true });
    expect(live?.detail.split("\n")).toHaveLength(40);
    expect(live?.detail.endsWith("end")).toBe(true);
    const read = line("path", { name: "read", output: "a".repeat(4095) + "🙂" });
    expect(read?.detail.isWellFormed()).toBe(true);
  });

  it("shows edit patches in place of result metadata", () => {
    expect(line("src/a.ts", { name: "edit", patch: "+hello", output: "{}" })).toMatchObject({
      target: "src/a.ts",
      verb: "Edited",
      detail: "+hello",
    });
  });
});
