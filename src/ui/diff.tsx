import type { DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { Match } from "effect";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { PrFile, PrFiles } from "../protocol/session.ts";
import { Icon } from "./icon.tsx";
import type { Draft, LineComment, Note } from "./review.ts";
import { feedbackMessage, fileBadge, fileLabel, notesOn, splitPath } from "./review.ts";
import { useTheme } from "./theme.ts";

const SPLIT_WIDTH = 560;

const useWide = (element: HTMLElement | null) => {
  const [wide, setWide] = useState(false);

  useEffect(() => {
    if (element === null || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      setWide((entry?.contentRect.width ?? 0) >= SPLIT_WIDTH);
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, [element]);

  return wide;
};

const annotationOf = (note: Note) =>
  "draft" in note
    ? ({
        side: note.draft.side,
        lineNumber: note.draft.endLine ?? note.draft.line,
        metadata: note,
      } satisfies DiffLineAnnotation<Note>)
    : ({
        side: note.comment.side,
        lineNumber: note.comment.endLine ?? note.comment.line,
        metadata: note,
      } satisfies DiffLineAnnotation<Note>);

const draftFromRange = (file: string, range: SelectedLineRange) => {
  const start = Math.min(range.start, range.end);

  const end = Math.max(range.start, range.end);

  const side = range.side === "deletions" ? ("deletions" as const) : ("additions" as const);

  return {
    file,
    line: start,
    endLine: end === start ? undefined : end,
    side,
    code: "",
  } satisfies Draft;
};

const CommentForm = ({
  draft,
  canSend,
  sending,
  onSave,
  onSendNow,
  onCancel,
}: {
  draft: Draft;
  canSend: boolean;
  sending: boolean;
  onSave: (text: string) => void;
  onSendNow: (text: string) => void;
  onCancel: () => void;
}) => {
  const [text, setText] = useState("");

  const span =
    draft.endLine !== undefined && draft.endLine !== draft.line
      ? `Lines ${draft.line}–${draft.endLine}`
      : `Line ${draft.line}`;

  return (
    <form
      className="diff-comment-form"
      onSubmit={(event) => {
        event.preventDefault();

        if (text.trim() !== "") {
          if (canSend) {
            onSendNow(text.trim());
          } else {
            onSave(text.trim());
          }
        }
      }}
    >
      <div className="diff-comment-meta">
        <span>{span}</span>
        <span className="quiet">⌘↵ to send to thread</span>
      </div>
      <textarea
        aria-label="Comment on this line"
        placeholder="Ask raiden to change something here…"
        rows={2}
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();

            if (text.trim() !== "") {
              if (canSend) {
                onSendNow(text.trim());
              } else {
                onSave(text.trim());
              }
            }
          }
        }}
      />
      <div className="diff-comment-actions">
        <button type="button" className="button pressable" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="button pressable"
          disabled={text.trim() === "" || sending}
          onClick={() => {
            if (text.trim() !== "") {
              onSave(text.trim());
            }
          }}
        >
          Queue comment
        </button>
        {canSend ? (
          <button
            type="submit"
            className="button pressable"
            data-primary="true"
            disabled={text.trim() === "" || sending}
          >
            <Icon name="arrowUp" size={13} />
            <span>{sending ? "Sending…" : "Send to thread"}</span>
          </button>
        ) : null}
      </div>
    </form>
  );
};

const DiffAnnotation = ({
  note,
  canSend,
  sending,
  onSave,
  onSendNow,
  onCancel,
  onRemove,
}: {
  note: Note;
  canSend: boolean;
  sending: boolean;
  onSave: (text: string) => void;
  onSendNow: (text: string) => void;
  onCancel: () => void;
  onRemove: (index: number) => void;
}) =>
  "draft" in note ? (
    <CommentForm
      draft={note.draft}
      canSend={canSend}
      sending={sending}
      onSave={onSave}
      onSendNow={onSendNow}
      onCancel={onCancel}
    />
  ) : (
    <div className="diff-comment">
      <p>{note.comment.text}</p>
      <button
        type="button"
        className="icon-button pressable"
        aria-label="Delete comment"
        onClick={() => onRemove(note.index)}
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  );

