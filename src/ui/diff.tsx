import { parsePatchFiles } from "@pierre/diffs";
import type { DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./icon.tsx";
import type { Draft, LineComment, Note } from "./review.ts";
import { countsOf, feedbackMessage, fileBadge, fileLabel, notesOn, splitPath } from "./review.ts";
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

const FileCard = ({
  file,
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
  file: FileDiffMetadata;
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
  const counts = useMemo(() => countsOf([file]), [file]);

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
          {counts.additions > 0 ? <span className="stat-add">+{counts.additions}</span> : null}
          {counts.deletions > 0 ? <span className="stat-del">−{counts.deletions}</span> : null}
        </span>
        <span className="diff-badge" data-tone={badge.tone}>
          {badge.code}
        </span>
      </button>
      {open ? (
        <FileDiff<Note>
          className="change-diff"
          fileDiff={file}
          options={{
            diffStyle: style,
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
      ) : null}
    </li>
  );
};

const Diff = ({
  patch,
  id,
  onSendFeedback,
}: {
  patch: string;
  id: string;
  onSendFeedback?: ((message: string) => Promise<void>) | undefined;
}) => {
  const files = useMemo(
    () => parsePatchFiles(patch, { cacheKeyPrefix: id }).flatMap((parsed) => parsed.files),
    [patch, id],
  );

  const total = useMemo(() => countsOf(files), [files]);

  const [box, setBox] = useState<HTMLDivElement | null>(null);

  const wide = useWide(box);

  const { resolved } = useTheme();

  const [split, setSplit] = useState(false);

  const [showNav, setShowNav] = useState(() => files.length > 1);

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const [comments, setComments] = useState<ReadonlyArray<LineComment>>([]);

  const [draft, setDraft] = useState<Draft | null>(null);

  const [sending, setSending] = useState(false);

  const [sentNotice, setSentNotice] = useState(false);

  const refs = useRef(new Map<string, HTMLLIElement>());

  const style = wide && split ? "split" : "unified";

  const allCollapsed = files.length > 0 && files.every((file) => collapsed.has(file.name));

  const toggleFile = (name: string) => {
    setCollapsed((current) => {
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
    setCollapsed(allCollapsed ? new Set() : new Set(files.map((file) => file.name)));
  };

  const jumpTo = (name: string) => {
    setCollapsed((current) => {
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
        <span className="diff-summary-files">
          {files.length} {files.length === 1 ? "file" : "files"}
        </span>
        <span className="diff-stat tabular">
          {total.additions > 0 ? <span className="stat-add">+{total.additions}</span> : null}
          {total.deletions > 0 ? <span className="stat-del">−{total.deletions}</span> : null}
        </span>
        <div className="diff-tools">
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
          <button type="button" className="diff-collapse-all pressable" onClick={toggleAll}>
            {allCollapsed ? "Expand all" : "Collapse all"}
          </button>
        </div>
      </div>
      {showNav ? (
        <ul className="diff-nav" aria-label="Changed files">
          {files.map((file) => {
            const counts = countsOf([file]);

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
                    {counts.additions > 0 ? (
                      <span className="stat-add">+{counts.additions}</span>
                    ) : null}
                    {counts.deletions > 0 ? (
                      <span className="stat-del">−{counts.deletions}</span>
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
      <ul className="change-files">
        {files.map((file) => (
          <FileCard
            key={file.name}
            file={file}
            open={!collapsed.has(file.name)}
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

export default Diff;
