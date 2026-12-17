import fc from "fast-check";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Cursor } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import type { Line, Stored } from "../protocol/conversation.ts";
import {
  callText,
  during,
  filesIn,
  head,
  narrow,
  newest,
  page,
  PATCH_BYTES,
  READ_BYTES,
  tail,
} from "./read.ts";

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

  it("splits what git prints, whatever the files are called or hold", () => {
    const spaced = [
      "diff --git a/b b/c.md b/b b/c.md",
      "index 1111111..2222222 100644",
      "--- a/b b/c.md\t",
      "+++ b/b b/c.md\t",
      "@@ -1,2 +1,3 @@",
      " kept",
      "-diff --git a/x b/x",
      "+++ x",
      "+diff --git a/x b/x",
      String.raw`\ No newline at end of file`,
      "",
    ].join("\n");

    const quoted = [
      String.raw`diff --git "a/tab\there" "b/tab\there"`,
      "new file mode 100644",
      "index 0000000..e69de29",
      "",
    ].join("\n");

    const gone = [
      "diff --git a/gone.bin b/gone.bin",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "Binary files a/gone.bin and /dev/null differ",
      "",
    ].join("\n");

    const files = filesIn([spaced, quoted, gone].join(""));

    expect(files.map(({ path, additions, deletions }) => [path, additions, deletions])).toEqual([
      ["b b/c.md", 2, 1],
      [String.raw`tab\there`, 0, 0],
      ["gone.bin", 0, 0],
    ]);
    expect(files.map((file) => file.patch)).toEqual([spaced, quoted, gone]);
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

describe("a read of a child that may be working", () => {
  it.each([
    ["stopped meanwhile", true, false, true],
    ["started meanwhile", false, true, true],
    ["idle throughout", false, false, false],
  ])("says so when it %s", async (_, before, after, working) => {
    let now = before;

    const read = async () => {
      now = after;

      return "diff";
    };

    expect(await during(() => now, read)).toStrictEqual({ found: "diff", busy: working });
  });
});

const call = (at: number) =>
  ({
    id: at * 2 + 1,
    kind: "pi.assistant",
    model: [
      fauxAssistantMessage(fauxToolCall("bash", { command: `run ${at}` }, { id: `call-${at}` })),
    ],
  }) satisfies Stored;

const result = (at: number) =>
  ({
    id: at * 2 + 2,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: `call-${at}`,
        toolName: "bash",
        content: [{ type: "text", text: `result ${at} ${"z".repeat(900)}` }],
        isError: false,
        timestamp: 0,
      },
    ],
  }) satisfies Stored;

const all = Array.from({ length: 1000 }, (_, at) => [call(at), result(at)])
  .flat()
  .toReversed();

const back = () => {
  let read = 0;

  const more = async (count: number, cursor?: Cursor) => {
    const from = Number(cursor?.from ?? 0);

    const next = from + count;

    const items = all.slice(from, next);

    read += items.length;

    return next < all.length ? { items, next: { from: next } } : { items };
  };

  return { more, read: () => read };
};

const pageOf = async (before?: number) => {
  const source = back();

  const read = await newest(source.more, before, (lines, end) => {
    const full = page(lines);

    return full.before !== undefined || end ? full : undefined;
  });

  return { text: read?.text ?? "", before: read?.before, read: source.read() };
};

describe("reading back through a long transcript", () => {
  it("stops when the page is full, with each call beside its result", async () => {
    const first = await pageOf();

    const older = await pageOf(first.before);

    const calls = [first, older].flatMap((each) =>
      [...each.text.matchAll(/ call-(\d+)\nrun (\d+)\nresult (\d+) /gu)].map((match) =>
        match.slice(1).map(Number),
      ),
    );

    expect(first.read).toBeLessThan(all.length / 4);
    expect(older.read).toBeLessThan(all.length / 4);
    expect(calls.map(([id]) => id)).toEqual(calls.map((_, index) => 999 - index));
    expect(calls.every(([id, run, shown]) => id === run && id === shown)).toBe(true);
  });

  it("finds one call without reading past it, and reads to the start for a missing one", async () => {
    const near = back();

    const gone = back();

    expect(await newest(near.more, undefined, (lines) => callText(lines, "call-990"))).toContain(
      "result 990",
    );
    expect(near.read()).toBeLessThan(all.length / 4);
    expect(await newest(gone.more, undefined, (lines) => callText(lines, "nope"))).toBeUndefined();
    expect(gone.read()).toBe(all.length);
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
      const until = before ?? Number.POSITIVE_INFINITY;

      const read = page(many.filter((each) => each.id < until));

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
    expect(page([asked]).text).toContain("Go");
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

it("paginates mixed tool calls and Unicode entries once without splitting a turn", () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 50, max: 3000 }), { minLength: 18, maxLength: 45 }),
      (sizes) => {
        const lines = sizes.flatMap((n, i) => [
          line(i + 1, "assistant", "界".repeat(n)),
          tool(i + 1, `tool-${i + 1}`, "ok"),
        ]);

        const found: Array<number> = [];
        let cursor = sizes.length + 1;

        while (cursor > 1) {
          const chunk = page(lines.filter((item) => item.id < cursor));
          expect(size(chunk.text)).toBeLessThanOrEqual(READ_BYTES);
          expect(chunk.text).not.toContain("�");

          const ids = [...chunk.text.matchAll(/^#(\d+) assistant/gmu)].map((match) =>
            Number(match[1]),
          );

          expect(
            [...chunk.text.matchAll(/call tool-(\d+)/gu)].map((match) => Number(match[1])),
          ).toEqual(ids);
          found.push(...ids);
          const next = chunk.before ?? 1;
          expect(next).toBeLessThan(cursor);
          cursor = next;
        }

        expect(found).toEqual(sizes.map((_, i) => i + 1).toReversed());
      },
    ),
    { numRuns: 40, seed: 25 },
  );
});
