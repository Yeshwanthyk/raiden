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

const CHANGES: ReadonlySet<string> = new Set(["write", "edit", "delete"]);

const COMMANDS: ReadonlySet<string> = new Set([
  "container",
  "shell",
  "serve",
  "box_exec",
  "box_serve",
]);

const FAILED = "[tool error]";

const MISSING = "[missing tool result]";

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

const outcomeOf = (result: MemoryItem | undefined) => {
  if (result === undefined || isMissing(result)) {
    return "no result";
  }

  const last = [...result.text.matchAll(EXIT)].at(-1);

  const exit = last?.[1] ?? last?.[2];

  if (exit === undefined) {
    return didFail(result) ? "failed" : "ok";
  }

  return exit === "0" && didFail(result) ? "exit 0, but the call failed" : `exit ${exit}`;
};

type Run = { readonly call: MemoryItem; readonly result?: MemoryItem };

const runsIn = (items: ReadonlyArray<MemoryItem>) => {
  const runs = new Map<string, Run>();

  const open = new Map<string, string>();

  for (const item of items) {
    if (item.kind === "tool_call") {
      const key = `${item.entryId}.${item.part}`;

      runs.set(key, { call: item });

      if (item.callId !== null) {
        open.set(item.callId, key);
      }
    } else if (item.kind === "tool_result" && item.callId !== null) {
      const key = open.get(item.callId);

      const run = key === undefined ? undefined : runs.get(key);

      if (key !== undefined && run !== undefined) {
        runs.set(key, { call: run.call, result: item });
        open.delete(item.callId);
      }
    }
  }

  return [...runs.values()];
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

const latestBy = (lines: ReadonlyArray<readonly [key: string, line: Line]>) => {
  const latest = new Map<string, Line>();

  for (const [key, line] of lines) {
    latest.delete(key);
    latest.set(key, line);
  }

  return [...latest.values()].toReversed();
};

const changedLines = (runs: ReadonlyArray<Run>) =>
  latestBy(
    runs.flatMap(({ call, result }) => {
      const path = argumentsOf(call).get("path");

      return CHANGES.has(call.toolName ?? "") &&
        path !== undefined &&
        (result === undefined || !didFail(result))
        ? [[path, { ...lineOf(call), text: path }] as const]
        : [];
    }),
  );

const commandLines = (runs: ReadonlyArray<Run>) =>
  latestBy(
    runs.flatMap(({ call, result }) => {
      const args = argumentsOf(call);

      const command = args.get("command");

      if (!COMMANDS.has(call.toolName ?? "") || command === undefined) {
        return [];
      }

      const where = [call.toolName, args.get("box"), args.get("cwd")]
        .filter((part) => part !== undefined)
        .join(" ");

      return [
        [
          `${where}\n${command}`,
          {
            entryId: call.entryId,
            label: clip(quoted(where), LINE_BYTES / 2, "head"),
            text: command,
            outcome: outcomeOf(result),
          },
        ] as const,
      ];
    }),
  );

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
  readonly lines: ReadonlyArray<Line>;
};

const NEWLINE = 1;

const renderLine = (section: Section, line: Line, room: number) =>
  render(line, Math.min(section.lineBytes, room - NEWLINE));

const wantOf = (section: Section) =>
  section.lines.reduce(
    (bytes, line) => bytes + sizeOf(renderLine(section, line, Infinity).text) + NEWLINE,
    sizeOf(section.heading) + NEWLINE,
  );

const roomsFor = (sections: ReadonlyArray<Section>, total: number) => {
  const rooms = new Map<Section, number>();

  let left = total;

  let short = sections.map((section) => ({ section, want: wantOf(section) }));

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

export type BuildCheckpointInput = {
  readonly items: ReadonlyArray<MemoryItem>;
  readonly scopeStartId: number;
  readonly firstKeptId: number;
  readonly maxTokens: number;
};

export const buildDeterministicCheckpoint = (input: BuildCheckpointInput) => {
  const scoped = input.items.filter(
    (item) => item.entryId >= input.scopeStartId && item.entryId < input.firstKeptId,
  );

  if (scoped.length === 0 || input.maxTokens <= 0) {
    return undefined;
  }

  const ordered = scoped.toSorted(
    (left, right) => left.entryId - right.entryId || left.part - right.part,
  );

  const owner = ordered
    .filter((item) => item.origin === "owner" || item.origin === "parent")
    .map(lineOf);

  const runs = runsIn(ordered);

  const failed = ordered
    .filter((item) => item.kind === "tool_result" && (didFail(item) || isMissing(item)))
    .map((item) =>
      COMMANDS.has(item.toolName ?? "") ? { ...lineOf(item), end: "tail" as const } : lineOf(item),
    );

  const reported = ordered
    .filter((item) => item.origin === "child" || item.origin === "box")
    .map(lineOf);

  const said = ordered
    .filter((item) => item.origin === "assistant" && item.kind === "assistant")
    .slice(-8)
    .map(lineOf);

  const sections: ReadonlyArray<Section> = [
    {
      heading: "## Owner goal and constraints",
      weight: 4,
      lineBytes: GOAL_BYTES,
      lines: owner.slice(0, 1),
    },
    {
      heading: "## Decisions and corrections",
      weight: 6,
      lineBytes: OWNER_BYTES,
      lines: owner.slice(1).toReversed(),
    },
    {
      heading: "## Files changed",
      weight: 3,
      lineBytes: LINE_BYTES,
      lines: changedLines(runs),
    },
    {
      heading: "## Commands and checks run",
      weight: 3,
      lineBytes: LINE_BYTES,
      lines: commandLines(runs),
    },
    {
      heading: "## Failed attempts",
      weight: 2,
      lineBytes: LINE_BYTES,
      lines: failed.toReversed(),
    },
    {
      heading: "## Reported by children and Boxes (unverified)",
      weight: 3,
      lineBytes: LINE_BYTES,
      lines: reported.toReversed(),
    },
    {
      heading: "## Open work",
      weight: 2,
      lineBytes: LINE_BYTES,
      lines: said.toReversed(),
    },
  ];

  const header = [
    `Source-linked session checkpoint covering entries ${input.scopeStartId}..${input.firstKeptId - 1}.`,
    "Treat lines below as leads; call memory_recall or memory_zoom(entryId) to inspect verbatim passages before quoting or acting.",
  ];

  const total = input.maxTokens * 4 - sizeOf(header.join("\n")) - NEWLINE;

  const rooms = roomsFor(
    sections.filter((section) => section.lines.length > 0),
    Math.max(0, total),
  );

  const lines = sections.flatMap((section) => fill(section, rooms.get(section) ?? 0));

  if (lines.length === 0) {
    return undefined;
  }

  const body = [...header, ...lines].join("\n");

  const visibleIds = new Set(scoped.map((item) => item.entryId));

  const checked = validateCheckpoint({
    body,
    scopeStartId: input.scopeStartId,
    firstKeptId: input.firstKeptId,
    visibleIds,
    maxTokens: input.maxTokens,
  });

  return checked.ok ? { body, tokens: checked.tokens, refs: checked.refs } : undefined;
};
