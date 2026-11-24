import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import type { Row, SessionKind } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";

export type SubagentSummary = {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly excerpt: string;
};

export type SpawnKind = Exclude<SessionKind, "captain">;

export type SubagentHost = {
  readonly isSubagent: () => boolean;
  readonly isCaptain: () => boolean;
  readonly spawn: (
    callId: string,
    tasks: ReadonlyArray<{
      readonly title: string;
      readonly prompt: string;
      readonly kind: SpawnKind;
    }>,
  ) => Promise<
    ReadonlyArray<{ readonly id: string; readonly title: string; readonly accepted: boolean }>
  >;
  readonly children: () => Promise<ReadonlyArray<Row>>;
  readonly inspect: (childId: string) => Promise<SubagentSummary | null>;
  readonly send: (
    childId: string,
    message: string,
    key: string,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly cancel: (childId: string) => Promise<{ readonly ok: boolean; readonly detail: string }>;
};

const MAX_BATCH = 8;

const text = (value: string) => ({
  output: [{ type: "text" as const, text: value }],
  isError: false,
});

const failed = (value: string) => ({
  output: [{ type: "text" as const, text: value }],
  isError: true,
});

const NOUN = {
  captain: "captain",
  session: "thread",
  subagent: "subagent",
} as const satisfies Record<SessionKind, string>;

export const kindOf = (kind: SessionKind | null, parent: string | null) =>
  kind ?? (parent === null ? "session" : "subagent");

export const nounOf = (row: Row) => NOUN[row.kind ?? "subagent"];

const formatRow = (row: Row) =>
  `- ${row.id} · ${row.title ?? firstLine(row.prompt)} · ${nounOf(row)} · ${row.ui._tag}`;

const SpawnAs = Schema.Literals(["thread", "subagent"]);

const KIND = {
  thread: "session",
  subagent: "subagent",
} as const satisfies Record<typeof SpawnAs.Type, SpawnKind>;

const SpawnTask = Schema.Struct({
  title: Schema.String.check(Schema.isMaxLength(80)),
  prompt: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
  kind: Schema.optional(SpawnAs),
});

const SpawnArgs = Schema.Struct({
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  prompt: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
  kind: Schema.optional(SpawnAs),
  tasks: Schema.optional(Schema.Array(SpawnTask).check(Schema.isMaxLength(MAX_BATCH))),
});

const StatusArgs = Schema.Struct({
  id: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});

const SendArgs = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  message: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
});

const CancelArgs = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
});

const spawnOf = Schema.decodeUnknownOption(SpawnArgs);

const statusOf = Schema.decodeUnknownOption(StatusArgs);

const sendOf = Schema.decodeUnknownOption(SendArgs);

const cancelOf = Schema.decodeUnknownOption(CancelArgs);

export const runSpawn = async (
  host: SubagentHost,
  args: Parameters<typeof spawnOf>[0],
  callId: string,
) => {
  if (host.isSubagent()) {
    return failed("Subagents cannot spawn further children.");
  }

  const decoded = spawnOf(args);

  if (Option.isNone(decoded)) {
    return failed("Invalid subagent_spawn arguments.");
  }

  const params = decoded.value;

  const list =
    params.tasks !== undefined && params.tasks.length > 0
      ? params.tasks.slice(0, MAX_BATCH)
      : params.prompt !== undefined && params.prompt.trim() !== ""
        ? [
            {
              title: params.title?.trim() || firstLine(params.prompt).slice(0, 50),
              prompt: params.prompt,
              kind: params.kind,
            },
          ]
        : [];

  if (list.length === 0) {
    return failed("Provide either `prompt` or a non-empty `tasks` array.");
  }

  const tasks = list.map((task) => ({
    title: task.title,
    prompt: task.prompt,
    kind: KIND[task.kind ?? params.kind ?? "subagent"],
  }));

  if (!host.isCaptain() && tasks.some((task) => task.kind === "session")) {
    return failed("Only a Captain can spawn a Thread; use subagent instead.");
  }

  const spawned = await host.spawn(callId, tasks);

  const [first] = tasks;

  const noun =
    first !== undefined && tasks.every((task) => task.kind === first.kind)
      ? `${NOUN[first.kind]}${spawned.length === 1 ? "" : "s"}`
      : "children";

  const lines = spawned.map(
    (item) => `- ${item.id} · ${item.title} (${item.accepted ? "started" : "already started"})`,
  );

  return text(
    `Spawned ${spawned.length} ${noun}. Each will report back automatically when done:\n${lines.join("\n")}`,
  );
};

