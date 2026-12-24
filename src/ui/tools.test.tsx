import { Option } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { transcript } from "../protocol/conversation.ts";
import type { View } from "../protocol/session.ts";
import { patchFiles } from "./diff-lines.tsx";
import { briefOf } from "../protocol/activity.ts";
import { EditBody, editsOf, WorkRows } from "./tools.tsx";

type Call = {
  readonly name: string;
  readonly arguments: View;
  readonly output?: string;
  readonly isError?: boolean;
  readonly details?: View;
  readonly running?: boolean;
};

const linesOf = (calls: ReadonlyArray<Call>) => {
  const view = {
    entries: [
      {
        id: 1,
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: calls.map((call, index) => ({
              type: "toolCall",
              id: `call-${index}`,
              name: call.name,
              arguments: call.arguments,
            })),
          },
        ],
      },
      ...calls.flatMap((call, index) =>
        call.running === true
          ? []
          : [
              {
                id: index + 2,
                kind: "pi.tool-result",
                model: [
                  {
                    role: "toolResult",
                    toolCallId: `call-${index}`,
                    content: [{ type: "text", text: call.output ?? "" }],
                    isError: call.isError ?? false,
                    details: call.details ?? {},
                  },
                ],
              },
            ],
      ),
    ],
    docs: {
      "pi.live": {
        tools: calls.flatMap((call, index) =>
          call.running === true
            ? [{ callId: `call-${index}`, status: "running", output: call.output ?? "" }]
            : [],
        ),
      },
    },
  };

  return Option.match(transcript(view), { onNone: () => [], onSome: (model) => model.lines });
};

const textOf = (name: string, args: View) => linesOf([{ name, arguments: args }])[0]?.text;

const html = (...calls: ReadonlyArray<Call>) =>
  renderToStaticMarkup(<WorkRows lines={linesOf(calls)} />);

describe("briefOf", () => {
  it("drops setup, redirects and comments", () => {
    expect(briefOf("# try it\nset -e; cd /workspace && pnpm test 2>&1")).toBe("pnpm test");
  });

  it("marks the steps it leaves out and clips a long one", () => {
    expect(briefOf("pnpm build\npnpm test")).toBe("pnpm build …");
    expect(briefOf(`echo ${"a".repeat(100)}`)).toHaveLength(72);
  });

  it("falls back to the command when every step is setup", () => {
    expect(briefOf("cd /workspace")).toBe("cd /workspace");
  });
});

describe("a tool call's main argument", () => {
  it("keeps a command and a path", () => {
    expect(textOf("shell", { command: "pnpm test", timeout: 5 })).toBe("pnpm test");
    expect(textOf("write", { path: "a.ts", content: "x" })).toBe("a.ts");
    expect(textOf("box_fetch", { box: "dev-db", path: "/api/items" })).toBe("/api/items");
  });

  it("puts the query before the Box name of box_sql", () => {
    expect(textOf("box_sql", { box: "dev-db", sql: "SELECT 1", params: [1] })).toBe(
      "SELECT 1 · dev-db",
    );
  });

  it("puts the call before the Box name of box_call", () => {
    expect(textOf("box_call", { box: "board", call: "claim", input: { id: 12 } })).toBe(
      "claim · board",
    );
    expect(html({ name: "box_call", arguments: { box: "board", call: "claim" } })).toContain(
      '<span class="verb">Called</span>',
    );
  });

  it("reads the argument that says what each tool acted on", () => {
    expect(textOf("screenshot", { url: "https://example.com" })).toBe("https://example.com");
    expect(textOf("browse", { target: "https://example.com", capture: "none" })).toBe(
      "https://example.com",
    );
    expect(textOf("browse", { target: { port: 5173, path: "/a" }, capture: "none" })).toBe(
      "preview :5173/a",
    );
    expect(textOf("grep", { pattern: "foo" })).toBe("foo");
    expect(textOf("grep", { pattern: "foo", path: "src" })).toBe("foo in src");
    expect(textOf("subagent_spawn", { kind: "thread", title: "Fix it", prompt: "Please" })).toBe(
      "Fix it",
    );
    expect(
      textOf("subagent_spawn", {
        kind: "thread",
        tasks: [
          { title: "One", prompt: "a" },
          { title: "Two", prompt: "b" },
        ],
      }),
    ).toBe("One, Two");
    expect(textOf("subagent_send", { id: "child", message: "Go on" })).toBe("Go on");
  });

  it("falls back to the first text it was given, and to nothing", () => {
    expect(textOf("subagent_cancel", { force: true, blank: " ", id: "child-1" })).toBe("child-1");
    expect(textOf("box_list", {})).toBe("");
  });

  it("reads a call whose path is not text", () => {
    expect(textOf("linear_search", { path: ["a"], query: "bugs" })).toBe("bugs");
  });
});

