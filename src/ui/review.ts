import type { FileDiffMetadata } from "@pierre/diffs";

export type Counts = { readonly additions: number; readonly deletions: number };

export type PatchSummary = Counts & { readonly files: number };

export const countsOf = (files: ReadonlyArray<FileDiffMetadata>) => {
  let additions = 0;

  let deletions = 0;

  for (const file of files) {
    for (const hunk of file.hunks) {
      additions += hunk.additionLines;
      deletions += hunk.deletionLines;
    }
  }

  return { additions, deletions } satisfies Counts;
};

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u;

type Tally = {
  gitFiles: number;
  plainFiles: number;
  additions: number;
  deletions: number;
  oldLeft: number;
  newLeft: number;
};

const hunkLine = (tally: Tally, line: string) => {
  if (line.startsWith("+")) {
    tally.additions += 1;
    tally.newLeft -= 1;
  } else if (line.startsWith("-")) {
    tally.deletions += 1;
    tally.oldLeft -= 1;
  } else if (!line.startsWith("\\")) {
    tally.oldLeft -= 1;
    tally.newLeft -= 1;
  }
};

const headerLine = (tally: Tally, line: string) => {
  const hunk = HUNK.exec(line);

  if (hunk !== null) {
    tally.oldLeft = Number(hunk[1] ?? 1);
    tally.newLeft = Number(hunk[2] ?? 1);
  } else if (line.startsWith("diff --git ")) {
    tally.gitFiles += 1;
  } else if (line.startsWith("+++ ")) {
    tally.plainFiles += 1;
  }
};

export const patchSummary = (patch: string) => {
  const tally: Tally = {
    gitFiles: 0,
    plainFiles: 0,
    additions: 0,
    deletions: 0,
    oldLeft: 0,
    newLeft: 0,
  };

  for (const line of patch.split("\n")) {
    const inHunk = tally.oldLeft > 0 || tally.newLeft > 0;

    if (inHunk) {
      hunkLine(tally, line);
    } else {
      headerLine(tally, line);
    }
  }

  return {
    files: tally.gitFiles || tally.plainFiles,
    additions: tally.additions,
    deletions: tally.deletions,
  } satisfies PatchSummary;
};

export type LineComment = {
  readonly file: string;
  readonly line: number;
  readonly endLine?: number | undefined;
  readonly side: "additions" | "deletions";
  readonly code: string;
  readonly text: string;
};

export type Draft = Omit<LineComment, "text">;

export type Note =
  | { readonly comment: LineComment; readonly index: number }
  | { readonly draft: Draft };

export const notesOn = (
  file: string,
  comments: ReadonlyArray<LineComment>,
  draft: Draft | null,
) => {
  const notes: Array<Note> = [];

  for (const [index, comment] of comments.entries()) {
    if (comment.file === file) {
      notes.push({ comment, index });
    }
  }

  if (draft?.file === file) {
    notes.push({ draft });
  }

  return notes;
};

const CODE_CHARS = 160;

export const feedbackMessage = (comments: ReadonlyArray<LineComment>) => {
  const sorted = comments.toSorted(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.side.localeCompare(b.side),
  );

  const notes = sorted.map((comment) => {
    const span =
      comment.endLine !== undefined && comment.endLine !== comment.line
        ? `${comment.line}-${comment.endLine}`
        : `${comment.line}`;

    const where = `${comment.file}:${span}${comment.side === "deletions" ? " (removed line)" : ""}`;

    const code = comment.code.trim();

    const quoted = code.length > CODE_CHARS ? `${code.slice(0, CODE_CHARS - 1)}…` : code;

    return [where, ...(quoted === "" ? [] : [`> ${quoted}`]), comment.text.trim()].join("\n");
  });

  const count = `${comments.length} comment${comments.length === 1 ? "" : "s"}`;

  return `Review of your changes (${count}). Address each:\n\n${notes.join("\n\n")}`;
};

export const fileLabel = (file: Pick<FileDiffMetadata, "name" | "prevName">) =>
  file.prevName !== undefined && file.prevName !== file.name
    ? `${file.prevName} → ${file.name}`
    : file.name;

export const splitPath = (name: string) => {
  const slash = name.lastIndexOf("/");

  return slash < 0
    ? { dir: "", base: name }
    : { dir: name.slice(0, slash + 1), base: name.slice(slash + 1) };
};

export const fileBadge = (file: Pick<FileDiffMetadata, "type">) => {
  if (file.type === "new") {
    return { code: "A", tone: "add" } as const;
  }

  if (file.type === "deleted") {
    return { code: "D", tone: "del" } as const;
  }

  if (file.type === "rename-pure" || file.type === "rename-changed") {
    return { code: "R", tone: "mod" } as const;
  }

  return { code: "M", tone: "mod" } as const;
};