export const runStatus = async (host: SubagentHost, args: Parameters<typeof statusOf>[0]) => {
  const decoded = statusOf(args);

  if (Option.isNone(decoded)) {
    return failed("Invalid subagent_status arguments.");
  }

  const id = decoded.value.id?.trim();

  if (id !== undefined && id !== "") {
    const info = await host.inspect(id);

    if (info === null) {
      return failed(`No direct child found with id ${id}.`);
    }

    return text(
      `${info.title} (${info.id})\nState: ${info.state}\n\n${info.excerpt || "No output yet."}`,
    );
  }

  const rows = await host.children();

  if (rows.length === 0) {
    return text("No children spawned in this session yet.");
  }

  return text(rows.map(formatRow).join("\n"));
};

export const runSend = async (
  host: SubagentHost,
  args: Parameters<typeof sendOf>[0],
  callId: string,
) => {
  const decoded = sendOf(args);

  if (Option.isNone(decoded)) {
    return failed("Provide `id` and `message`.");
  }

  const result = await host.send(decoded.value.id.trim(), decoded.value.message, `send:${callId}`);

  return result.ok ? text(result.detail) : failed(result.detail);
};

export const runCancel = async (host: SubagentHost, args: Parameters<typeof cancelOf>[0]) => {
  const decoded = cancelOf(args);

  if (Option.isNone(decoded)) {
    return failed("Provide `id`.");
  }

  const result = await host.cancel(decoded.value.id.trim());

  return result.ok ? text(result.detail) : failed(result.detail);
};

export const createSubagentTools = (host: SubagentHost) => {
  const spawnTool: ToolRegistration = {
    name: "subagent_spawn",
    description:
      "Spawn one or more child sessions on isolated branches of this repository: kind subagent (default) for a focused scout or worker task, or kind thread, which only a Captain can spawn, for a workstream that can spawn its own subagents. They run asynchronously and automatically wake you with their report when they finish — do not poll in a loop.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short 2-6 word label for a single child." },
        prompt: {
          type: "string",
          description: "Self-contained instructions for a single child.",
        },
        kind: {
          type: "string",
          enum: SpawnAs.literals,
          description: "What to spawn; also the default for tasks that set none.",
        },
        tasks: {
          type: "array",
          description: "Up to 8 independent tasks to spawn in parallel on isolated branches.",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              prompt: { type: "string" },
              kind: { type: "string", enum: SpawnAs.literals },
            },
            required: ["title", "prompt"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runSpawn(host, args, api.callId),
  };

  const statusTool: ToolRegistration = {
    name: "subagent_status",
    description:
      "Inspect the state and latest compact report of your direct children without polling or pulling full transcripts.",
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Optional child id for a detailed excerpt; omit to list all.",
        },
      },
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runStatus(host, args),
  };

  const sendTool: ToolRegistration = {
    name: "subagent_send",
    description: "Send a follow-up or steering message to a direct child thread or subagent.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Direct child id." },
        message: { type: "string", description: "Follow-up or steering instruction." },
      },
      required: ["id", "message"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runSend(host, args, api.callId),
  };

  const cancelTool: ToolRegistration = {
    name: "subagent_cancel",
    description: "Stop a direct child thread's or subagent's running turn and sandbox.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Direct child id to stop." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runCancel(host, args),
  };

  return [spawnTool, statusTool, sendTool, cancelTool] satisfies ReadonlyArray<ToolRegistration>;
};