describe("WorkRows", () => {
  it("shows a query shortened on one line and can open it", () => {
    const sql = `SELECT *\nFROM items\nWHERE ${"name = 'a' AND ".repeat(8)}1`;

    const out = html({ name: "box_sql", arguments: { box: "dev-db", sql } });

    expect(out).toContain('<span class="verb">Queried</span>');
    expect(out).toContain(">SELECT * FROM items WHERE");
    expect(out).toContain("…</span>");
    expect(out).toContain('aria-expanded="false"');
  });

  it("leaves a short call without output closed", () => {
    expect(html({ name: "skill", arguments: { name: "diagnose" } })).toContain("disabled");
  });

  it("opens any call that has output", () => {
    const out = html({ name: "skill", arguments: { name: "diagnose" }, output: "# Diagnose" });

    expect(out).not.toContain("disabled");
    expect(out).toContain('aria-expanded="false"');
  });

  it("keeps the name of a tool it has no words for", () => {
    expect(html({ name: "linear_search", arguments: { query: "bugs" } })).toContain(
      ">linear_search · bugs</span>",
    );
    expect(html({ name: "box_list", arguments: {} })).toContain(">box_list</span>");
  });

  it("folds a run of reads into one row", () => {
    const out = html(
      { name: "read", arguments: { path: "a.ts" } },
      { name: "read", arguments: { path: "b.ts" } },
      { name: "grep", arguments: { pattern: "foo" } },
      { name: "ls", arguments: { path: "src" } },
    );

    expect(out.match(/data-tool=/gu)).toHaveLength(1);
    expect(out).toContain(">2 files, 1 search, 1 listing</span>");
  });

  it("keeps a lone read, a failed read and other tools on their own rows", () => {
    const out = html(
      { name: "read", arguments: { path: "a.ts" } },
      { name: "read", arguments: { path: "gone.ts" }, output: "missing", isError: true },
      { name: "edit", arguments: { path: "a.ts" } },
      { name: "read", arguments: { path: "a.ts" } },
    );

    expect(out).not.toContain('data-tool="explore"');
    expect(out.match(/data-tool="read"/gu)).toHaveLength(3);
    expect(out).toContain('data-failed="true"');
  });
});

const PATCH = [
  "--- src/a.ts",
  "+++ src/a.ts",
  "@@ -1,4 +1,5 @@",
  " import b;",
  "-const a = 1;",
  "+const a = 2;",
  "+const c = 3;",
  " export a;",
  String.raw`\ No newline at end of file`,
  "",
].join("\n");

const STAT =
  '<span class="stat-add">+2</span><span class="stat-del">−1</span></span><svg class="icon chevron"';

const edit = (more: Partial<Call>) =>
  ({ name: "edit", arguments: { path: "src/a.ts" }, ...more }) satisfies Call;

const opened = (call: Call) =>
  linesOf([call])
    .flatMap((line) => (line.tool === undefined ? [] : editsOf(line.text, line.tool)))
    .map((file) => renderToStaticMarkup(<EditBody files={[file]} />))
    .join("");

