import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import type { Box } from "../box/object.ts";
import type { BoxRow } from "../protocol/box.ts";
import type { BoxesHost } from "./boxes.ts";
import type { Runner } from "./exec.ts";
import {
  createBoxesHost,
  createBoxesSection,
  createBoxTools,
  MAX_BOXES_SECTION_CHARS,
} from "./boxes.ts";

const REPO = "acme/section";

const CUT = "cut to fit; box_list shows each Box in full";

const rowOf = (name: string, text: Partial<Pick<BoxRow, "description" | "guide">> = {}) =>
  ({
    id: `box_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
    repo: REPO,
    name,
    kind: "container",
    description: "",
    setup: "",
    command: "",
    port: 5173,
    updated: 0,
    guide: "",
    projects: [],
    ...text,
  }) satisfies BoxRow;

const memory = () => {
  const kept = new Map<string, ReadonlyArray<string>>();

  return {
    get: (key: string) => kept.get(key),
    put: (key: string, value: ReadonlyArray<string>) => void kept.set(key, value),
  };
};

const listing = (rows: ReadonlyArray<BoxRow>) => ({
  ...createBoxesHost(
    () => REPO,
    env,
    () => ({ kind: "session", session: "reader" }),
    () => undefined,
    memory(),
  ),
  list: async () => rows,
  calls: async () => ({ ok: true, calls: [] }) as const,
  pageErrors: async () => [],
});

const sectionOf = async (rows: ReadonlyArray<BoxRow>) =>
  (await createBoxesSection(listing(rows)).render()) ?? "";

const guideOf = (section: string, name: string) =>
  new RegExp(`^- ${name} .*\\n {4}guide: (g*)`, "mu").exec(section)?.[1] ?? "";

describe("the project_boxes section", () => {
  it("stays within its cap, keeps every Box it can by name, and says when it cuts", async () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      rowOf(`box-${index}`, { guide: `${index}:`.padEnd(2000, "g") }),
    );

    const section = await sectionOf(rows);

    expect(section.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);

    for (let index = 0; index < 12; index += 1) {
      expect(section).toContain(`- box-${index} (box_`);
      expect(section).toContain(`guide: ${index}:gggg`);
    }

    expect(section).toContain(CUT);

    const [list] = createBoxTools(listing(rows));

    const { output } = await list.execute();

    expect(output.map((part) => part.text).join("\n")).toContain("7:".padEnd(2000, "g"));

    const crowded = await sectionOf([
      ...rows,
      ...Array.from({ length: 48 }, (_, index) =>
        rowOf(`box-${index + 12}`, { guide: "g".repeat(2000) }),
      ),
    ]);

    expect(crowded.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);
    expect(crowded).toContain(CUT);
  });

  it("keeps short Boxes whole and gives long guides the room they leave", async () => {
    const short = Array.from({ length: 10 }, (_, index) =>
      rowOf(`short-${index}`, { description: `Short notes ${index}`, guide: `Check ${index}.` }),
    );

    const section = await sectionOf([
      ...[0, 1, 2].map((index) => rowOf(`long-${index}`, { guide: "g".repeat(2000) })),
      ...short,
    ]);

    expect(section.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);
    expect(section.length).toBeGreaterThan(5400);

    for (const box of short) {
      expect(section).toContain(
        `- ${box.name} (${box.id}) · home ${REPO} · port 5173 · ${box.description}\n    guide: ${box.guide}\n`,
      );
    }

    const guides = [0, 1, 2].map((index) => guideOf(section, `long-${index}`).length);

    expect(new Set(guides).size).toBe(1);
    expect(Math.min(...guides)).toBeGreaterThan(1000);
    expect(section).toContain(CUT);
  });

  it("drops no short Box while it still fits beside cut ones", async () => {
    const section = await sectionOf([
      ...Array.from({ length: 60 }, (_, index) => rowOf(`b${index}`)),
      rowOf("long", { guide: "g".repeat(2000) }),
    ]);

    expect(section.length).toBeLessThanOrEqual(MAX_BOXES_SECTION_CHARS);
    expect(section.match(/^- b\d+ \(box_\w+\) · home acme\/section · port 5173$/gmu)).toHaveLength(
      60,
    );
    expect(guideOf(section, "long").length).toBeGreaterThan(100);
    expect(section).toContain(CUT);
  });

  it("shows guides in full when they fit", async () => {
    const section = await sectionOf([
      rowOf("one", { guide: "a".repeat(2000) }),
      rowOf("two", { guide: "b".repeat(2000) }),
    ]);

    expect(section).toContain("a".repeat(2000));
    expect(section).toContain("b".repeat(2000));
    expect(section).not.toContain("cut to fit");
  });
});

const Arguments = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json));

const execWith = (host: BoxesHost) => {
  const tool = createBoxTools(host).find(({ name }) => name === "box_exec");

  if (tool === undefined) {
    throw new Error("box_exec is missing");
  }

  return async (args: typeof Schema.Json.Type) => {
    const checked: unknown = validateToolArguments(tool, {
      type: "toolCall",
      id: "call",
      name: tool.name,
      arguments: Arguments(args),
    });

    const { output, isError } = await tool.execute(checked);

    return { text: output.map((part) => part.text).join("\n"), isError };
  };
};

const execIn = (host: ReturnType<typeof listing>) => {
  const ran: Array<ReadonlyArray<string | undefined>> = [];

  const exec = execWith({
    ...host,
    exec: async (ref, command, cwd) => {
      ran.push([ref, command, cwd]);

      return { ok: true, result: { exit: 0, output: "done" } } as const;
    },
  });

  return { exec, ran };
};

describe("box_exec without a Box", () => {
  it("runs in the project's only Box", async () => {
    const only = rowOf("board");
    const { exec, ran } = execIn(listing([only]));

    expect(await exec({ command: "ls", cwd: "app" })).toStrictEqual({
      text: "done\n[exit 0]",
      isError: false,
    });
    expect(ran).toStrictEqual([[only.id, "ls", "app"]]);
  });

  it("runs nothing and names every Box when there are two, of any kind", async () => {
    const board = rowOf("board");
    const notes = { ...rowOf("notes"), kind: "linux" as const };
    const { exec, ran } = execIn(listing([board, notes]));

    expect(await exec({ command: "ls" })).toStrictEqual({
      text: `Nothing ran: box is missing and this project has 2 Boxes:
- board (${board.id}) · container
- notes (${notes.id}) · linux
Call box_exec again with the Box you mean, for example {"box":"board","command":"ls"}.`,
      isError: true,
    });
    expect(ran).toStrictEqual([]);

    await exec({ box: "notes", command: "ls" });

    expect(ran).toStrictEqual([["notes", "ls", undefined]]);
  });

  it("runs nothing when there is none", async () => {
    const { exec, ran } = execIn(listing([]));

    expect(await exec({ command: "ls" })).toStrictEqual({
      text: "No Boxes are owned by or shared with this project yet. Use box_create to create one.",
      isError: true,
    });
    expect(ran).toStrictEqual([]);
  });

  it("counts a Box shared from another project", async () => {
    const home = env.Home.getByName("owner");
    const created = await home.createBox({ repo: "acme/exec-home", name: "shared" });

    if (!created.ok) {
      throw new Error(created.reason);
    }

    const { list } = createBoxesHost(
      () => "acme/exec-guest",
      env,
      () => ({ kind: "session", session: "reader" }),
      () => undefined,
      memory(),
    );

    const { exec, ran } = execIn({ ...listing([]), list });

    expect((await exec({ command: "ls" })).isError).toBe(true);

    const answer = await SELF.fetch(`https://raiden.test/api/boxes/${created.box.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projects: ["acme/exec-guest"] }),
    });

    expect(answer.status).toBe(200);
    expect((await exec({ command: "ls" })).isError).toBe(false);
    expect(ran).toStrictEqual([[created.box.id, "ls", undefined]]);
  });

  it("still rejects a missing command and fields it does not have", async () => {
    const { exec, ran } = execIn(listing([rowOf("board")]));

    await expect(exec({ box: "board" })).rejects.toThrow("command: missing");
    await expect(exec({ command: "ls", code: "ls" })).rejects.toThrow("code: unknown field");
    expect(ran).toStrictEqual([]);
  });
});

