import { processFile } from "@pierre/diffs";
import { FileDiff, Virtualizer } from "@pierre/diffs/react";
import { useMemo } from "react";
import type { ComponentProps } from "react";
import type { ReviewFile } from "./diff.tsx";
import type { Note } from "./review.ts";
import { countsOf } from "./review.ts";

export const metadata = (file: ReviewFile) => {
  if ("hunks" in file.source) {
    return file.source;
  }

  const { patch } = file.source;

  if (!patch) {
    return undefined;
  }

  const parsed = processFile(`--- file\n+++ file\n${patch}\n`);

  if (parsed === undefined || parsed.hunks.length === 0) {
    return undefined;
  }

  parsed.name = file.name;
  parsed.type = file.type;

  if (file.prevName !== undefined) {
    parsed.prevName = file.prevName;
  }

  return parsed;
};

type Props = Pick<
  ComponentProps<typeof FileDiff<Note>>,
  "options" | "lineAnnotations" | "renderAnnotation"
> & {
  file: ReviewFile;
  url: string | undefined;
};

const FileContent = ({ file, url, ...props }: Props) => {
  const parsed = useMemo(() => metadata(file), [file]);
  const actual = parsed === undefined ? undefined : countsOf([parsed]);
  const incomplete = actual?.additions !== file.additions || actual?.deletions !== file.deletions;

  const diff =
    parsed === undefined ? null : (
      <FileDiff<Note> className="change-diff" fileDiff={parsed} {...props} />
    );

  return (
    <>
      {incomplete ? (
        <div className="diff-hint quiet">
          {file.type === "rename-pure" && !file.additions && !file.deletions
            ? "Renamed without content changes."
            : parsed === undefined
              ? "No inline diff available."
              : "Partial diff."}
          {url === undefined ? null : (
            <a href={url} target="_blank" rel="noreferrer">
              View on GitHub
            </a>
          )}
        </div>
      ) : null}
      {url !== undefined && parsed !== undefined && parsed.unifiedLineCount > 1000 ? (
        <Virtualizer className="diff-window">{diff}</Virtualizer>
      ) : (
        diff
      )}
    </>
  );
};

export default FileContent;
