import { describe, expect, it } from "vitest";
import type { Row } from "../protocol/home.ts";
import { Ui } from "./state.ts";
import { runCancel, runSend, runSpawn, runStatus } from "./subagents.ts";
import type { SubagentHost } from "./subagents.ts";

const makeHost = (subagent = false) => {
  const spawned: Array<{ readonly id: string; readonly title: string; readonly prompt: string }> =
    [];

  const sent: Array<{ readonly id: string; readonly message: string; readonly key: string }> = [];

  const cancelled: Array<string> = [];

  const host: SubagentHost = {
    isSubagent: () => subagent,
    spawn: async (_callId, tasks) =>
      tasks.map((task, index) => {
        const id = `sub_${index}`;

        spawned.push({ id, title: task.title, prompt: task.prompt });

        return { id, title: task.title, accepted: true };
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
            kind: "subagent",
          }) satisfies Row,
      ),
    inspect: async (id) => {
      const found = spawned.find((item) => item.id === id);

      return found === undefined
        ? null
        : { id: found.id, title: found.title, state: "settled", excerpt: "Done!" };
    },
    send: async (id, message, key) => {
      sent.push({ id, message, key });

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
    const { host, spawned, sent, cancelled } = makeHost(false);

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

  it("refuses spawning grandchildren from inside a subagent", async () => {
    const { host, spawned } = makeHost(true);

    const result = await runSpawn(host, { title: "Nested", prompt: "Try to recurse" }, "call_3");

    expect(result.isError).toBe(true);
    expect(spawned).toHaveLength(0);
    expect(result.output[0]?.text).toContain("cannot spawn");
  });
});
