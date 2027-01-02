import { compile } from "@earendil-works/pi-schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Row, SessionKind } from "../protocol/home.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { Ui } from "./state.ts";
import {
  ChildDiff,
  createSubagentTools,
  kindOf,
  runCancel,
  runDiff,
  runRead,
  runSend,
  runSettle,
  runSpawn,
  runStatus,
} from "./subagents.ts";
import type { SpawnKind, SubagentHost } from "./subagents.ts";

const LISTED = Array.from({ length: 2000 }, (_, at) => ({
  path: `src/generated/file-${at}.ts`,
  additions: at,
  deletions: 0,
}));

const DIFFS = new Map<string, ChildDiff>([
  ["sub_clean", ChildDiff.cases.clean.make({ base: "abc" })],
  [
    "sub_changed",
    ChildDiff.cases.changed.make({
      base: "abc",
      rev: "0123456789ab",
      working: true,
      files: [
        { path: "a.ts", additions: 2, deletions: 1 },
        { path: "pnpm-lock.yaml", additions: 9000, deletions: 8000 },
      ],
      patch: "Index: a.ts\n+one",
      omitted: ["pnpm-lock.yaml"],
    }),
  ],
  [
    "sub_many",
    ChildDiff.cases.changed.make({
      base: "abc",
      rev: "0123456789ab",
      working: false,
      files: LISTED,
      patch: "x".repeat(40 * 1024),
      omitted: [],
    }),
  ],
  [
    "sub_wide",
    ChildDiff.cases.changed.make({
      base: "abc",
      rev: "0123456789ab",
      working: false,
      files: LISTED,
      patch: "x".repeat(40 * 1024),
      omitted: LISTED.slice(10).map((file) => file.path),
    }),
  ],
  ["sub_full", ChildDiff.cases.unreadable.make({ reason: "too_many_files" })],
]);

const said = (result: Awaited<ReturnType<typeof runDiff>>) => result.output[0]?.text ?? "";

const OWN = {
  provider: "claude",
  model: "claude-opus-5-5",
  effort: "high",
} satisfies ModelChoice;

const makeHost = (
  tier: SessionKind = "session",
  refusing = "",
  crew?: ReadonlyArray<Row>,
  unruled = false,
) => {
  const spawned: Array<{
    readonly id: string;
    readonly title: string;
    readonly prompt: string;
    readonly kind: SpawnKind;
    readonly model: ModelChoice;
    readonly words: number;
    readonly files: ReadonlyArray<string>;
    readonly sparse?: ReadonlyArray<string> | undefined;
  }> = [];

  const sent: Array<
    { readonly id: string; readonly key: string } & Parameters<SubagentHost["send"]>[1]
  > = [];

  const cancelled: Array<string> = [];

  const put: Array<readonly [string | ReadonlyArray<string>, boolean]> = [];

  const host: SubagentHost = {
    isCaptain: () => tier === "captain",
    unruled: () => unruled,
    own: () => OWN,
    subagentDefault: async () => undefined,
    spawn: async (_callId, tasks) =>
      tasks.map((task, index) => {
        const id = `sub_${index}`;

        if (task.title === refusing) {
          return { ok: false, title: task.title, reason: "ChatGPT isn't signed in." };
        }

        spawned.push({ id, ...task });

        return { ok: true, id, title: task.title, accepted: true };
      }),
    crew: async () =>
      crew ??
      spawned.map(
        (item) =>
          ({
            id: item.id,
            repo: "owner/repo",
            prompt: item.prompt,
            title: item.title,
            rev: 1,
            ui: Ui.cases.running_turn.make({}),
            updated: 1000,
            parent: "parent_1",
            kind: item.kind,
          }) satisfies Row,
      ),
    inspect: async (id) => {
      const found = spawned.find((item) => item.id === id);

      return found === undefined
        ? null
        : {
            id: found.id,
            title: found.title,
            state: "error",
            failure: Ui.cases.error.make({ cause: "clone", detail: "repo missing" }),
            model: found.model,
            backend: "paired runner studio",
            excerpt: "Done!",
          };
    },
    diff: async (id) => DIFFS.get(id) ?? null,
    read: async (id, { call }) =>
      id === "sub_gone"
        ? null
        : call === undefined
          ? { ok: true, state: "error", failure: "Out of quota", text: "#4 parent\nGo", before: 4 }
          : { ok: false, detail: `No call ${call} in this child's transcript.` },
    send: async (id, message, key) => {
      sent.push({ id, ...message, key });

      return { ok: true, detail: `Sent to ${id}.` };
    },
    review: async () => ({ ok: false, detail: "No pending question." }),
    cancel: async (id) => {
      cancelled.push(id);

      return { ok: true, detail: `Stopped ${id}.` };
    },
    settle: async (id, settled) => {
      put.push([id, settled]);

      return id === "sub_busy"
        ? { ok: false, detail: "Not settled: sub_busy is still working." }
        : { ok: true, detail: `${settled ? "Settled" : "Unsettled"} ${id}.` };
    },
  };

  return { host, spawned, sent, cancelled, put };
};

