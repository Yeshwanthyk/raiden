import { Option, Schema } from "effect";
import { sizeOf } from "../read.ts";
import type { MemoryItem } from "./project.ts";

export const MAX_CHECKPOINT_TOKENS = 4096;

const MIN_CHECKPOINT_TOKENS = 1024;

const REF_PATTERN = /\[#(\d+)\]/gu;

export const extractRefs = (text: string) => {
  const refs = new Set<number>();

  for (const match of text.matchAll(REF_PATTERN)) {
    const raw = match[1];

    if (raw !== undefined) {
      const parsed = Number.parseInt(raw, 10);

      if (Number.isSafeInteger(parsed) && parsed > 0) {
        refs.add(parsed);
      }
    }
  }

  return [...refs].toSorted((left, right) => left - right);
};

export const estimateTokens = (text: string) => Math.ceil(sizeOf(text) / 4);

export type BudgetInput = {
  readonly contextWindow: number;
  readonly reserveTokens: number;
  readonly keepRecentTokens: number;
  readonly overheadTokens?: number;
};

export const checkpointBudget = (input: BudgetInput) => {
  const overhead = input.overheadTokens ?? 4096;

  const available = input.contextWindow - input.reserveTokens - input.keepRecentTokens - overhead;

  return Math.min(MAX_CHECKPOINT_TOKENS, Math.max(MIN_CHECKPOINT_TOKENS, available));
};

export type ValidationInput = {
  readonly body: string;
  readonly scopeStartId: number;
  readonly firstKeptId: number;
  readonly visibleIds: ReadonlySet<number>;
  readonly maxTokens: number;
};

export type ValidationResult =
  | {
      readonly ok: true;
      readonly tokens: number;
      readonly refs: ReadonlyArray<number>;
    }
  | {
      readonly ok: false;
      readonly reason: "empty" | "over_budget" | "invalid_ref";
      readonly badRefs?: ReadonlyArray<number>;
    };

export const validateCheckpoint = (input: ValidationInput) => {
  const trimmed = input.body.trim();

  if (trimmed === "") {
    return { ok: false, reason: "empty" } as const satisfies ValidationResult;
  }

  const tokens = estimateTokens(trimmed);

  if (tokens > input.maxTokens) {
    return { ok: false, reason: "over_budget" } as const satisfies ValidationResult;
  }

  const refs = extractRefs(trimmed);

  const badRefs = refs.filter(
    (ref) => ref < input.scopeStartId || ref >= input.firstKeptId || !input.visibleIds.has(ref),
  );

  if (badRefs.length > 0) {
    return { ok: false, reason: "invalid_ref", badRefs } as const satisfies ValidationResult;
  }

  return { ok: true, tokens, refs } as const satisfies ValidationResult;
};

const encoder = new TextEncoder();

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const headOf = (text: string, most: number) => {
  const bytes = new Uint8Array(most);

  return decoder.decode(bytes.subarray(0, encoder.encodeInto(text, bytes).written));
};

const CONTINUED = 0b1000_0000;

const tailOf = (text: string, most: number) => {
  const bytes = encoder.encode(text.slice(-most));

  let start = Math.max(0, bytes.length - most);

  while (((bytes[start] ?? 0) & 0b1100_0000) === CONTINUED) {
    start += 1;
  }

  return decoder.decode(bytes.subarray(start));
};

const ELLIPSIS = "…";

const clip = (text: string, most: number, end: "head" | "tail") => {
  if (sizeOf(text) <= most) {
    return text;
  }

  const room = Math.max(0, most - sizeOf(ELLIPSIS));

  return end === "head"
    ? `${headOf(text, room).trimEnd()}${ELLIPSIS}`
    : `${ELLIPSIS}${tailOf(text, room).trimStart()}`;
};

const quoted = (text: string) =>
  text.replaceAll(REF_PATTERN, "#$1").replaceAll(/\s+/gu, " ").trim();

const GOAL_BYTES = 2400;

const OWNER_BYTES = 480;

const LINE_BYTES = 220;

const MIN_TEXT_BYTES = 24;

export const CHANGES: ReadonlySet<string> = new Set(["write", "edit", "delete"]);

export const COMMANDS: ReadonlySet<string> = new Set([
  "container",
  "shell",
  "serve",
  "box_exec",
  "box_serve",
]);

export const FAILED = "[tool error]";

export const MISSING = "[missing tool result]";

const didFail = (item: MemoryItem) => item.text.startsWith(FAILED);

const isMissing = (item: MemoryItem) => item.text.startsWith(MISSING);
const ARGUMENT = /([a-z]+)=("[^"\\]*(?:\\.[^"\\]*)*")|"[^"\\]*(?:\\.[^"\\]*)*"/gu;

const KEPT_ARGUMENTS: ReadonlySet<string> = new Set(["path", "command", "cwd", "box", "port"]);

const decodeArgument = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

const argumentsOf = (call: MemoryItem) => {
  const found = new Map<string, string>();

  for (const [, name, raw] of call.text.matchAll(ARGUMENT)) {
    if (name !== undefined && KEPT_ARGUMENTS.has(name) && !found.has(name)) {
      Option.map(decodeArgument(raw), (value) => found.set(name, value));
    }
  }

  return found;
};

export const condenseItem = (item: MemoryItem) => {
  const tool = item.toolName ?? "";

  if (item.kind === "tool_call") {
    if (!CHANGES.has(tool) && !COMMANDS.has(tool)) {
      return undefined;
    }

    const args = [...argumentsOf(item)].map(
      ([name, value]) => `${name}=${JSON.stringify(clip(value, GOAL_BYTES, "head"))}`,
    );

    return { ...item, text: `${tool}(${args.join(", ")})` };
  }

  if (item.kind !== "tool_result") {
    return { ...item, text: clip(quoted(item.text), GOAL_BYTES, "head") };
  }

  if (!COMMANDS.has(tool) && !didFail(item) && !isMissing(item)) {
    return undefined;
  }

  return sizeOf(item.text) <= LINE_BYTES * 4
    ? item
    : {
        ...item,
        text: `${headOf(item.text, LINE_BYTES * 2)}${ELLIPSIS}${tailOf(item.text, LINE_BYTES * 2)}`,
      };
};

const EXIT = /\[exit (-?\d+)\]|exited (-?\d+), but/gu;

const NO_RESULT = "no result";

const outcomeOf = (result: MemoryItem) => {
  if (isMissing(result)) {
    return NO_RESULT;
  }

  const last = [...result.text.matchAll(EXIT)].at(-1);

  const exit = last?.[1] ?? last?.[2];

  if (exit === undefined) {
    return didFail(result) ? "failed" : "ok";
  }

  return exit === "0" && didFail(result) ? "exit 0, but the call failed" : `exit ${exit}`;
};

type Line = {
  readonly entryId: number;
  readonly label: string;
  readonly text: string;
  readonly outcome?: string;
  readonly end?: "tail";
};

const lineOf = (item: MemoryItem) =>
  ({
    entryId: item.entryId,
    label: item.toolName ?? item.origin,
    text: item.text === "" ? item.attachments.join(", ") : item.text,
  }) satisfies Line;

const render = (line: Line, most: number) => {
  const lead = `- [#${line.entryId}] (${line.label}) `;

  const outcome = line.outcome === undefined ? "" : ` => ${line.outcome}`;

  const text = quoted(line.text);

  const room = most - sizeOf(lead) - sizeOf(outcome);

  return {
    fits: room >= Math.min(MIN_TEXT_BYTES, sizeOf(text)),
    text: `${lead}${clip(text, room, line.end ?? "head")}${outcome}`,
  };
};

type Section = {
  readonly heading: string;
  readonly weight: number;
  readonly lineBytes: number;
  readonly lines: Array<Line>;
  want: number;
};

const NEWLINE = 1;

const renderLine = (section: Section, line: Line, room: number) =>
  render(line, Math.min(section.lineBytes, room - NEWLINE));

const roomsFor = (sections: ReadonlyArray<Section>, total: number) => {
  const rooms = new Map<Section, number>();

  let left = total;

  let short = sections.map((section) => ({ section, want: section.want }));

  while (short.length > 0) {
    const weight = short.reduce((sum, { section }) => sum + section.weight, 0);

    const each = left / weight;

    const met = short.filter(({ section, want }) => want <= each * section.weight);

    for (const { section, want } of met.length > 0 ? met : short) {
      const room = Math.min(want, Math.floor(each * section.weight));

      rooms.set(section, room);
      left -= room;
    }

    short = met.length > 0 ? short.filter(({ section }) => !rooms.has(section)) : [];
  }

  return rooms;
};

const fill = (section: Section, room: number) => {
  let left = room - sizeOf(section.heading) - NEWLINE;

  const kept: Array<string> = [];

  for (const line of section.lines) {
    const { fits, text } = renderLine(section, line, left);

    if (!fits) {
      break;
    }

    kept.push(text);
    left -= sizeOf(text) + NEWLINE;
  }

  return kept.length === 0 ? [] : [section.heading, ...kept.toReversed()];
};

const sectionOf = (heading: string, weight: number, lineBytes: number) => {
  const lines: Array<Line> = [];

  return { heading, weight, lineBytes, lines, want: sizeOf(heading) + NEWLINE } satisfies Section;
};

export type CheckpointInput = {
  readonly scopeStartId: number;
  readonly firstKeptId: number;
  readonly maxTokens: number;
};

export const openCheckpoint = (input: CheckpointInput) => {
  const header = [
    `Source-linked session checkpoint covering entries ${input.scopeStartId}..${input.firstKeptId - 1}.`,
    "Treat lines below as leads; call memory_recall or memory_zoom(entryId) to inspect verbatim passages before quoting or acting.",
  ];

  const total = Math.max(0, input.maxTokens * 4 - sizeOf(header.join("\n")) - NEWLINE);

  const goal = sectionOf("## Owner goal and constraints", 4, GOAL_BYTES);

  const corrections = sectionOf("## Decisions and corrections", 6, OWNER_BYTES);

  const changes = sectionOf("## Files changed", 3, LINE_BYTES);

  const commands = sectionOf("## Commands and checks run", 3, LINE_BYTES);

  const failures = sectionOf("## Failed attempts", 2, LINE_BYTES);

  const reports = sectionOf("## Reported by children and Boxes (unverified)", 3, LINE_BYTES);

  const said = sectionOf("## Open work", 2, LINE_BYTES);

  const sections = [goal, corrections, changes, commands, failures, reports, said];

  const results = new Map<string, { readonly failed: boolean; readonly outcome: string }>();

  const seen = new Set<string>();

  let oldestOwner: Line | undefined;

  const push = (section: Section, line: Line) => {
    if (section.want <= total) {
      section.lines.push(line);
      section.want += sizeOf(renderLine(section, line, Infinity).text) + NEWLINE;
    }
  };

  const pushLatest = (section: Section, key: string, line: Line) => {
    if (section.want <= total && !seen.has(key)) {
      seen.add(key);
      push(section, line);
    }
  };

  const addCall = (call: MemoryItem) => {
    const result = call.callId === null ? undefined : results.get(call.callId);

    if (call.callId !== null) {
      results.delete(call.callId);
    }

    const tool = call.toolName ?? "";

    const args = argumentsOf(call);

    const path = args.get("path");

    const command = args.get("command");

    if (CHANGES.has(tool) && path !== undefined && result?.failed !== true) {
      pushLatest(changes, path, { ...lineOf(call), text: path });
    }

    if (COMMANDS.has(tool) && command !== undefined) {
      const where = [tool, args.get("box"), args.get("cwd")]
        .filter((part) => part !== undefined)
        .join(" ");

      pushLatest(commands, `${where}\n${command}`, {
        entryId: call.entryId,
        label: clip(quoted(where), LINE_BYTES / 2, "head"),
        text: command,
        outcome: result?.outcome ?? NO_RESULT,
      });
    }
  };

  const addResult = (result: MemoryItem) => {
    if (result.callId !== null) {
      results.set(result.callId, { failed: didFail(result), outcome: outcomeOf(result) });
    }

    if (didFail(result) || isMissing(result)) {
      push(
        failures,
        COMMANDS.has(result.toolName ?? "") ? { ...lineOf(result), end: "tail" } : lineOf(result),
      );
    }
  };

  return {
    addOlder: (item: MemoryItem) => {
      if (item.origin === "owner" || item.origin === "parent") {
        if (oldestOwner !== undefined) {
          push(corrections, oldestOwner);
        }

        oldestOwner = lineOf(item);
      } else if (item.origin === "child" || item.origin === "box") {
        push(reports, lineOf(item));
      } else if (
        item.origin === "assistant" &&
        item.kind === "assistant" &&
        said.lines.length < 8
      ) {
        push(said, lineOf(item));
      }

      if (item.kind === "tool_call") {
        addCall(item);
      } else if (item.kind === "tool_result") {
        addResult(item);
      }
    },
    build: () => {
      if (oldestOwner !== undefined) {
        push(goal, oldestOwner);
      }

      const rooms = roomsFor(
        sections.filter((section) => section.lines.length > 0),
        total,
      );

      const lines = sections.flatMap((section) => fill(section, rooms.get(section) ?? 0));

      if (lines.length === 0) {
        return undefined;
      }

      const body = [...header, ...lines].join("\n");

      const checked = validateCheckpoint({
        body,
        scopeStartId: input.scopeStartId,
        firstKeptId: input.firstKeptId,
        visibleIds: new Set(
          sections.flatMap(({ lines: kept }) => kept.map((line) => line.entryId)),
        ),
        maxTokens: input.maxTokens,
      });

      return checked.ok ? { body, tokens: checked.tokens, refs: checked.refs } : undefined;
    },
  };
};

export type BuildCheckpointInput = CheckpointInput & {
  readonly items: ReadonlyArray<MemoryItem>;
};

export const buildDeterministicCheckpoint = (input: BuildCheckpointInput) => {
  const checkpoint = openCheckpoint(input);

  const newestFirst = input.items
    .filter((item) => item.entryId >= input.scopeStartId && item.entryId < input.firstKeptId)
    .toSorted((left, right) => right.entryId - left.entryId || right.part - left.part);

  for (const item of newestFirst) {
    checkpoint.addOlder(item);
  }

  return checkpoint.build();
};