export type ReviewFile = Pick<FileDiffMetadata, "name" | "prevName" | "type"> & {
  readonly additions: number;
  readonly deletions: number;
  readonly source: FileDiffMetadata | PrFile;
};

export const prFile = (source: PrFile) => {
  const type = Match.value(source.status).pipe(
    Match.when("added", () => "new" as const),
    Match.when("removed", () => "deleted" as const),
    Match.when("renamed", () =>
      source.patch ? ("rename-changed" as const) : ("rename-pure" as const),
    ),
    Match.orElse(() => "change" as const),
  );

  const file: ReviewFile = {
    name: source.filename,
    type,
    additions: source.additions,
    deletions: source.deletions,
    source,
  };

  return source.previous_filename === undefined
    ? file
    : { ...file, prevName: source.previous_filename };
};

const FileContent = lazy(async () => import("./diff-content.tsx"));

const FileCard = ({
  file,
  url,
  open,
  onToggle,
  style,
  theme,
  comments,
  draft,
  canSend,
  sending,
  onPick,
  onSave,
  onSendNow,
  onCancel,
  onRemove,
  cardRef,
}: {
  file: ReviewFile;
  url: string | undefined;
  open: boolean;
  onToggle: () => void;
  style: "split" | "unified";
  theme: "light" | "dark";
  comments: ReadonlyArray<LineComment>;
  draft: Draft | null;
  canSend: boolean;
  sending: boolean;
  onPick: (line: Draft) => void;
  onSave: (text: string) => void;
  onSendNow: (text: string) => void;
  onCancel: () => void;
  onRemove: (index: number) => void;
  cardRef: (node: HTMLLIElement | null) => void;
}) => {
  const badge = fileBadge(file);

  const label = fileLabel(file);

  const { dir, base } = splitPath(label);

  const notes = useMemo(() => notesOn(file.name, comments, draft), [file.name, comments, draft]);

  const annotations = useMemo(() => notes.map(annotationOf), [notes]);

  const commentCount = comments.filter((each) => each.file === file.name).length;

  return (
    <li className="change-file" data-file={file.name} ref={cardRef}>
      <button
        type="button"
        className="change-name"
        aria-expanded={open}
        onClick={onToggle}
        title={label}
      >
        <Icon name="chevronRight" size={12} className="chevron" />
        <span className="diff-path">
          {dir === "" ? null : <span className="diff-dir">{dir}</span>}
          <span className="diff-base">{base}</span>
        </span>
        {commentCount > 0 ? (
          <span className="diff-note-count tabular" aria-label={`${commentCount} comments`}>
            <Icon name="chat" size={11} />
            {commentCount}
          </span>
        ) : null}
        <span className="diff-stat tabular">
          {file.additions > 0 ? <span className="stat-add">+{file.additions}</span> : null}
          {file.deletions > 0 ? <span className="stat-del">−{file.deletions}</span> : null}
        </span>
        <span className="diff-badge" data-tone={badge.tone}>
          {badge.code}
        </span>
      </button>
      {open ? (
        <Suspense fallback={<div className="diff-hint quiet">Loading diff…</div>}>
          <FileContent
            file={file}
            url={url}
            options={{
              diffStyle: style,
              tokenizeMaxLength: 2000,
              overflow: "wrap",
              disableFileHeader: true,
              themeType: theme,
              lineHoverHighlight: "both",
              enableGutterUtility: true,
              enableLineSelection: true,
              onGutterUtilityClick: (range) => onPick(draftFromRange(file.name, range)),
              onLineClick: ({ lineNumber, annotationSide, lineElement }) =>
                onPick({
                  file: file.name,
                  line: lineNumber,
                  side: annotationSide,
                  code: lineElement.textContent ?? "",
                }),
            }}
            lineAnnotations={annotations}
            renderAnnotation={({ metadata }) => (
              <DiffAnnotation
                note={metadata}
                canSend={canSend}
                sending={sending}
                onSave={onSave}
                onSendNow={onSendNow}
                onCancel={onCancel}
                onRemove={onRemove}
              />
            )}
          />
        </Suspense>
      ) : null}
    </li>
  );
};