const member = (id: string, parent: string, kind: SessionKind, ui: Row["ui"], settled = false) =>
  ({
    id,
    repo: "owner/repo",
    prompt: `Do ${id}`,
    title: null,
    rev: 1,
    ui,
    updated: 1000,
    parent,
    kind,
    settled,
  }) satisfies Row;

const reminded = async (tier: SessionKind, unruled: boolean) => {
  const { host } = makeHost(tier, "", undefined, unruled);
  const result = await runSpawn(host, { title: "Scout", prompt: "Look around" }, "call_r");

  return result.output[0]?.text.includes("standing_rule");
};

describe("subagent tools", () => {
  it("refuses repository checks in a project-free crew before dispatch", async () => {
    const { host, spawned, sent } = makeHost();
    const check = "npm test";
    expect(
      (await runSpawn(host, { tasks: [{ title: "A", prompt: "test", check }] }, "one", true))
        .isError,
    ).toBe(true);
    expect(
      (await runSend(host, { id: "sub_0", message: "test", check }, "two", true)).isError,
    ).toBe(true);
    expect(spawned).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it("accepts a batch with overrides and rejects invalid nested tasks before dispatch", () => {
    const { host } = makeHost();
    const spawn = createSubagentTools(host).find((tool) => tool.name === "subagent_spawn");
    const { check } = compile(spawn?.parameters ?? false);
    const task = { title: "Review", prompt: "Check the diff", words: 0 };

    expect(check({ tasks: [task], sparse: ["src"] })).toBe(true);
    expect(check({ tasks: [{ ...task, model: "unknown" }] })).toBe(false);
    expect(check({ tasks: [{ ...task, sparse: ["../private"] }] })).toBe(false);
    expect(check({ tasks: [task, { title: "Missing prompt" }] })).toBe(false);
  });

  it("spawns single and batch subagents, inspects, sends, and cancels", async () => {
    const { host, spawned, sent, cancelled } = makeHost();

    const batch = await runSpawn(
      host,
      {
        tasks: [
          { title: "Audit auth", prompt: "Inspect auth.ts" },
          { title: "Fix tests", prompt: "Run vitest" },
        ],
      },
      "call_1",
    );

    expect(batch.isError).toBe(false);
    expect(spawned).toHaveLength(2);
    expect(batch.output[0]?.text).toContain("Spawned 2 subagents");

    const listed = await runStatus(host, {});

    expect(listed.output[0]?.text).toContain("Audit auth");
    expect(listed.output[0]?.text).toContain("Fix tests");

    const inspected = await runStatus(host, { id: "sub_0" });

    expect(inspected.output[0]?.text).toContain("Done!");
    expect(inspected.output[0]?.text).toContain("Command backend: paired runner studio");
    expect(inspected.output[0]?.text).toContain("Failure (clone): repo missing");
    expect(inspected.output[0]?.text).toContain(
      `Model: ${OWN.provider}/${OWN.model}, effort ${OWN.effort}`,
    );

    const delivered = await runSend(host, { id: "sub_0", message: "Also check logout" }, "call_2");

    expect(delivered.isError).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).toBe("send:call_2");

    const stopped = await runCancel(host, { id: "sub_1" });

    expect(stopped.isError).toBe(false);
    expect(cancelled).toEqual(["sub_1"]);
  });

  it("shows the whole crew as a tree in plain words, open rows first", async () => {
    const { host } = makeHost("captain", "", [
      member("th_old", "cap", "session", Ui.cases.pr_open.make({ number: 7, merged: true }), true),
      member("th_new", "cap", "session", Ui.cases.settled.make({})),
      member(
        "sub_ask",
        "th_new",
        "subagent",
        Ui.cases.running_command.make({ command: "pnpm test" }),
      ),
      member("sub_one", "cap", "subagent", Ui.cases.settled.make({})),
    ]);

    expect(said(await runStatus(host, {}))).toBe(
      [
        "- th_new · Do th_new · thread · idle",
        "  - sub_ask · Do sub_ask · subagent · running pnpm test",
        "- sub_one · Do sub_one · subagent · idle",
        "- th_old · Do th_old · thread · pull request #7 merged · settled",
      ].join("\n"),
    );
  });

  it("settles by default, unsettles when told, and passes a refusal on", async () => {
    const { host, put } = makeHost("captain");

    expect(said(await runSettle(host, { id: "sub_0" }))).toBe("Settled sub_0.");
    expect(said(await runSettle(host, { id: "sub_0", settled: false }))).toBe("Unsettled sub_0.");
    expect(await runSettle(host, { id: "sub_busy" })).toMatchObject({ isError: true });
    expect((await runSettle(host, { settled: true })).isError).toBe(true);
    expect(put).toStrictEqual([
      ["sub_0", true],
      ["sub_0", false],
      ["sub_busy", true],
    ]);
  });

  it("validates the entire settlement batch before asking Home once", async () => {
    const { host, put } = makeHost("captain");

    for (const args of [
      { ids: [] },
      { ids: [" ok ", "  "] },
      { id: "one", ids: ["two"] },
      { ids: Array.from({ length: 9 }, (_, i) => String(i)) },
    ]) {
      expect((await runSettle(host, args)).isError).toBe(true);
    }

    expect(put).toStrictEqual([]);
    expect((await runSettle(host, { ids: [" one ", "two"] })).isError).toBe(false);
    expect(put).toStrictEqual([[["one", "two"], true]]);
  });

  it("attaches the owner's latest message to a Thread, and to a Subagent only when asked", async () => {
    const { host, spawned } = makeHost("captain");

    const file = "a".repeat(32);

    await runSpawn(
      host,
      {
        tasks: [
          { title: "Thread", prompt: "Own it", kind: "thread" },
          { title: "Subagent", prompt: "Look" },
          { title: "Asked", prompt: "Look", words: 3, files: [file] },
          { title: "None", prompt: "Own it", kind: "thread", words: 0 },
        ],
      },
      "call_w",
    );
    await runSpawn(host, { title: "Single", prompt: "Go", words: 2, files: [file] }, "call_x");

    expect(spawned.map(({ title, words, files }) => ({ title, words, files }))).toStrictEqual([
      { title: "Thread", words: 1, files: [] },
      { title: "Subagent", words: 0, files: [] },
      { title: "Asked", words: 3, files: [file] },
      { title: "None", words: 0, files: [] },
      { title: "Single", words: 2, files: [file] },
    ]);
  });

  it("joins the running turn unless the message is told to queue", async () => {
    const { host, sent } = makeHost("captain");

    const file = "b".repeat(32);

    await runSend(host, { id: "sub_0", message: "Now" }, "call_1");
    await runSend(
      host,
      { id: "sub_0", message: "Later", delivery: "queue", words: 1, files: [file] },
      "call_2",
    );

    expect(sent).toStrictEqual([
      { id: "sub_0", message: "Now", delivery: "steer", words: 0, files: [], key: "send:call_1" },
      {
        id: "sub_0",
        message: "Later",
        delivery: "queue",
        words: 1,
        files: [file],
        key: "send:call_2",
      },
    ]);
  });

  it.each([
    ["too many words", { words: 21 }],
    ["part of a message", { words: 1.5 }],
    ["too many files", { files: Array.from({ length: 5 }, () => "a".repeat(32)) }],
    ["a path for a file", { files: ["../other/secret"] }],
  ])("refuses %s", async (_, extra) => {
    const { host, spawned, sent } = makeHost("captain");

    const started = await runSpawn(host, { title: "T", prompt: "Go", ...extra }, "call_1");

    const told = await runSend(host, { id: "sub_0", message: "Go", ...extra }, "call_2");

    expect([started.isError, told.isError]).toStrictEqual([true, true]);
    expect([spawned, sent]).toStrictEqual([[], []]);
  });

  it("gives each child its own model and effort, the call's, or the parent's", async () => {
    const { host, spawned } = makeHost("captain");

    const mixed = await runSpawn(
      host,
      {
        model: "gpt-6.2-sol",
        effort: "low",
        tasks: [
          {
            title: "Own",
            prompt: "Own it",
            model: "claude/claude-fable-5-2",
            effort: "max",
          },
          { title: "Call", prompt: "Use the call's model" },
        ],
      },
      "call_m",
    );

    await runSpawn(host, { title: "Bare", prompt: "Inherit" }, "call_n");
    await runSpawn(
      host,
      { title: "Near", prompt: "Go", model: "opencode-go/kimi-k3" },
      "call_near",
    );

    expect(mixed.isError).toBe(false);
    expect(mixed.output[0]?.text).toContain("Own · claude/claude-fable-5-2, effort max (started)");
    expect(spawned.map((each) => each.model)).toEqual([
      { provider: "claude", model: "claude-fable-5-2", effort: "max" },
      { provider: "chatgpt", model: "gpt-6.2-sol", effort: "low" },
      OWN,
      { provider: "opencode-go", model: "kimi-k3", effort: "max" },
    ]);
  });

  it("uses the saved default for Subagents but not Threads", async () => {
    const { host, spawned } = makeHost("captain");

    const saved = {
      provider: "chatgpt",
      model: "gpt-6.2-sol",
      effort: "low",
    } satisfies ModelChoice;

    await runSpawn(
      { ...host, subagentDefault: async () => saved },
      {
        tasks: [
          { title: "Scout", prompt: "Go" },
          { title: "Override", prompt: "Go", effort: "high" },
          { title: "Different model", prompt: "Go", model: "opencode-go/kimi-k3" },
          { title: "Thread", prompt: "Go", kind: "thread" },
        ],
      },
      "call_defaults",
    );

    expect(spawned.map(({ model }) => model)).toStrictEqual([
      saved,
      { ...saved, effort: "high" },
      { provider: "opencode-go", model: "kimi-k3", effort: "max" },
      OWN,
    ]);
  });

  it("spawns nothing for an effort the model doesn't take, and says which it does", async () => {
    const { host, spawned } = makeHost();

    const result = await runSpawn(
      host,
      { prompt: "Go", model: "opencode-go/kimi-k3", effort: "low" },
      "call_e",
    );

    expect(result.isError).toBe(true);
    expect(result.output[0]?.text).toBe("opencode-go/kimi-k3 has no effort low; it takes max.");
    expect(spawned).toHaveLength(0);
  });

  it("spawns nothing for a model raiden doesn't offer", async () => {
    const { host, spawned } = makeHost();

    const result = await runSpawn(host, { prompt: "Go", model: "gpt-1" }, "call_o");

    expect(result.isError).toBe(true);
    expect(result.output[0]?.text).toContain("Unknown model: gpt-1");
    expect(spawned).toHaveLength(0);
  });

  it("reports the children that were refused", async () => {
    const { host } = makeHost("session", "Locked");

    const some = await runSpawn(
      host,
      {
        tasks: [
          { title: "Locked", prompt: "Go" },
          { title: "Fine", prompt: "Go" },
        ],
      },
      "call_p",
    );

    const none = await runSpawn(host, { title: "Locked", prompt: "Go" }, "call_q");

    expect(some.isError).toBe(false);
    expect(some.output[0]?.text).toContain("Spawned 1 subagent.");
    expect(some.output[0]?.text).toContain("1 not started:\n- Locked: ChatGPT isn't signed in.");
    expect(none.isError).toBe(true);
  });

  it("spawns a subagent when no kind is given, from a captain or a thread", async () => {
    for (const tier of ["captain", "session"] as const) {
      const { host, spawned } = makeHost(tier);

      const result = await runSpawn(host, { title: "Scout", prompt: "Look around" }, "call_6");

      expect(result.isError).toBe(false);
      expect(result.output[0]?.text).toContain("Spawned 1 subagent");
      expect(spawned.map((item) => item.kind)).toStrictEqual(["subagent"]);
    }
  });

  it("reminds only a captain with no saved rule to save the owner's", async () => {
    expect(await reminded("captain", true)).toBe(true);
    expect(await reminded("captain", false)).toBe(false);
    expect(await reminded("session", true)).toBe(false);
  });

  it("lets a captain spawn threads and subagents, each task overriding the call's kind", async () => {
    const { host, spawned } = makeHost("captain");

    const single = await runSpawn(
      host,
      { title: "Auth", prompt: "Own auth", kind: "thread" },
      "call_7",
    );

    expect(single.output[0]?.text).toContain("Spawned 1 thread");

    const mixed = await runSpawn(
      host,
      {
        kind: "thread",
        tasks: [
          { title: "Billing", prompt: "Own billing" },
          { title: "Scout", prompt: "Look around", kind: "subagent" },
        ],
      },
      "call_8",
    );

    expect(mixed.output[0]?.text).toContain("Spawned 2 children");
    expect(spawned.map((item) => item.kind)).toStrictEqual(["session", "session", "subagent"]);

    const listed = await runStatus(host, {});

    expect(listed.output[0]?.text).toContain("Billing · thread");
    expect(listed.output[0]?.text).toContain("Scout · subagent");
  });

  it("refuses a thread from a thread and spawns nothing from the same batch", async () => {
    const { host, spawned } = makeHost("session");

    const result = await runSpawn(
      host,
      {
        tasks: [
          { title: "Scout", prompt: "Look around" },
          { title: "Auth", prompt: "Own auth", kind: "thread" },
        ],
      },
      "call_9",
    );

    expect(result.isError).toBe(true);
    expect(result.output[0]?.text).toBe("Only a Captain can spawn a Thread; use subagent instead.");
    expect(spawned).toHaveLength(0);
  });

  it("refuses an unknown kind", async () => {
    const { host, spawned } = makeHost("captain");

    const result = await runSpawn(
      host,
      { title: "Boss", prompt: "Lead", kind: "captain" },
      "call_10",
    );

    expect(result.isError).toBe(true);
    expect(spawned).toHaveLength(0);
  });

  it("reads a stored kind first, and the parent only when none was stored", () => {
    expect(kindOf(null, null)).toBe("session");
    expect(kindOf(null, "parent_1")).toBe("subagent");
    expect(kindOf("session", "captain_1")).toBe("session");
    expect(kindOf("captain", null)).toBe("captain");
  });
});

describe("reading tools", () => {
  it("puts the rev and every file before the patches, and says what is not shown", async () => {
    const { host } = makeHost("captain");

    const shown = await runDiff(host, { id: "sub_changed" });

    expect(shown.isError).toBe(false);
    expect(said(shown)).toBe(
      [
        "rev 0123456789ab against abc. The child is still working; this can change.",
        "2 files",
        "pnpm-lock.yaml +9000 -8000 (not shown; give its path)",
        "a.ts +2 -1",
        "",
        "Index: a.ts",
        "+one",
      ].join("\n"),
    );
    expect(said(await runDiff(host, { id: "sub_changed", path: "./other.ts" }))).toContain(
      "other.ts is not changed.",
    );
  });

  it("stays within 50 KB with a long file list", async () => {
    const { host } = makeHost("captain");

    const text = said(await runDiff(host, { id: "sub_many" }));

    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(50 * 1024);
    expect(text).toContain("2000 files");
    expect(text).toMatch(/\n… \d+ more files: list \d+\n/u);
  });

  it("lists every file once, the ones not shown first", async () => {
    const { host } = makeHost("captain");

    const first = said(await runDiff(host, { id: "sub_wide" }));

    const pages = [first];

    for (
      let next = /list (\d+)/u.exec(first)?.[1];
      next !== undefined;
      next = /: list (\d+)/u.exec(pages.at(-1) ?? "")?.[1]
    ) {
      pages.push(said(await runDiff(host, { id: "sub_wide", list: Number(next) })));
    }

    const rows = pages.flatMap((text) => text.match(/^src\S+ \+\d+ -0.*$/gmu) ?? []);

    const named = rows.filter((row) => row.endsWith("(not shown; give its path)"));

    expect(pages.length).toBeGreaterThan(2);
    expect(pages.every((text) => new TextEncoder().encode(text).length <= 50 * 1024)).toBe(true);
    expect(pages.slice(1).every((text) => !text.includes("xxxx"))).toBe(true);
    expect(rows).toHaveLength(LISTED.length);
    expect(new Set(rows)).toHaveLength(LISTED.length);
    expect(named).toHaveLength(LISTED.length - 10);
    expect(rows.slice(-10).some((row) => row.endsWith("path)"))).toBe(false);
  });

  it("tells clean, unreadable and not yours apart", async () => {
    const { host } = makeHost("captain");

    expect(said(await runDiff(host, { id: "sub_clean" }))).toBe("No changes against abc.");

    const full = await runDiff(host, { id: "sub_full" });

    expect(full.isError).toBe(true);
    expect(said(full)).toBe("The child's changes could not be read: too many files changed.");

    const gone = await runDiff(host, { id: "sub_gone" });

    expect(gone.isError).toBe(true);
    expect(said(gone)).toBe("No session with id sub_gone is below yours.");
    expect((await runDiff(host, {})).isError).toBe(true);
  });

  it("reads a page with the state, the failure and where to continue", async () => {
    const { host } = makeHost("captain");

    expect(said(await runRead(host, { id: "sub_0" }))).toBe(
      "State: error. Out of quota\n\n#4 parent\nGo\n\nOlder entries: before 4.",
    );

    const missing = await runRead(host, { id: "sub_0", call: "nope" });

    expect(missing.isError).toBe(true);
    expect((await runRead(host, { id: "sub_gone" })).isError).toBe(true);
    expect((await runRead(host, { id: "sub_0", before: -1 })).isError).toBe(true);
  });

  it("forwards normalized sparse paths and rejects parent traversal", async () => {
    const { host, spawned } = makeHost("captain");

    const ok = await runSpawn(
      host,
      {
        sparse: ["./src/session/", "/workspace/docs"],
        tasks: [
          { title: "One", prompt: "Inspect session" },
          { title: "Two", prompt: "Root only", sparse: ["."] },
        ],
      },
      "call_sparse",
    );

    expect(ok.isError).toBe(false);
    expect(spawned.map((item) => item.sparse)).toStrictEqual([["src/session", "docs"], ["."]]);

    const bad = await runSpawn(
      host,
      { title: "Escape", prompt: "Nope", sparse: ["../secret"] },
      "call_bad_sparse",
    );

    expect(bad.isError).toBe(true);
  });
});

it("resolves every task independently and rejects a forbidden mixed batch before any spawn", async () => {
  const options = {
    model: fc.constantFrom("claude/claude-opus-5-5", "chatgpt/gpt-6.2-sol"),
    effort: fc.constantFrom("low", "high"),
  };

  const task = fc.record(
    { kind: fc.constantFrom("thread", "subagent"), ...options },
    { requiredKeys: ["kind"] },
  );

  await fc.assert(
    fc.asyncProperty(
      fc.array(task, { minLength: 1, maxLength: 8 }),
      fc.record(options, { requiredKeys: [] }),
      fc.boolean(),
      fc.boolean(),
      async (items, overrides, captain, preference) => {
        const { model, effort: level } = overrides;
        const { host, spawned } = makeHost(captain ? "captain" : "session");

        const tasks = items.map((item, i) => ({
          ...item,
          title: String(i),
          prompt: "Check",
        }));

        const saved = {
          provider: "chatgpt",
          model: "gpt-6.2-sol",
          effort: "low",
        } satisfies ModelChoice;

        const result = await runSpawn(
          { ...host, subagentDefault: async () => (preference ? saved : undefined) },
          { tasks, ...overrides },
          "batch",
        );

        const forbidden = !captain && items.some((item) => item.kind === "thread");
        expect(result.isError).toBe(forbidden);
        expect(
          spawned.map((child) => [
            `${child.model.provider}/${child.model.model}`,
            child.model.effort,
            child.words,
          ]),
        ).toEqual(
          forbidden
            ? []
            : items.map((item) => [
                item.model ??
                  model ??
                  (preference && item.kind === "subagent"
                    ? "chatgpt/gpt-6.2-sol"
                    : "claude/claude-opus-5-5"),
                item.effort ?? level ?? (preference && item.kind === "subagent" ? "low" : "high"),
                item.kind === "thread" ? 1 : 0,
              ]),
        );
      },
    ),
    { numRuns: 120, seed: 33 },
  );
});
