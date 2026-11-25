import type { Line } from "../protocol/conversation.ts";

export type Worked = { readonly steps: number; readonly ms: number | undefined };

const ENDING = new Set(["report", "ask_owner"]);

const told = (line: Line | undefined) => line?.origin === "child" || line?.origin === "box";

const joined = (lines: ReadonlyArray<Line>, index: number) => {
  if (!told(lines[index])) {
    return false;
  }

  const before = lines.slice(0, index).findLast((line) => !told(line));

  return before?.role === "tool" && !ENDING.has(before.tool?.name ?? "");
};

const turnStarts = (lines: ReadonlyArray<Line>) =>
  lines.flatMap((line, index) => (line.role === "user" && !joined(lines, index) ? [index] : []));

export const workedOf = (lines: ReadonlyArray<Line>, busy: boolean) => {
  const starts = turnStarts(lines);

  return new Map(
    starts.flatMap((start, turn) => {
      const end = starts[turn + 1] ?? lines.length;

      const last = lines[end - 1];

      const steps = lines.slice(start, end).filter((line) => line.role === "tool").length;

      if (
        last === undefined ||
        last.role !== "assistant" ||
        steps === 0 ||
        (busy && end === lines.length)
      ) {
        return [];
      }

      const began = lines[start]?.at;

      const worked: Worked = {
        steps,
        ms: began === undefined || last.at === undefined ? undefined : last.at - began,
      };

      return [[end - 1, worked] as const];
    }),
  );
};

export const lasted = (ms: number) => {
  const seconds = Math.max(1, Math.round(ms / 1000));

  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

export const workedLabel = ({ steps, ms }: Worked) =>
  ms === undefined || ms < 0
    ? `Worked through ${steps} ${steps === 1 ? "step" : "steps"}`
    : `Worked for ${lasted(ms)}`;

export const firstUnseen = (lines: ReadonlyArray<Line>, seenLine: number) => {
  if (seenLine > 0) {
    return lines.findIndex((line) => line.id > seenLine);
  }

  const lastUser = lines.findLastIndex((line) => line.role === "user");

  return lines.findIndex((line, index) => index > lastUser && line.role === "assistant");
};
