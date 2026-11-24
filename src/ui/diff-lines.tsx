import { useState } from "react";

export type DiffLine = {
  readonly kind: "add" | "del" | "ctx" | "hunk";
  readonly text: string;
  readonly old: number | null;
  readonly new: number | null;
};

export type FileDiff = {
  readonly path: string;
  readonly kind: "add" | "delete" | "update";
  readonly lines: ReadonlyArray<DiffLine>;
  readonly added: number;
  readonly removed: number;
};

const stats = (lines: ReadonlyArray<DiffLine>) => ({
  added: lines.filter((line) => line.kind === "add").length,
  removed: lines.filter((line) => line.kind === "del").length,
});

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/u;

export const parseHunks = (diff: string) => {
  const lines: Array<DiffLine> = [];

  let old = 0;

  let next = 0;

  for (const raw of diff.split("\n")) {
    const hunk = HUNK.exec(raw);

    const header = lines.length === 0 && (raw.startsWith("+++") || raw.startsWith("---"));

    if (hunk !== null) {
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      lines.push({ kind: "hunk", text: raw, old: null, new: null });
    } else if (header || raw.startsWith("\\")) {
      continue;
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", text: raw.slice(1), old: null, new: next });
      next += 1;
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", text: raw.slice(1), old, new: null });
      old += 1;
    } else if (raw.startsWith(" ") && lines.length > 0) {
      lines.push({ kind: "ctx", text: raw.slice(1), old, new: next });
      old += 1;
      next += 1;
    }
  }

  return lines;
};

const kindOf = (part: string) => {
  if (/^new file mode/mu.test(part)) {
    return "add";
  }

  return /^deleted file mode/mu.test(part) ? "delete" : "update";
};

export const splitDiff = (diff: string) =>
  diff.split(/^(?=diff --git )/mu).flatMap((part) => {
    if (!part.startsWith("diff --git ")) {
      return [];
    }

    const header = /^diff --git a\/(.+?) b\/(.+)$/mu.exec(part);

    const lines = parseHunks(part);

    return [
      {
        path: header?.[2] ?? "file",
        kind: kindOf(part),
        lines,
        ...stats(lines),
      } satisfies FileDiff,
    ];
  });

export const patchFiles = (path: string, patch: string) => {
  const files: ReadonlyArray<FileDiff> = splitDiff(patch);

  if (files.length > 0) {
    return files;
  }

  const lines = parseHunks(patch);

  const file: FileDiff = { path, kind: "update", lines, ...stats(lines) };

  return lines.length === 0 ? [] : [file];
};

export type Fold = { readonly after: number; readonly keep: number };

type Row =
  | { readonly kind: "line"; readonly line: DiffLine }
  | { readonly kind: "fold"; readonly at: number; readonly lines: ReadonlyArray<DiffLine> };

const rows = (lines: ReadonlyArray<DiffLine>, fold: Fold | undefined) => {
  const out: Array<Row> = [];

  for (let at = 0; at < lines.length;) {
    let end = at;

    while (lines[end]?.kind === "ctx") {
      end += 1;
    }

    const run = lines.slice(at, end);

    if (fold !== undefined && run.length > fold.after) {
      for (const line of run.slice(0, fold.keep)) {
        out.push({ kind: "line", line });
      }

      out.push({
        kind: "fold",
        at: at + fold.keep,
        lines: run.slice(fold.keep, run.length - fold.keep),
      });

      for (const line of run.slice(run.length - fold.keep)) {
        out.push({ kind: "line", line });
      }
    } else {
      for (const line of run) {
        out.push({ kind: "line", line });
      }
    }

    const line = lines[end];

    if (line !== undefined) {
      out.push({ kind: "line", line });
    }

    at = end + 1;
  }

  return out;
};

const Gutter = ({ line }: { line?: DiffLine }) => (
  <span className="gutter">
    <span className="n" data-side="old">
      {line?.old ?? ""}
    </span>
    <span className="n" data-side="new">
      {line?.new ?? ""}
    </span>
    <span className="mark" />
  </span>
);

const Line = ({ line }: { line: DiffLine }) => (
  <div className="diff-line" data-kind={line.kind} role="row">
    <Gutter line={line} />
    <code>{line.kind === "hunk" ? line.text.replace(/^@@.*?@@\s?/u, "") || "···" : line.text}</code>
  </div>
);

export const DiffLines = ({
  file,
  limit,
  wrap = false,
  fold,
}: {
  file: FileDiff;
  limit?: number;
  wrap?: boolean;
  fold?: Fold;
}) => {
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());

  const shown = limit === undefined || all ? file.lines : file.lines.slice(0, limit);

  return (
    <div
      className="diff-lines"
      data-wrap={wrap}
      role="table"
      aria-label={`Changes to ${file.path}`}
    >
      {rows(shown, fold).map((row, index) =>
        row.kind === "line" ? (
          <Line key={index} line={row.line} />
        ) : opened.has(row.at) ? (
          row.lines.map((line, at) => <Line key={`${index}:${at}`} line={line} />)
        ) : (
          <button
            key={index}
            type="button"
            className="diff-line pressable"
            data-kind="fold"
            onClick={() => setOpened((set) => new Set(set).add(row.at))}
          >
            <Gutter />
            <code>
              {row.lines.length} unchanged {row.lines.length === 1 ? "line" : "lines"}
            </code>
          </button>
        ),
      )}
      {shown.length < file.lines.length ? (
        <button
          type="button"
          className="diff-line pressable"
          data-kind="fold"
          onClick={() => setAll(true)}
        >
          <Gutter />
          <code>{file.lines.length - shown.length} more lines</code>
        </button>
      ) : null}
    </div>
  );
};

const compact = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k` : String(value);

export const DiffStat = ({ added, removed }: { added: number; removed: number }) => (
  <span className="tabular mono" style={{ display: "inline-flex", gap: 6 }}>
    {added > 0 ? <span className="stat-add">+{compact(added)}</span> : null}
    {removed > 0 ? <span className="stat-del">−{compact(removed)}</span> : null}
  </span>
);
