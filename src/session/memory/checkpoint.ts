import { sizeOf } from "../read.ts";
import type { MemoryItem } from "./project.ts";

export const CHECKPOINT_SECTIONS = [
  "Owner goal and constraints",
  "Decisions and corrections",
  "Verified outcomes",
  "Failed attempts",
  "Open work",
] as const;

export const MAX_CHECKPOINT_TOKENS = 4096;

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

  return Math.max(0, Math.min(MAX_CHECKPOINT_TOKENS, available));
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

const clipLine = (text: string, maxChars: number) => {
  const single = text.replaceAll(/\s+/gu, " ").trim();

  if (single.length <= maxChars) {
    return single;
  }

  return `${single.slice(0, Math.max(0, maxChars - 1))}…`;
};

const LINE_CHARS = 220;

const appendWithinBudget = (
  lines: Array<string>,
  candidates: ReadonlyArray<string>,
  heading: string,
  maxTokens: number,
  keepNewest = false,
) => {
  if (candidates.length === 0) {
    return;
  }

  const next = [...lines, `## ${heading}`];

  const kept: Array<string> = [];

  for (const candidate of candidates) {
    const trial = [...next, candidate].join("\n");

    if (estimateTokens(trial) > maxTokens) {
      if (!keepNewest) {
        break;
      }

      continue;
    }

    next.push(candidate);
    kept.push(candidate);
  }

  if (kept.length === 0) {
    return;
  }

  const ordered = keepNewest
    ? [...next.slice(0, next.length - kept.length), ...kept.toReversed()]
    : next;

  lines.length = 0;
  lines.push(...ordered);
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

  const ownerLines = scoped
    .filter((item) => item.origin === "owner" || item.origin === "parent")
    .toSorted((left, right) => right.entryId - left.entryId || left.part - right.part)
    .map((item) => `- [#${item.entryId}] (${item.origin}) ${clipLine(item.text, LINE_CHARS)}`);

  const failedLines = scoped.flatMap((item) =>
    item.kind === "tool_result" &&
    (item.text.startsWith("[tool error]") || item.text.startsWith("[missing tool result]"))
      ? [`- [#${item.entryId}] (${item.toolName ?? "tool"}) ${clipLine(item.text, LINE_CHARS)}`]
      : [],
  );

  const reportLines = scoped.flatMap((item) =>
    item.origin === "child" || item.origin === "box"
      ? [`- [#${item.entryId}] (${item.origin}) ${clipLine(item.text, LINE_CHARS)}`]
      : [],
  );

  const assistantLines = scoped
    .filter((item) => item.origin === "assistant" && item.kind === "assistant")
    .slice(-8)
    .map((item) => `- [#${item.entryId}] (assistant) ${clipLine(item.text, LINE_CHARS)}`);

  const header = [
    `Source-linked session checkpoint covering entries ${input.scopeStartId}..${input.firstKeptId - 1}.`,
    "Treat lines below as leads; call memory_recall or memory_zoom(entryId) to inspect verbatim passages before quoting or acting.",
  ];

  if (estimateTokens(header.join("\n")) > input.maxTokens) {
    return undefined;
  }

  const lines = [...header];

  appendWithinBudget(lines, ownerLines, "Owner goal and constraints", input.maxTokens, true);
  appendWithinBudget(lines, failedLines, "Failed attempts", input.maxTokens);
  appendWithinBudget(lines, reportLines, "Verified outcomes", input.maxTokens);
  appendWithinBudget(lines, assistantLines, "Open work", input.maxTokens);

  if (lines.length === header.length) {
    return undefined;
  }

  const body = lines.join("\n");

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
