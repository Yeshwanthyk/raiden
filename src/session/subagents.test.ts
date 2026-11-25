import { describe, expect, it } from "vitest";
import type { Row, SessionKind } from "../protocol/home.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { Ui } from "./state.ts";
import { kindOf, runCancel, runSend, runSpawn, runStatus } from "./subagents.ts";
import type { SpawnKind, SubagentHost } from "./subagents.ts";

const makeHost = (tier: SessionKind = "session", refusing = "") => {
  const spawned: Array<{
    readonly id: string;
    readonly title: string;
    readonly prompt: string;
    readonly kind: SpawnKind;
    readonly model: ModelChoice | undefined;
    readonly words: number;
    readonly files: ReadonlyArray<string>;
  }> = [];

  const sent: Array<
    { readonly id: string; readonly key: string } & Parameters<SubagentHost["send"]>[1]
  > = [];

  const cancelled: Array<string> = [];

  const host: SubagentHost = {
    isSubagent: () => tier === "subagent",
    isCaptain: () => tier === "captain",
    spawn: async (_callId, tasks) =>
      tasks.map((task, index) => {
        const id = `sub_${index}`;

        if (task.title === refusing) {
          return { ok: false, title: task.title, reason: "ChatGPT isn't signed in." };
        }

        spawned.push({ id, ...task });

        return { ok: true, id, title: task.title, accepted: true };
      }),
    children: async () =>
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
        : { id: found.id, title: found.title, state: "settled", excerpt: "Done!" };
    },
    send: async (id, message, key) => {
      sent.push({ id, ...message, key });

      return { ok: true, detail: `Sent to ${id}.` };
    },
    cancel: async (id) => {
      cancelled.push(id);

      return { ok: true, detail: `Stopped ${id}.` };
    },
  };

  return { host, spawned, sent, cancelled };
};

describe("subagent tools", () => {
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

    const delivered = await runSend(host, { id: "sub_0", message: "Also check logout" }, "call_2");

    expect(delivered.isError).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).toBe("send:call_2");

    const stopped = await runCancel(host, { id: "sub_1" });

    expect(stopped.isError).toBe(false);
    expect(cancelled).toEqual(["sub_1"]);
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

  it("gives each child its own model, the call's model, or none", async () => {
    const { host, spawned } = makeHost("captain");

    const mixed = await runSpawn(
      host,
      {
        model: "gpt-6.2-sol",
        tasks: [
          { title: "Own", prompt: "Own it", model: "chatgpt/gpt-6.2-astra" },
          { title: "Call", prompt: "Use the call's model" },
        ],
      },
      "call_m",
    );

    await runSpawn(host, { title: "Bare", prompt: "Inherit" }, "call_n");

    expect(mixed.isError).toBe(false);
    expect(spawned.map((each) => each.model)).toEqual([
      { provider: "chatgpt", model: "gpt-6.2-astra" },
      { provider: "chatgpt", model: "gpt-6.2-sol" },
      undefined,
    ]);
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

  it("refuses spawning grandchildren from inside a subagent", async () => {
    const { host, spawned } = makeHost("subagent");

    const result = await runSpawn(host, { title: "Nested", prompt: "Try to recurse" }, "call_3");

    expect(result.isError).toBe(true);
    expect(spawned).toHaveLength(0);
    expect(result.output[0]?.text).toContain("cannot spawn");
  });

  it("refuses a subagent asking for a thread or a batch", async () => {
    const { host, spawned } = makeHost("subagent");

    const thread = await runSpawn(
      host,
      { title: "Nested", prompt: "Try", kind: "thread" },
      "call_4",
    );

    const batch = await runSpawn(
      host,
      { tasks: [{ title: "Nested", prompt: "Try", kind: "subagent" }] },
      "call_5",
    );

    expect(thread.isError).toBe(true);
    expect(batch.isError).toBe(true);
    expect(spawned).toHaveLength(0);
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