const git = (path: string) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,130 @@\n${"+x\n".repeat(130)}`;

describe("an edit", () => {
  it("counts its patch on the folded row", () => {
    const out = html(
      edit({ output: "Successfully replaced 1 block(s).", details: { patch: PATCH } }),
    );

    expect(out).toContain(STAT);
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain("tool-body");
  });

  it("opens to numbered lines without the file headers", () => {
    const out = opened(edit({ details: { patch: PATCH } }));

    expect(out).toContain('<div class="tool-body">');
    expect(out).toContain('role="table" aria-label="Changes to src/a.ts"');
    expect(out).toContain("<code>const a = 1;</code>");
    expect(out).toContain(
      '<span class="n" data-side="old"></span><span class="n" data-side="new">3</span><span class="mark"></span></span><code>const c = 3;</code>',
    );
    expect(out).not.toContain("--- src/a.ts");
    expect(out).not.toContain("No newline");
  });

  it("reads the patch the workspace tool puts in its output", () => {
    const call = edit({
      output: JSON.stringify({ path: "src/a.ts", editsApplied: 1, diff: "", patch: PATCH }),
    });

    expect(html(call)).toContain(STAT);
    expect(opened(call)).toContain("<code>const c = 3;</code>");
  });

  it("shows no diff for a truncated, huge, failed or unfinished edit", () => {
    const cut = JSON.stringify({ path: "a", patch: PATCH, diffTruncated: true });

    expect(html(edit({ output: cut }))).not.toContain("stat-add");
    expect(html(edit({ details: { patch: `${PATCH}${"+x\n".repeat(50_000)}` } }))).not.toContain(
      "stat-add",
    );
    expect(html(edit({ isError: true, details: { patch: PATCH } }))).not.toContain("stat-add");
    expect(html(edit({ running: true, output: "{" }))).not.toContain("stat-add");
  });

  it("invents no diff for a write", () => {
    const call = { name: "write", arguments: { path: "a.ts", content: "x" }, output: "{}" };

    expect(html({ ...call, details: { patch: PATCH } })).not.toContain("stat-add");
  });

  it("keeps changed lines that look like file headers", () => {
    const [file] = patchFiles("a.md", "--- a.md\n+++ a.md\n@@ -1,2 +1,2 @@\n----\n+++i\n x");

    expect(file?.lines.map((line) => line.text)).toEqual(["@@ -1,2 +1,2 @@", "---", "++i", "x"]);
    expect(file?.added).toBe(1);
    expect(file?.removed).toBe(1);
  });

  it("names each file of a git patch and caps its lines", () => {
    const files = patchFiles("a.ts", git("a.ts") + git("b.ts"));

    const out = renderToStaticMarkup(<EditBody files={files} />);

    expect(files.map((file) => [file.path, file.kind, file.added])).toEqual([
      ["a.ts", "add", 130],
      ["b.ts", "add", 130],
    ]);
    expect(out.match(/class="diff-file-head mono"/gu)).toHaveLength(2);
    expect(out.match(/role="row"/gu)).toHaveLength(240);
    expect(out).toContain("<code>11 more lines</code>");
  });
});

describe("a command", () => {
  it("shows one live output line until the command is expanded", () => {
    const out = html({
      name: "shell",
      arguments: { command: "git diff" },
      output: `diff --git a/a b/a\n${PATCH}`,
      running: true,
    });

    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain(String.raw`<p class="tool-tail">\ No newline at end of file</p>`);
    expect(out).not.toContain("code-block");
    expect(out).not.toContain("diff-line");
    expect(out).not.toContain("Copy");
  });

  it("shows a failed command's final line and gives its disclosure a short action name", () => {
    const out = html({
      name: "container",
      arguments: { command: "cd /workspace\npnpm test" },
      output: "Running checks\n\nTwo checks failed\n[exit 1]",
      details: { exit: 1 },
    });

    expect(out).toContain('aria-label="Show details: Ran pnpm test, exit 1"');
    expect(out).toContain('<p class="tool-tail">Two checks failed</p>');
    expect(out).not.toContain("<pre>");
    expect(out).not.toContain("data-running");
  });

  it("shows progress only for the command that is still running", () => {
    const out = html(
      { name: "shell", arguments: { command: "pnpm test" }, output: "Passed" },
      { name: "shell", arguments: { command: "pnpm build" }, output: "Bundling", running: true },
    );

    expect(out.match(/data-running="true"/gu)).toHaveLength(1);
    expect(out).toContain('aria-label="Show details: Ran pnpm test"');
    expect(out).toContain('aria-label="Show details: Running pnpm build"');
    expect(out).not.toContain("Passed");
    expect(out).toContain('<p class="tool-tail">Bundling</p>');
  });
});