const made = async (repo: string, name: string) => {
  const created = await env.Home.getByName("owner").createBox({ repo, name });

  if (!created.ok) {
    throw new Error(created.reason);
  }

  return created.box;
};

const share = async (id: string, projects: ReadonlyArray<string>) => {
  const answer = await SELF.fetch(`https://raiden.test/api/boxes/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ projects }),
  });

  expect(answer.status).toBe(200);
};

const session = (repo: string, kv = memory()) => {
  const host = createBoxesHost(
    () => repo,
    env,
    () => ({ kind: "session", session: "reader" }),
    () => undefined,
    kv,
  );

  return { host, exec: execWith(host) };
};

describe("box_exec without a Box, among several", () => {
  it("runs in the one Box this session has used, says so, and survives a restart", async () => {
    const repo = "acme/used-one";
    const board = await made(repo, "board");
    const notes = await made(repo, "notes");
    const kv = memory();
    const { host, exec } = session(repo, kv);

    expect((await exec({ command: "ls" })).text).toContain("Nothing ran: box is missing");

    await exec({ box: "typo", command: "ls" });

    expect(host.used()).toStrictEqual([]);

    await exec({ box: "board", command: "ls" });
    await exec({ box: board.id, command: "ls" });

    expect(host.used()).toStrictEqual([board.id]);

    for (const run of [exec, session(repo, kv).exec]) {
      expect((await run({ command: "ls" })).text).toBe(
        `This stage has no containers.\n[Box board (${board.id}): the only one this session has used]`,
      );
    }

    await host.sql(notes.name, "SELECT 1", []);

    expect((await session(repo, kv).exec({ command: "ls" })).text).toContain(
      "Nothing ran: box is missing",
    );
  });

  it("counts a Box this session created as used", async () => {
    const repo = "acme/used-created";
    const board = await made(repo, "board");
    const { host, exec } = session(repo);

    expect(await host.create({ name: "board" })).toMatchObject({ ok: false });
    expect(host.used()).toStrictEqual([]);

    const notes = await host.create({ name: "notes" });

    expect.assert(notes.ok);
    expect((await exec({ command: "ls" })).text).toContain(`[Box notes (${notes.box.id})`);

    const other = session(repo);

    await other.exec({ box: "board", command: "ls" });

    expect((await other.exec({ command: "ls" })).text).toContain(`[Box board (${board.id})`);

    await other.host.create({ name: "tracker" });

    expect(await other.exec({ command: "ls" })).toMatchObject({
      isError: true,
      text: expect.stringContaining("this project has 3 Boxes"),
    });
  });

  it("counts a Box this session served from as used", async () => {
    const repo = "acme/used-served";
    const board = await made(repo, "board");
    const notes = await made(repo, "notes");
    const { host } = session(repo);

    await host.serve("board", {});

    expect(host.used()).toStrictEqual([board.id]);

    await host.serve("notes", {});

    expect(host.used()).toStrictEqual([board.id, notes.id]);
  });

  it("asks again once that Box was deleted", async () => {
    const repo = "acme/used-gone";
    const board = await made(repo, "board");
    await made(repo, "notes");
    await made(repo, "tracker");
    const { exec } = session(repo);

    await exec({ box: "board", command: "ls" });
    await SELF.fetch(`https://raiden.test/api/boxes/${board.id}`, { method: "DELETE" });

    expect(await exec({ command: "ls" })).toMatchObject({
      isError: true,
      text: expect.stringContaining("this project has 2 Boxes"),
    });
  });

  it("asks again once that Box is no longer shared with the project", async () => {
    const repo = "acme/used-guest";
    const lent = await made("acme/used-home", "lent");
    await share(lent.id, [repo]);
    await made(repo, "notes");
    await made(repo, "tracker");
    const { exec } = session(repo);

    await exec({ box: "lent", command: "ls" });

    expect((await exec({ command: "ls" })).text).toContain(`[Box lent (${lent.id})`);

    await share(lent.id, []);

    expect((await exec({ command: "ls" })).text).toContain("this project has 2 Boxes");
  });
});

