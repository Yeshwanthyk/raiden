import { CODEMODE_OPTIONS_PREFIX, parseCodemodeSource } from "@earendil-works/pi-codemode/source";
import { Schema } from "effect";
import { within } from "../core/within.ts";
import { hook, LiveDoc, ToolTask } from "@earendil-works/pi-durable";
import type { ToolHooks, ToolRegistration } from "@earendil-works/pi-durable";
import { fail } from "./result.ts";
import { AUTOMATION_FOLLOW } from "./words.ts";

const READS = new Set([
  "memory_zoom",
  "memory_recall",
  "subagent_read",
  "subagent_diff",
  "subagent_status",
  "subagent_snapshot",
]);

const DIRECT = new Set([
  "optmem",
  "standing_rule",
  "codemode",
  "skill",
  "ask_owner",
  "track_work",
  "post_brief",
  "html_render",
  "automation",
  "watch_sources",
  "subagent_spawn",
  "subagent_send",
  "subagent_decide",
  "subagent_cancel",
  "subagent_settle",
]);

const LOCAL = new Set(["read", "ls", "find", "grep", "write", "edit", "delete"]);

const FOLLOW_TOOLS = new Set([
  ...READS,
  "read",
  "ls",
  "find",
  "grep",
  "ask_owner",
  "report",
  "post_brief",
]);

const beforeFollowTool: ToolHooks["beforeTool"] = async (call, api, context) => {
  if (call.parent === undefined && FOLLOW_TOOLS.has(call.name)) {
    return;
  }

  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const first = live?.run?.first;

  if (first === undefined) {
    return;
  }

  const query = { minEntryId: first, order: "ascending" } as const;
  let page = await api.entries(query, 64, undefined, context);

  for (;;) {
    if (page.items.some(({ kind }) => kind === AUTOMATION_FOLLOW)) {
      return { block: "Automation follow-ups can only read, ask, report, or post a brief." };
    }

    if (page.next === undefined) {
      return;
    }

    page = await api.entries(query, 64, page.next, context);
  }
};

export const followSupervisor = hook(ToolTask, { beforeTool: beforeFollowTool });

export const permitted = (name: string, nested: boolean, local: boolean) =>
  READS.has(name) || (!nested && (DIRECT.has(name) || (local && LOCAL.has(name))));

const readCode = Schema.decodeUnknownSync(Schema.String);

export const boundedScript = (input: string) => {
  const { code, options } = parseCodemodeSource(input);

  const limits = {
    timeout_ms: Math.min(5000, options.timeoutMs ?? 5000),
    max_output_tokens: Math.min(4000, options.maxOutputTokens ?? 4000),
  };

  return `${CODEMODE_OPTIONS_PREFIX} ${JSON.stringify(limits)}\n${code}`;
};

export const supervisor = (active: () => boolean, local: () => boolean) =>
  hook(ToolTask, {
    beforeTool: (call) => {
      if (!active()) {
        return;
      }

      if (!permitted(call.name, call.parent !== undefined, local())) {
        return {
          block:
            "Delegate work to a Thread. Captain scripts can only inspect crew status, evidence and memory.",
        };
      }

      if (
        call.parent !== undefined &&
        !/^c[1-8]$/u.test(call.id.slice(call.parent.callId.length + 1))
      ) {
        return {
          block:
            "A Captain script can inspect at most eight times. Use subagent_snapshot for several children.",
        };
      }

      if (call.name === "codemode") {
        return { arguments: { code: boundedScript(readCode(call.arguments["code"])) } };
      }
    },
  });

const INSPECT_MS = 3000;

export const supervisionTools = (tools: ReadonlyArray<ToolRegistration>, local: boolean) =>
  tools.flatMap<ToolRegistration>((tool) => {
    if (!permitted(tool.name, false, local)) {
      return [];
    }

    if (!READS.has(tool.name)) {
      return [{ ...tool, callers: ["model"] }];
    }

    return [
      {
        ...tool,
        execute: async (args, api, context) =>
          within(tool.execute(args, api, context), INSPECT_MS).catch(() =>
            fail(
              "Inspection unavailable. Use the last published crew state and wait for a report.",
            ),
          ),
      },
    ];
  });
