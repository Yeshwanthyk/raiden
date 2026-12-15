import type { LineComment } from "../../src/ui/review.ts";

export type DiffLineKind = "add" | "del" | "ctx" | "hunk" | "meta";

export type ParsedDiffLine = {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldLine: number | undefined;
  readonly newLine: number | undefined;
};

export type DiffFile = {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly lines: ReadonlyArray<ParsedDiffLine>;
};

export type DiffReviewComment = LineComment & { readonly id: string };

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

export const parseDiff = (raw: string) => {
  const chunks = raw.split(/^diff --git /gmu).filter((part) => part.trim() !== "");

  return chunks.map((chunk) => {
    const rawLines = chunk.split("\n");
    const header = rawLines[0] ?? "";
    const match = / b\/(.+)$/u.exec(header);
    const path = match?.[1] ?? header.trim();
    const lines: Array<ParsedDiffLine> = [];
    let additions = 0;
    let deletions = 0;
    let oldNum = 0;
    let newNum = 0;

    for (const rawLine of rawLines.slice(1)) {
      const hunk = HUNK_HEADER.exec(rawLine);

      if (hunk !== null) {
        oldNum = Number.parseInt(hunk[1] ?? "0", 10);
        newNum = Number.parseInt(hunk[2] ?? "0", 10);
        lines.push({ kind: "hunk", text: rawLine, oldLine: undefined, newLine: undefined });
        continue;
      }

      if (rawLine.startsWith("+++") || rawLine.startsWith("---") || rawLine.startsWith("index ")) {
        lines.push({ kind: "meta", text: rawLine, oldLine: undefined, newLine: undefined });
        continue;
      }

      if (rawLine.startsWith("+")) {
        additions += 1;
        lines.push({ kind: "add", text: rawLine, oldLine: undefined, newLine: newNum });
        newNum += 1;
        continue;
      }

      if (rawLine.startsWith("-")) {
        deletions += 1;
        lines.push({ kind: "del", text: rawLine, oldLine: oldNum, newLine: undefined });
        oldNum += 1;
        continue;
      }

      if (rawLine.startsWith(" ")) {
        lines.push({ kind: "ctx", text: rawLine, oldLine: oldNum, newLine: newNum });
        oldNum += 1;
        newNum += 1;
        continue;
      }

      lines.push({ kind: "meta", text: rawLine, oldLine: undefined, newLine: undefined });
    }

    return { path, additions, deletions, lines } satisfies DiffFile;
  });
};