type Feedback = { onSendFeedback?: ((message: string) => Promise<void>) | undefined };

export const PrDiff = ({
  listing,
  url,
  onSendFeedback,
}: Feedback & { listing: PrFiles; url: string }) => {
  const files = useMemo(() => listing.files.map(prFile), [listing.files]);

  return <Review files={files} url={url} onSendFeedback={onSendFeedback} />;
};

export const Review = ({
  files,
  url,
  onSendFeedback,
}: Feedback & { files: ReadonlyArray<ReviewFile>; url?: string }) => {
  const total = useMemo(
    () =>
      files.reduce(
        (sum, file) => ({
          additions: sum.additions + file.additions,
          deletions: sum.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  const large = files.length > 10 || total.additions + total.deletions > 1000;

  const [query, setQuery] = useState("");
  const filter = large ? query.trim().toLowerCase() : "";

  const visible =
    filter === "" ? files : files.filter((file) => fileLabel(file).toLowerCase().includes(filter));

  const [box, setBox] = useState<HTMLDivElement | null>(null);

  const wide = useWide(box);

  const { resolved } = useTheme();

  const [split, setSplit] = useState(false);

  const [showNav, setShowNav] = useState(() => files.length > 1);

  const expandedFiles = useState<ReadonlySet<string>>(() => new Set());
  const collapsedFiles = useState<ReadonlySet<string>>(() => new Set());
  const [toggled, setToggled] = large ? expandedFiles : collapsedFiles;

  const [comments, setComments] = useState<ReadonlyArray<LineComment>>([]);

  const [draft, setDraft] = useState<Draft | null>(null);

  const [sending, setSending] = useState(false);

  const [sentNotice, setSentNotice] = useState(false);

  const refs = useRef(new Map<string, HTMLLIElement>());

  const style = wide && split ? "split" : "unified";

  const isOpen = (name: string) => (large ? toggled.has(name) : !toggled.has(name));
  const allCollapsed = !files.some((file) => isOpen(file.name));

  const toggleFile = (name: string) => {
    setToggled((current) => {
      const next = new Set(current);

      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }

      return next;
    });
  };

  const toggleAll = () => {
    setToggled(allCollapsed || large ? new Set() : new Set(files.map((file) => file.name)));
  };

  const jumpTo = (name: string) => {
    setToggled((current) => {
      if (!current.has(name)) {
        return current;
      }

      const next = new Set(current);

      next.delete(name);

      return next;
    });

    requestAnimationFrame(() => {
      refs.current.get(name)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const sendList = async (list: ReadonlyArray<LineComment>) => {
    if (onSendFeedback === undefined || list.length === 0 || sending) {
      return;
    }

    setSending(true);

    try {
      await onSendFeedback(feedbackMessage(list));
      setComments([]);
      setDraft(null);
      setSentNotice(true);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="diff-view" ref={setBox}>
      <div className="diff-summary">
        {large ? (
          <>
            <input
              type="search"
              className="diff-filter"
              placeholder="Filter files"
              aria-label="Filter files"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <span className="diff-match-count tabular" role="status">
              {filter === ""
                ? `${files.length} ${files.length === 1 ? "file" : "files"}`
                : `${visible.length} of ${files.length}`}
            </span>
          </>
        ) : (
          <>
            <span className="diff-summary-files">
              {files.length} {files.length === 1 ? "file" : "files"}
            </span>
            <span className="diff-stat tabular">
              {total.additions > 0 ? <span className="stat-add">+{total.additions}</span> : null}
              {total.deletions > 0 ? <span className="stat-del">−{total.deletions}</span> : null}
            </span>
          </>
        )}
        <div className="diff-tools">
          {large ? null : (
            <button
              type="button"
              className="icon-button pressable"
              aria-label="Toggle changed files list"
              title="Changed files"
              aria-pressed={showNav}
              onClick={() => setShowNav((value) => !value)}
            >
              <Icon name="list" size={14} />
            </button>
          )}
          {wide ? (
            <button
              type="button"
              className="icon-button pressable"
              aria-label={split ? "Switch to unified diff" : "Switch to split diff"}
              title={split ? "Unified view" : "Split view"}
              aria-pressed={split}
              onClick={() => setSplit((value) => !value)}
            >
              <Icon name="columns" size={14} />
            </button>
          ) : null}
          {large && allCollapsed ? null : (
            <button type="button" className="diff-collapse-all pressable" onClick={toggleAll}>
              {allCollapsed ? "Expand all" : "Collapse all"}
            </button>
          )}
        </div>
      </div>
      {!large && showNav ? (
        <ul className="diff-nav" aria-label="Changed files">
          {files.map((file) => {
            const badge = fileBadge(file);

            const { dir, base } = splitPath(fileLabel(file));

            return (
              <li key={file.name}>
                <button
                  type="button"
                  className="diff-nav-item pressable"
                  onClick={() => jumpTo(file.name)}
                  title={file.name}
                >
                  <Icon name="file" size={13} />
                  <span className="diff-path">
                    {dir === "" ? null : <span className="diff-dir">{dir}</span>}
                    <span className="diff-base">{base}</span>
                  </span>
                  <span className="diff-stat tabular">
                    {file.additions > 0 ? (
                      <span className="stat-add">+{file.additions}</span>
                    ) : null}
                    {file.deletions > 0 ? (
                      <span className="stat-del">−{file.deletions}</span>
                    ) : null}
                  </span>
                  <span className="diff-badge" data-tone={badge.tone}>
                    {badge.code}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {visible.length === 0 ? <div className="changes-empty quiet">No matching files.</div> : null}
      <ul className="change-files">
        {visible.map((file) => (
          <FileCard
            key={file.name}
            file={file}
            url={url}
            open={isOpen(file.name)}
            onToggle={() => toggleFile(file.name)}
            style={style}
            theme={resolved}
            comments={comments}
            draft={draft}
            canSend={onSendFeedback !== undefined}
            sending={sending}
            onPick={(picked) => {
              setSentNotice(false);
              setDraft(picked);
            }}
            onSave={(text) => {
              setSentNotice(false);
              setComments((current) =>
                draft === null ? current : [...current, { ...draft, text }],
              );
              setDraft(null);
            }}
            onSendNow={(text) => {
              if (draft === null) {
                return;
              }

              void sendList([...comments, { ...draft, text }]);
            }}
            onCancel={() => setDraft(null)}
            onRemove={(index) => setComments((current) => current.filter((_, at) => at !== index))}
            cardRef={(node) => {
              if (node === null) {
                refs.current.delete(file.name);
              } else {
                refs.current.set(file.name, node);
              }
            }}
          />
        ))}
      </ul>
      {comments.length > 0 && onSendFeedback !== undefined ? (
        <div className="diff-review-bar">
          <span className="diff-review-count">
            {comments.length} review {comments.length === 1 ? "comment" : "comments"}
          </span>
          <button
            type="button"
            className="button pressable"
            onClick={() => {
              setComments([]);
              setDraft(null);
            }}
          >
            Clear
          </button>
          <button
            type="button"
            className="button pressable"
            data-primary="true"
            disabled={sending}
            onClick={() => void sendList(comments)}
          >
            <Icon name="arrowUp" size={13} />
            <span>{sending ? "Sending…" : "Send to thread"}</span>
          </button>
        </div>
      ) : sentNotice ? (
        <div className="diff-hint quiet" role="status">
          <Icon name="check" size={13} />
          <span>Sent review comments to thread.</span>
        </div>
      ) : (
        <div className="diff-hint quiet">Hover a line and click + or select lines to comment.</div>
      )}
    </div>
  );
};
