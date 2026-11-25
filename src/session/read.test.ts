import { describe, expect, it } from "vitest";
import type { Line } from "../protocol/conversation.ts";
import { callText, filesIn, head, narrow, page, PATCH_BYTES, READ_BYTES, tail } from "./read.ts";

const size = (text: string) => new TextEncoder().encode(text).length;

const patchOf = (path: string, lines: ReadonlyArray<string>) =>
  [
    `Index: ${path}`,
    "===================================================================",
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines,
    "",
  ].join("\n");

const line = (id: number, role: Line["role"], text: string, extra: Partial<Line> = {}) =>
  ({ id, role, text, files: [], ...extra }) satisfies Line;

const tool = (id: number, call: string, output: string, failed = false) =>
  line(id, "tool", "pnpm test", {
    tool: {
      call,
      name: "bash",
      output,
      running: false,
      failed,
      exit: failed ? 1 : undefined,
      backend: undefined,
    },
  });

describe("a patch", () => {
  it("splits into files with counts, whatever their lines look like", () => {
    const tricky = patchOf("a.md", ["+Index: b.md", "+@@ -1 +1 @@", "++++ x", "---- y", " same"]);

    const files = filesIn([tricky, patchOf("b.md", ["+one"])].join("\n"));

    expect(files.map(({ path, additions, deletions }) => [path, additions, deletions])).toEqual([
      ["a.md", 3, 1],
      ["b.md", 1, 0],
    ]);
    expect(files.map((file) => file.patch)).toEqual([tricky, patchOf("b.md", ["+one"])]);
  });

  it("shows whole patches until the output fills and names the rest", () => {
    const files = filesIn(
      [
        patchOf("small.ts", ["+one"]),
        patchOf("huge.lock", [`+${"x".repeat(PATCH_BYTES)}`]),
        patchOf("last.ts", ["+two"]),
      ].join("\n"),
    );

    const { patch, omitted } = narrow(files);

    expect(size(patch)).toBeLessThanOrEqual(PATCH_BYTES);
    expect(patch).toContain("Index: small.ts");
    expect(patch).toContain("Index: last.ts");
    expect(omitted).toEqual(["huge.lock"]);
  });

  it("cuts one asked-for file to fit and says what it left out", () => {
    const lines = Array.from({ length: 9000 }, (_, at) => `+line ${at} é`);

    const { patch, omitted } = narrow(filesIn(patchOf("long.ts", lines)), "long.ts");

    expect(size(patch)).toBeLessThanOrEqual(PATCH_BYTES + 100);
    expect(patch).toMatch(/\n\[\d+ more bytes\]$/u);
    expect(patch).not.toContain("�");
    expect(omitted).toEqual([]);
  });
});

describe("a cut", () => {
  it("keeps whole lines and never splits a character", () => {
    expect(head("one\ntwo\nthree", 9)).toBe("one\ntwo\n[5 more bytes]");
    expect(tail("one\ntwo\nthree", 9)).toBe("[8 earlier bytes]\nthree");
    expect(head("🎉🎉🎉", 6)).toBe("🎉\n[8 more bytes]");
    expect(tail("🎉🎉🎉", 6)).toBe("[8 earlier bytes]\n🎉");
    expect(head("\nabcdef", 4)).toBe("\nabc\n[3 more bytes]");
    expect(tail("abcdef\n", 4)).toBe("[3 earlier bytes]\ndef\n");
    expect(head("fits", 4)).toBe("fits");
    expect(tail("fits", 4)).toBe("fits");
  });
});

describe("a transcript page", () => {
  const lines = [
    line(1, "user", "Fix it", { origin: "parent" }),
    line(2, "assistant", "Looking"),
    tool(2, "call-1", "boom", true),
    line(3, "assistant", "Done"),
  ];

  it("reads newest first and names the call behind each tool line", () => {
    expect(page(lines)).toStrictEqual({
      text: [
        "#3 assistant\nDone",
        "#2 assistant\nLooking\n#2 bash failed (exit 1) · call call-1\npnpm test\nboom",
        "#1 parent\nFix it",
      ].join("\n\n"),
      before: undefined,
    });
  });

  it("pages every entry once, in order, within the cap", () => {
    const many = Array.from({ length: 300 }, (_, at) =>
      line(at + 1, "assistant", `entry ${at + 1} ${"z".repeat(900)}`),
    );

    const seen: Array<number> = [];

    let before: number | undefined;

    do {
      const read = page(many, before);

      expect(size(read.text)).toBeLessThanOrEqual(READ_BYTES);
      seen.push(...[...read.text.matchAll(/^#(\d+) /gmu)].map((match) => Number(match[1])));
      before = read.before;
    } while (before !== undefined);

    expect(seen).toEqual(many.map((each) => each.id).toReversed());
  });

  it("moves past an entry larger than a page", () => {
    const huge = Array.from({ length: 60 }, (_, at) => tool(5, `call-${at}`, "y".repeat(5000)));

    const asked = line(1, "user", `Go ${"z".repeat(8000)}`);

    const first = page([asked, ...huge]);

    expect(size(first.text)).toBeLessThanOrEqual(READ_BYTES + 100);
    expect(first.before).toBe(5);
    expect(page([asked, ...huge], first.before).text).toContain("Go");
  });

  it("gives one call's output in full, keeping its end when it is too long", () => {
    const long = `${"x\n".repeat(READ_BYTES)}last line`;

    expect(callText(lines, "call-1")).toBe("bash failed (exit 1)\npnpm test\nboom");
    expect(callText(lines, "missing")).toBeUndefined();
    expect(callText([tool(1, "call-2", long)], "call-2")).toMatch(
      /earlier bytes\]\n[^]*last line$/u,
    );
  });
});