const sandboxed = (box: Box) => {
  const ran: Array<{ readonly command: string; readonly timeoutMs: number | undefined }> = [];
  const began = Promise.withResolvers<void>();
  const killed = Promise.withResolvers<void>();

  const exec: Runner = async (command, { timeoutMs }) => {
    ran.push({ command, timeoutMs });
    began.resolve();

    return {
      id: command,
      kill: async () => killed.resolve(),
      async *events() {
        yield { name: "stdout", value: "up" };
        await killed.promise;
        yield { name: "exit", code: 0, stopped: { by: "turn" } };
      },
    };
  };

  Object.assign(box, {
    openSandbox: () =>
      Option.some({
        push: async () => 0,
        installed: async () => true,
        pull: async () => undefined,
        exec,
      }),
  });

  return { ran, began: began.promise };
};

const execTool = (repo: string) => {
  const tool = createBoxTools(session(repo).host).find(({ name }) => name === "box_exec");

  expect.assert(tool !== undefined);

  return tool;
};

describe("stopping box_exec", () => {
  it("passes the limit to the Box and stops that command there with the turn", async () => {
    const { id } = await made("acme/stop-running", "board");
    const stub = env.Box.getByName(id);
    const at = await runInDurableObject(stub, async (box) => sandboxed(box));
    const turn = new AbortController();

    const running = execTool("acme/stop-running").execute(
      { box: "board", command: "sleep 9", timeoutMs: 5000 },
      undefined,
      { abortSignal: turn.signal },
    );

    await runInDurableObject(stub, async () => at.began);
    turn.abort();

    expect(await running).toStrictEqual({
      output: [{ type: "text", text: "up\n[stopped: the turn was stopped]\n[exit 0]" }],
      isError: true,
    });
    expect(at.ran).toStrictEqual([{ command: "sleep 9", timeoutMs: 5000 }]);
  });

  it("starts nothing for a turn that already stopped", async () => {
    const { id } = await made("acme/stop-before", "board");
    const at = await runInDurableObject(env.Box.getByName(id), async (box) => sandboxed(box));

    expect(
      await execTool("acme/stop-before").execute({ box: "board", command: "ls" }, undefined, {
        abortSignal: AbortSignal.abort(),
      }),
    ).toStrictEqual({
      output: [{ type: "text", text: "Nothing ran: the turn was stopped." }],
      isError: true,
    });
    expect(at.ran).toStrictEqual([]);
  });

  it("refuses a limit past the maximum", async () => {
    const { exec, ran } = execIn(listing([rowOf("board")]));

    await expect(exec({ command: "ls", timeoutMs: 600_001 })).rejects.toThrow("timeoutMs");
    expect(ran).toStrictEqual([]);
  });

  it("asks the harness to keep the end of long output", () => {
    expect(execTool(REPO)).toMatchObject({ outputLimits: { retain: "tail" } });
  });
});
