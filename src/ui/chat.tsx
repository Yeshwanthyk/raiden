import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode, RefObject, TouchEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import {
  deleteSession,
  fileUrl,
  forkSession,
  interrupt,
  rerun,
  retryClone,
  settle,
  skillsStatus,
  submit,
} from "../protocol/client.ts";
import type { Line, Transcript } from "../protocol/conversation.ts";
import { historyTranscript } from "../protocol/conversation.ts";
import { deskItemId } from "../protocol/desk.ts";
import type { HtmlRenderArgs } from "../protocol/html.ts";
import type { Row } from "../protocol/home.ts";
import { captainsOf, crewOf, crewSpend, displayName, threadsOf } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { SETUP } from "../protocol/session.ts";
import type { HandedBack } from "../protocol/session.ts";
import { AUTOMATIONS, REPO_SETUP } from "../protocol/skills.ts";
import { Ui } from "../session/state.ts";
import { CaptainAvatar, CaptainIdentityMenu, TierBadge } from "./captain.tsx";
import { CaptainChanges, Changes, useChanges, useCrewChanges } from "./changes.tsx";
import { BoxEvents, CrewBar, CrewMenu, CrewEvent, childReports } from "./crew.tsx";
import { Amber, DotGrid, Icon } from "./icon.tsx";
import { HtmlRender } from "./html-render.tsx";
import { markOf, SidebarButton, StatusMark, useAnswer, useNow, useQuestionId } from "./layout.tsx";
import { useLive } from "./live.ts";
import type { HistoryGap } from "./live.ts";
import { Reading, UserMessage } from "./reading.tsx";
import { chatTextOf, saveChatSnapshot, savePosition } from "./offline.ts";
import { Markdown } from "./markdown.tsx";
import { LostLogin, ModelPicker } from "./model-picker.tsx";
import { glide, Reveal, still, usePresence } from "./motion.tsx";
import type { PullSelection } from "./pr-index.ts";
import { PrPanel, PrPill, usePr } from "./pr.tsx";
import { ChecksDot } from "./pr-parts.tsx";
import type { PreviewAnnotation } from "./annotate.ts";
import { mergeDraft } from "./annotate.ts";
import { OpenBrowser } from "./open-browser.tsx";
import { Preview } from "./preview.tsx";
import { BoxesPanel } from "./box.tsx";
import { QueueTray } from "./queue.tsx";
import { Rail } from "./rail.tsx";
import type { Panel } from "./rail.tsx";
import type { PatchSummary } from "./review.ts";
import { SetupRow, useSandbox } from "./sandbox.tsx";
import {
  markSeen,
  markSeenLine,
  resurfacedFirst,
  seenLine,
  seenRev,
  useDeskView,
  useSessions,
} from "./sessions.tsx";
import { shareText } from "./share.ts";
import { skillCompletion, skillPrefix } from "./skill-completion.ts";
import { runs, StopButton } from "./stop.tsx";
import {
  attachmentInput,
  composerFor,
  Lightbox,
  Strip,
  Tiles,
  useAttachments,
  useComposerSize,
} from "./tiles.tsx";
import { briefOf } from "../protocol/activity.ts";
import { WorkRows } from "./tools.tsx";
import { firstUnseen, workedLabel, workedOf } from "./turns.ts";

const OPEN_TURNS = 3;

const EARLIER_AT_ONCE = 12;

const EARLIER_STEP = 10;

const NO_CREW: ReadonlyArray<Row> = [];

type Block =
  | { readonly kind: "line"; readonly line: Line; readonly index: number }
  | { readonly kind: "html"; readonly html: HtmlRenderArgs; readonly index: number }
  | { readonly kind: "work"; readonly lines: ReadonlyArray<Line>; readonly index: number };

const blocksOf = (lines: ReadonlyArray<Line>, split: ReadonlySet<number>) => {
  const blocks: Array<Block> = [];

  for (const [index, line] of lines.entries()) {
    const last = blocks.at(-1);

    if (line.role !== "tool") {
      blocks.push({ kind: "line", line, index });
    } else if (line.tool?.html !== undefined) {
      blocks.push({ kind: "html", html: line.tool.html, index });
    } else if (last?.kind === "work" && !split.has(index)) {
      blocks[blocks.length - 1] = { ...last, lines: [...last.lines, line] };
    } else {
      blocks.push({ kind: "work", lines: [line], index });
    }
  }

  return blocks;
};

export const asksOf = (lines: ReadonlyArray<Line>) =>
  lines.flatMap((line, index) =>
    line.role === "user" && line.origin !== "child" && line.origin !== "box" ? [index] : [],
  );

const earlierOf = (lines: ReadonlyArray<Line>, unseen: number, reached: number | undefined) => {
  const asks = asksOf(lines);

  const folded = Math.max(0, asks.length - OPEN_TURNS);

  const opened =
    reached === undefined ? folded : asks.findIndex((index) => (lines[index]?.id ?? 0) >= reached);

  const hidden = Math.min(folded, Math.max(0, opened));

  const from = hidden === 0 ? 0 : (asks[hidden] ?? 0);

  const step = hidden > EARLIER_AT_ONCE ? EARLIER_STEP : hidden;

  return from === 0 || (unseen >= 0 && unseen < from)
    ? { from: 0, hidden: 0, step: 0, next: 0 }
    : { from, hidden, step, next: lines[asks[hidden - step] ?? 0]?.id ?? 0 };
};

const ChangesRow = ({ summary, onOpen }: { summary: PatchSummary; onOpen: () => void }) => {
  const changed = `${summary.files} ${summary.files === 1 ? "file" : "files"} changed`;

  return (
    <button
      type="button"
      className="changes-row pressable"
      aria-label={`View changes, ${changed}`}
      onClick={onOpen}
    >
      <Icon name="diff" size={13} />
      <span>{changed}</span>
      <span className="diff-plus tabular">+{summary.additions}</span>
      <span className="diff-minus tabular">−{summary.deletions}</span>
      <Icon name="chevronRight" size={12} />
    </button>
  );
};

const CopyButton = ({ text, label = "Copy response" }: { text: string; label?: string }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timer = setTimeout(() => setCopied(false), 1600);

    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="icon-button pressable"
      data-copied={copied || undefined}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setCopied(true));
      }}
    >
      <Icon key={String(copied)} name={copied ? "check" : "copy"} size={14} />
    </button>
  );
};

const LONG_CHARS = 280;

const LONG_LINES = 4;

const PREVIEW_LINES = 3;

const isLong = (text: string) => text.length > LONG_CHARS || text.split("\n").length > LONG_LINES;

const previewOf = (text: string) => {
  const head = text
    .split("\n")
    .filter((each) => each.trim() !== "")
    .slice(0, PREVIEW_LINES)
    .join("\n");

  return `${head.slice(0, LONG_CHARS).trimEnd()}…`;
};

const ParentTurn = ({
  text,
  parent,
  arrived,
  tiles,
}: {
  text: string;
  parent: Row | undefined;
  arrived: boolean;
  tiles: ReactNode;
}) => {
  const [open, setOpen] = useState(false);

  const long = isLong(text);

  return (
    <div className="parent-turn" data-arrived={arrived || undefined}>
      <div className="parent-head">
        {parent?.kind === "captain" ? (
          <CaptainAvatar id={parent.id} avatar={parent.avatar} size={22} />
        ) : (
          <Icon name="thread" size={13} />
        )}
        <span className="parent-name">
          {parent === undefined ? "Captain" : displayName(parent)}
        </span>
      </div>
      {tiles}
      {long && !open ? (
        <p className="parent-preview">{previewOf(text)}</p>
      ) : (
        <div className="parent-body">
          <Markdown text={text} />
        </div>
      )}
      {long ? (
        <button
          type="button"
          className="parent-more pressable"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Show less" : "Show full brief"}
        </button>
      ) : null}
    </div>
  );
};

export const Said = ({
  line,
  arrived,
  endpoint,
  rows,
  parent,
  onOpen,
}: {
  line: Line;
  arrived: boolean;
  endpoint: Endpoint;
  rows: Rows;
  parent: Row | undefined;
  onOpen: (key: string) => void;
}) => {
  const tiles =
    line.files.length === 0 ? null : (
      <Tiles
        endpoint={endpoint}
        files={line.files}
        onOpen={(index) => onOpen(`${line.id}:${index}`)}
      />
    );

  if (line.role === "user" && line.origin === "parent") {
    return <ParentTurn text={line.text} parent={parent} arrived={arrived} tiles={tiles} />;
  }

  if (line.role === "user" && line.origin === "ship") {
    return (
      <div className="ship-turn" data-arrived={arrived || undefined}>
        <Icon name="branch" size={13} />
        <span>raiden asked for the pull request’s title and description</span>
      </div>
    );
  }

  if (line.role === "user" && line.origin === "child") {
    return (
      <>
        {childReports(line.text).map((report, index) => (
          <CrewEvent key={index} report={report} rows={rows} arrived={arrived} />
        ))}
        {tiles}
      </>
    );
  }

  if (line.role === "user" && line.origin === "box") {
    return <BoxEvents text={line.text} arrived={arrived} />;
  }

  return line.role === "user" ? (
    <div className="user-turn" data-arrived={arrived || undefined}>
      {tiles}
      {line.text === "" ? null : <UserMessage id={line.id} text={line.text} />}
    </div>
  ) : (
    <div className="assistant-turn">
      <div className="answer" data-role="assistant" data-reading-line={line.id}>
        {tiles}
        <Markdown text={line.text} />
      </div>
      {line.text.trim() === "" ? null : (
        <div className="answer-actions" data-arrived={arrived || undefined}>
          <CopyButton text={line.text} />
        </div>
      )}
    </div>
  );
};

const Thread = ({
  model,
  endpoint,
  rows,
  parent,
  unseen,
  hasEarlier,
  gaps,
  sourceCall,
  loadHistory,
  onReadHistory,
  initialReached,
  rememberHistory,
  summary,
  onOpen,
  onChanges,
  onRetry,
}: {
  model: Transcript;
  endpoint: Endpoint;
  rows: Rows;
  parent: Row | undefined;
  unseen: number;
  hasEarlier: boolean;
  gaps: ReadonlyArray<HistoryGap>;
  sourceCall: string | undefined;
  loadHistory: (gap?: HistoryGap) => Promise<void>;
  onReadHistory: () => void;
  initialReached: number | undefined;
  rememberHistory: (line: number) => void;
  summary: PatchSummary | undefined;
  onOpen: (key: string) => void;
  onChanges: () => void;
  onRetry: () => void;
}) => {
  const worked = workedOf(model.lines, model.busy);

  const [first] = useState(() => model.lines.at(-1)?.id ?? 0);

  const [reached, setReached] = useState(initialReached);

  const [loading, setLoading] = useState<number>();

  const [failed, setFailed] = useState<number>();

  const inner = useRef<HTMLDivElement>(null);
  const focused = useRef<string>(undefined);

  const anchor = useRef<() => void>(undefined);

  const unseenIndex = model.lines.findIndex((line) => line.id === unseen);

  const sourceIndex =
    sourceCall === undefined ? -1 : model.lines.findIndex((line) => line.tool?.call === sourceCall);

  const { from, hidden, step, next } = earlierOf(
    model.lines,
    sourceIndex >= 0 ? sourceIndex : unseenIndex,
    reached,
  );

  const gapsAt = Map.groupBy(gaps, (gap) => model.lines.findIndex((line) => line.id >= gap.upTo));

  const splits = new Set([unseenIndex, ...gapsAt.keys()]);

  const blocks = blocksOf(model.lines, splits).filter((block) => block.index >= from);

  const showWorking =
    model.busy &&
    model.streaming === "" &&
    !blocks.some(
      (block) => block.kind === "work" && block.lines.some((line) => line.tool?.running),
    );

  const showChanges = summary !== undefined && summary.files > 0;

  useLayoutEffect(() => {
    if (loading === undefined) {
      anchor.current?.();
      anchor.current = undefined;
    }
  }, [loading, reached]);

  useEffect(() => {
    if (sourceCall !== undefined && sourceIndex >= 0 && focused.current !== sourceCall) {
      const spot = inner.current?.querySelector("[data-call]");

      if (spot !== null && spot !== undefined) {
        focused.current = sourceCall;
        spot.scrollIntoView({ block: "center" });
      }
    }
  }, [sourceCall, sourceIndex]);

  const holdPosition = () => {
    const scroller = inner.current?.parentElement;

    if (scroller === null || scroller === undefined) {
      return;
    }

    const edge = scroller.getBoundingClientRect().top;

    const children = Array.from(inner.current?.children ?? []);

    const shown =
      children.find(
        (child) => child.contains(document.activeElement) && !child.classList.contains("earlier"),
      ) ??
      children.find(
        (child) =>
          !child.classList.contains("earlier") && child.getBoundingClientRect().bottom > edge,
      );

    if (shown !== undefined) {
      const top = shown.getBoundingClientRect().top + scroller.scrollTop;

      anchor.current = () => {
        if (shown.isConnected) {
          const shifted = shown.getBoundingClientRect().top + scroller.scrollTop;

          scroller.scrollTop += shifted - top;
        }
      };
    }

    onReadHistory();
  };

  const fetchPage = async (gap?: HistoryGap) => {
    const page = gap?.upTo ?? 0;

    holdPosition();
    setLoading(page);
    setFailed(undefined);

    try {
      await loadHistory(gap);

      if (gap === undefined) {
        setReached(0);
        rememberHistory(0);
      }
    } catch {
      setFailed(page);
    } finally {
      setLoading(undefined);
    }
  };

  const pageButton = (gap?: HistoryGap) => {
    const page = gap?.upTo ?? 0;

    const label = gap === undefined ? "Load earlier history" : "Load missing history";

    return (
      <button
        type="button"
        className="earlier pressable"
        disabled={loading !== undefined}
        data-reading-history={`history-${page}`}
        key={page}
        onClick={() => void fetchPage(gap)}
      >
        <Icon name="chevronDown" size={14} />
        <span aria-live="polite">
          {loading === page
            ? "Loading history…"
            : failed === page
              ? "Retry loading history"
              : label}
        </span>
      </button>
    );
  };

  return (
    <div className="thread-inner" ref={inner}>
      {sourceCall === undefined || sourceIndex >= 0 ? null : (
        <p className="quiet" role="status">
          {hasEarlier || gaps.length > 0
            ? "This Desk item isn’t in the loaded history. Load earlier or missing history to find it."
            : "This Desk item isn’t available in the transcript."}
        </p>
      )}
      {from === 0 ? (
        hasEarlier ? (
          pageButton()
        ) : null
      ) : (
        <button
          type="button"
          className="earlier pressable"
          data-reading-history="history-fold"
          aria-expanded={false}
          onClick={() => {
            holdPosition();
            setReached(next);
            rememberHistory(next);
          }}
        >
          <Icon name="chevronDown" size={14} />
          <span>
            Show {step} earlier {step === 1 ? "turn" : "turns"}
            {step < hidden ? ` (${hidden} hidden)` : null}
          </span>
        </button>
      )}
      {blocks.map((block) => {
        const took = worked.get(block.index);

        const entry = model.lines[block.index]?.id ?? 0;

        return (
          <Fragment key={`${block.kind}-${entry}`}>
            {gapsAt.get(block.index)?.map(pageButton)}
            {block.index === unseenIndex ? (
              <div className="new-divider" role="separator">
                <span>New</span>
              </div>
            ) : null}
            {took === undefined ? null : (
              <div className="worked" data-arrived={entry > first || undefined}>
                {workedLabel(took)}
              </div>
            )}
            {block.kind === "line" ? (
              <Said
                line={block.line}
                arrived={entry > first}
                endpoint={endpoint}
                rows={rows}
                parent={parent}
                onOpen={onOpen}
              />
            ) : null}
            {block.kind === "html" ? (
              <HtmlRender artifact={block.html} arrived={entry > first} />
            ) : null}
            {block.kind === "work" ? (
              <div
                className="worklog"
                data-reading-line={entry}
                data-arrived={entry > first || undefined}
                data-live={block.lines.some((line) => line.tool?.running === true) || undefined}
              >
                <WorkRows lines={block.lines} call={sourceCall} />
              </div>
            ) : null}
          </Fragment>
        );
      })}
      {gapsAt.get(-1)?.map(pageButton)}
      {model.busy && model.streaming !== "" ? (
        <div className="answer" data-streaming="true">
          <Markdown text={model.streaming} streaming />
        </div>
      ) : null}
      {showChanges || showWorking ? (
        <div className="turn-activity">
          {showWorking ? (
            <div className="live" role="status">
              <Amber pose="working" />
              <span>Working</span>
            </div>
          ) : null}
          {summary !== undefined && showChanges ? (
            <ChangesRow summary={summary} onOpen={onChanges} />
          ) : null}
        </div>
      ) : null}
      {!model.busy && model.stopped ? <p className="turn-stopped">Stopped</p> : null}
      {!model.busy && model.failure !== undefined ? (
        <div className="notice" data-tone="error">
          <Icon name="alert" size={14} />
          <span>{cleanFailure(model.failure)}</span>
          <button type="button" className="state-button pressable" onClick={onRetry}>
            <Icon name="refresh" size={13} />
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
};

const cleanFailure = (detail: string) => {
  const lower = detail.toLowerCase();

  if (lower.includes("<html") || lower.includes("<!doctype html")) {
    if (lower.includes("blocked-icon") || lower.includes("unable to load site")) {
      return "ChatGPT blocked this request. Retry, or switch models first.";
    }

    return "Provider returned an HTML error page instead of a model response.";
  }

  return detail;
};

export const forkable = (row: Row) =>
  row.kind !== "subagent" &&
  (Ui.guards.ready(row.ui) || Ui.guards.settled(row.ui) || Ui.guards.waiting(row.ui));

type Act = (action: string, run: (key: string) => Promise<void> | ReturnType<typeof rerun>) => void;

const StatusPill = ({ row }: { row: Row }) =>
  Ui.match(row.ui, {
    new: () => (
      <span className="pill" data-status="working">
        <DotGrid size={11} tone="working" />
        <span>Starting</span>
      </span>
    ),
    cloning: () => (
      <span className="pill" data-status="working">
        <DotGrid size={11} tone="working" />
        <span>Cloning</span>
      </span>
    ),
    ready: () => null,
    running_turn: () => (
      <span className="pill" data-status="working">
        <Amber pose="working" />
        <span>Working</span>
      </span>
    ),
    running_command: (running) => (
      <span className="pill" data-status="working" title={running.command}>
        <Amber pose="working" />
        <span className="pill-text">Running {briefOf(running.command)}</span>
      </span>
    ),
    settled: () => null,
    waiting: () => (
      <span className="pill">
        <span>Waiting on you</span>
      </span>
    ),
    shipping: () => (
      <span className="pill" data-status="working">
        <DotGrid size={11} tone="working" />
        <span>Handing off</span>
      </span>
    ),
    pr_open: (open) => (
      <a
        className="pill pressable"
        data-status="unseen"
        data-merged={open.merged}
        href={`https://github.com/${row.repo}/pull/${open.number}`}
        target="_blank"
        rel="noreferrer"
      >
        <Icon name={open.merged === true ? "check" : "branch"} size={11} />
        <span>
          {open.merged === true ? "Merged" : "PR"} #{open.number}
        </span>
      </a>
    ),
    pulled: (pulled) => (
      <span className="pill" data-status="asleep">
        <Amber pose="sleeping" />
        Pulled · {pulled.machine}
      </span>
    ),
    resuming: () => (
      <span className="pill" data-status="working">
        <DotGrid size={11} tone="working" />
        <span>Resuming</span>
      </span>
    ),
    deleted: () => null,
    error: () => (
      <span className="pill" data-status="failed">
        <span className="dot" />
        <span>Failed</span>
      </span>
    ),
  });

const Failure = ({
  row,
  cause,
  detail,
  act,
}: {
  row: Row;
  cause: "ship" | "clone";
  detail: string;
  act: Act;
}) => {
  if (cause === "ship") {
    return (
      <div className="session-state" data-state="handoff_failed" data-tone="error">
        <Icon name="alert" size={14} />
        <span>Hand-off failed: {detail}</span>
      </div>
    );
  }

  return (
    <div className="session-state" data-state="clone_failed" data-tone="error">
      <Icon name="alert" size={14} />
      <span>
        Couldn’t clone {row.repo}: {detail}
      </span>
      <button
        type="button"
        className="state-button pressable"
        onClick={() =>
          act("retry", async (key) =>
            retryClone({ base: window.location.origin, session: row.id, headers: {} }, key),
          )
        }
      >
        Retry
      </button>
    </div>
  );
};

const Asked = ({
  row,
  asked,
  act,
}: {
  row: Row;
  asked: typeof Ui.cases.waiting.Type;
  act: Act;
}) => {
  const { call } = asked;
  const { answer, busy } = useAnswer(row.id, call);

  return (
    <div className="session-state" data-state="waiting" role="status">
      <span className="asked-question">Waiting on you: {asked.question}</span>
      {asked.browser === undefined ? null : (
        <OpenBrowser session={row.id} className="state-button asked-option pressable" />
      )}
      {asked.options?.map(({ label, detail }) => (
        <button
          key={label}
          type="button"
          className="state-button asked-option pressable"
          disabled={call === undefined || busy}
          onClick={() => {
            if (call !== undefined) {
              act(`answer ${call} ${label}`, async (key) => {
                const result = await answer(
                  { base: window.location.origin, session: row.id, headers: {} },
                  { call, text: label, by: "chat" },
                  key,
                );

                if (!result.sent) {
                  throw new Error(`${result.error} Your answer was not sent.`);
                }
              });
            }
          }}
        >
          <span>{label}</span>
          {detail === undefined ? null : <span className="asked-detail">{detail}</span>}
        </button>
      ))}
    </div>
  );
};

const composerStatus = (row: Row, act: Act) =>
  Ui.match(row.ui, {
    waiting: (asked) => <Asked row={row} asked={asked} act={act} />,
    new: () => null,
    cloning: () => (
      <div className="session-state">
        <DotGrid size={13} tone="working" />
        <span>Cloning {row.repo}…</span>
      </div>
    ),
    ready: () => null,
    running_turn: () => null,
    running_command: () => null,
    settled: () => null,
    shipping: () => (
      <div className="session-state" data-state="shipping">
        <DotGrid size={13} tone="working" />
        <span>Committing and pushing for the hand-off…</span>
      </div>
    ),
    pr_open: () => null,
    pulled: () => null,
    resuming: () => (
      <div className="session-state">
        <DotGrid size={13} tone="working" />
        <span>Resuming…</span>
      </div>
    ),
    deleted: () => null,
    error: (error) =>
      error.cause === "ship" || error.cause === "clone" ? (
        <Failure row={row} cause={error.cause} detail={error.detail} act={act} />
      ) : null,
  });

export const ComposerStatus = ({ row, act }: { row: Row | undefined; act: Act }) => {
  const banner = row === undefined ? null : composerStatus(row, act);

  return <Reveal open={banner !== null}>{banner}</Reveal>;
};

const useUnseen = (session: string, row: Row | undefined, model: Option.Option<Transcript>) => {
  const [before] = useState(() => ({ rev: seenRev(session), line: seenLine(session) }));

  const [unseen, setUnseen] = useState<number>();

  const lines = Option.getOrUndefined(model)?.lines;

  if (unseen === undefined && row !== undefined && lines !== undefined) {
    const index = before.rev > 0 && row.rev > before.rev ? firstUnseen(lines, before.line) : -1;

    setUnseen(lines[index]?.id ?? -1);
  }

  const lastLine = lines?.at(-1)?.id ?? 0;

  useEffect(() => {
    if (lastLine > 0) {
      markSeenLine(session, lastLine);
    }
  }, [session, lastLine]);

  return unseen ?? -1;
};

const SessionComposer = ({
  question,
  skills,
  endpoint,
  inputRef,
  placeholder,
  note,
  onNote,
  children,
  status,
  modelPicker,
  stopButton,
}: {
  endpoint: Endpoint;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  note: string | undefined;
  onNote: (message: string | undefined) => void;
  children: ReactNode;
  status: ReactNode;
  modelPicker: ReactNode;
  stopButton: ReactNode;
  question: string | undefined;
  skills: ReadonlyArray<string>;
}) => {
  const { answer, busy } = useAnswer(endpoint.session, question);
  const attachments = useAttachments(composerFor(endpoint));
  useComposerSize(inputRef, attachments.text);
  const trouble = note ?? attachments.note ?? attachments.failure;
  const empty = attachments.text.trim() === "" && attachments.held.length === 0;
  const sendable = attachments.ready && !empty;

  const input = attachmentInput((picked) => onNote(attachments.add(picked)));

  const send = async (call?: string) => {
    const submission = attachments.begin();

    if (submission === undefined) {
      return;
    }

    onNote(undefined);

    try {
      if (call === undefined) {
        await submit(endpoint, submission.text, submission.key, submission.files);
      } else {
        const result = await answer(
          endpoint,
          { call, text: submission.text, files: submission.files, by: "chat" },
          submission.key,
        );

        if (!result.sent) {
          submission.finish(result.error);

          return;
        }
      }

      submission.finish();
    } catch (error) {
      submission.finish(String(error));
    }
  };

  const list = useId();
  const [caret, setCaret] = useState(-1);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  const prefix = skillPrefix(attachments.text, caret);

  const matches =
    dismissed || prefix === undefined
      ? []
      : skills.filter((skill) => skill.toLowerCase().startsWith(prefix.toLowerCase()));

  const active = Math.min(index, matches.length - 1);
  const selected = matches[active];

  useEffect(() => {
    if (selected !== undefined) {
      document.getElementById(`${list}-${active}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [active, list, selected]);

  const pick = (name: string) => {
    const input = inputRef.current;

    const edit = skillCompletion(attachments.text, caret, name);

    if (
      input === null ||
      edit === undefined ||
      input.selectionStart !== caret ||
      input.selectionEnd !== caret
    ) {
      return;
    }

    input.setRangeText(edit.replacement, edit.start, edit.end, "end");
    attachments.setText(input.value);
    setDismissed(true);
    input.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      selected !== undefined &&
      !event.nativeEvent.isComposing &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      ["ArrowDown", "ArrowUp", "Tab", "Enter", "Escape"].includes(event.key)
    ) {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        setDismissed(true);
      } else if (event.key === "ArrowDown") {
        setIndex((active + 1) % matches.length);
      } else if (event.key === "ArrowUp") {
        setIndex((active + matches.length - 1) % matches.length);
      } else {
        pick(selected);
      }

      return;
    }

    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <>
      <Reveal open={trouble !== undefined}>
        <div className="composer-note" data-tone="error" role="alert">
          <Icon name="alert" size={13} />
          <span>{trouble}</span>
        </div>
      </Reveal>
      {children}
      <div className="composer-tray">
        {status}
        <form
          className="composer"
          data-open="true"
          onDragOver={input.onDragOver}
          onDrop={input.onDrop}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Strip held={attachments.held} onRemove={attachments.remove} />
          <textarea
            ref={inputRef}
            aria-label="Message"
            placeholder={placeholder}
            rows={1}
            value={attachments.text}
            aria-autocomplete="list"
            aria-controls={selected === undefined ? undefined : list}
            aria-activedescendant={selected === undefined ? undefined : `${list}-${active}`}
            onBlur={() => setDismissed(true)}
            onSelect={({ currentTarget }) =>
              setCaret(
                currentTarget.selectionStart === currentTarget.selectionEnd
                  ? currentTarget.selectionStart
                  : -1,
              )
            }
            onChange={({ currentTarget }) => {
              attachments.setText(currentTarget.value);
              setCaret(currentTarget.selectionStart);
              setDismissed(false);
              setIndex(0);
            }}
            onKeyDown={onKeyDown}
            onPaste={input.onPaste}
          />
          {selected !== undefined && (
            <div className="skill-menu" id={list} role="listbox" aria-label="Skills">
              {matches.map((skill, position) => (
                <button
                  type="button"
                  tabIndex={-1}
                  role="option"
                  key={skill}
                  id={`${list}-${position}`}
                  aria-selected={position === active}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(skill)}
                >
                  ${skill}
                </button>
              ))}
            </div>
          )}
          <div className="composer-bar">
            {input.button}
            <div className="composer-spacer" />
            {modelPicker}
            {question !== undefined && (
              <button
                className="state-button pressable"
                type="button"
                disabled={busy || !sendable || attachments.text.trim() === ""}
                onClick={() => void send(question)}
              >
                Answer
              </button>
            )}
            {empty && stopButton ? (
              stopButton
            ) : (
              <button
                className="send-button pressable"
                type="submit"
                disabled={!sendable}
                aria-label="Send"
              >
                <Icon name="arrowUp" size={16} />
              </button>
            )}
          </div>
        </form>
      </div>
    </>
  );
};

const useSwipeBack = (host: RefObject<HTMLElement | null>) => {
  const router = useRouter();
  const canGoBack = useCanGoBack();

  const drag = useRef<{ x: number; y: number; at: number; distance: number } | undefined>(
    undefined,
  );

  const finish = (cancel: boolean) => {
    const active = drag.current;
    drag.current = undefined;
    const chat = host.current;

    if (!chat || !active) {
      return;
    }

    chat.style.removeProperty("translate");

    if (!active.distance) {
      return;
    }

    const dx = active.distance;
    const elapsed = performance.now() - active.at;
    const back = !cancel && (dx > chat.clientWidth * 0.35 || (dx > 55 && dx > 0.6 * elapsed));

    if (!still()) {
      chat.animate([{ translate: dx + "px" }, { translate: back ? "100%" : "0px" }], {
        duration: 160,
        easing: "ease-out",
      });
    }

    if (back) {
      if (canGoBack) {
        router.history.back();
      } else {
        void router.navigate({ to: "/", viewTransition: false });
      }
    }
  };

  return {
    onTouchStart: (event: TouchEvent) => {
      const first = event.touches[0];

      if (
        event.touches.length !== 1 ||
        !first ||
        first.clientX > 24 ||
        window.innerWidth >= 768 ||
        (window.visualViewport?.scale ?? 1) !== 1
      ) {
        finish(true);

        return;
      }

      drag.current = { x: first.clientX, y: first.clientY, at: performance.now(), distance: 0 };
    },
    onTouchMove: (event: TouchEvent) => {
      const active = drag.current;
      const touch = event.touches[0];

      if (!active || !touch) {
        return;
      }

      const dx = touch.clientX - active.x;

      if (!active.distance) {
        const dy = Math.abs(touch.clientY - active.y);

        if (Math.max(Math.abs(dx), dy) < 8) {
          return;
        }

        if (dx <= dy * 1.25) {
          drag.current = undefined;

          return;
        }
      }

      active.distance = Math.max(0, dx);

      if (!still()) {
        host.current?.style.setProperty("translate", active.distance + "px");
      }
    },
    onTouchEnd: () => finish(false),
    onTouchCancel: () => finish(true),
  };
};

const ChatReminders = ({ session, call }: { session: string; call: string | undefined }) => {
  const { view, snoozed } = useDeskView();

  const reminders = resurfacedFirst(
    view.briefs.filter(
      (brief) =>
        brief.session === session &&
        brief.id.includes(":reminder:") &&
        !brief.dismissed &&
        !snoozed.has(brief.id),
    ),
    view.resurfaced,
  );

  return reminders.length === 0 ? null : (
    <section className="chat-reminders" aria-label="Reminders">
      {reminders.map((brief) => (
        <details key={brief.id} open={call !== undefined && brief.id === deskItemId(session, call)}>
          <summary>
            <span>Reminder</span> {brief.title}
          </summary>
          <Markdown text={brief.body} streaming={false} />
          <Link to="/desk" search={{ item: brief.id }}>
            Open in Desk <Icon name="arrowRight" size={13} />
          </Link>
        </details>
      ))}
    </section>
  );
};

export const Chat = ({
  session,
  sourceCall,
  sourcePanel,
}: {
  session: string;
  sourceCall?: string | undefined;
  sourcePanel?: Panel | undefined;
}) => {
  const reminderCall = sourceCall?.startsWith("reminder:") === true;
  const transcriptCall = reminderCall ? undefined : sourceCall;

  const endpoint = useMemo(
    () => ({ base: window.location.origin, session, headers: {} }) satisfies Endpoint,
    [session],
  );

  const {
    view,
    history,
    loadHistory,
    connection,
    reading,
    rememberReading,
    reached,
    rememberHistory,
  } = useLive(endpoint);

  const sessions = useSessions();
  const readingHost = useRef<HTMLElement>(null);
  const swipeBack = useSwipeBack(readingHost);
  const readingActive = useRef(false);

  const row = sessions.rows.get(session);
  const question = useQuestionId(row);

  const status = row && Ui.guards.waiting(row.ui) && question === undefined ? undefined : row;

  const now = useNow();

  const parentRow =
    row?.parent !== undefined && row.parent !== null ? sessions.rows.get(row.parent) : undefined;

  const forkedFrom = row?.forkedFrom ?? undefined;

  const forkedRow = forkedFrom === undefined ? undefined : sessions.rows.get(forkedFrom);

  const grandRow =
    parentRow?.parent !== undefined && parentRow.parent !== null
      ? sessions.rows.get(parentRow.parent)
      : undefined;

  const captain = [row, parentRow, grandRow].find((each) => each?.kind === "captain");

  const navigate = useNavigate();

  const forking = useRef<string>(undefined);

  const [busyFork, setBusyFork] = useState(false);

  const [busySettle, setBusySettle] = useState(false);

  const [busyDelete, setBusyDelete] = useState(false);

  const toggleSettle = async () => {
    if (row === undefined || busySettle) {
      return;
    }

    setBusySettle(true);
    setNote(undefined);

    try {
      await settle(endpoint, row.settled !== true);
    } catch (error) {
      setNote(String(error));
    } finally {
      setBusySettle(false);
    }
  };

  const remove = async () => {
    if (row === undefined || busyDelete) {
      return;
    }

    setBusyDelete(true);
    setNote(undefined);

    try {
      await deleteSession(endpoint);

      if (parentRow !== undefined) {
        await navigate({ to: "/s/$sessionId", params: { sessionId: parentRow.id } });
      } else {
        await navigate({ to: "/" });
      }
    } catch (error) {
      setNote(String(error));
    } finally {
      setBusyDelete(false);
    }
  };

  const seen = row?.rev;

  useEffect(() => {
    if (seen !== undefined) {
      markSeen(session, seen);
    }
  }, [session, seen]);

  const [skills, setSkills] = useState<ReadonlyArray<string>>([REPO_SETUP, AUTOMATIONS]);

  useEffect(() => {
    let current = true;

    void skillsStatus(endpoint).then(
      (status) => {
        if (current) {
          setSkills([
            ...new Set([REPO_SETUP, AUTOMATIONS, ...status.skills.map((skill) => skill.name)]),
          ]);
        }
      },
      () => undefined,
    );

    return () => {
      current = false;
    };
  }, [endpoint]);

  const draft = composerFor(endpoint);

  const [stopping, setStopping] = useState(false);

  const [note, setNote] = useState<string>();

  const [selectedPanel, setPanel] = useState(sourcePanel);
  const [selectedPr, setSelectedPr] = useState<PullSelection>();
  const project = row !== undefined && row.repo !== null;
  const panel = project ? selectedPanel : undefined;

  const [expanded, setExpanded] = useState(false);

  const [initialReading] = useState(reading);

  const [away, setAway] = useState(reading?.pinned === false);

  const jump = usePresence(away);

  const pinned = useRef(transcriptCall !== undefined ? false : (reading?.pinned ?? true));

  const gliding = useRef(false);

  const diffState = useChanges(endpoint, project ? row.rev : undefined);

  const isCaptain = row?.kind === "captain";

  const totalSpend = useMemo(() => crewSpend(sessions.rows, session), [sessions.rows, session]);

  const spendLabel = isCaptain
    ? "Crew spend"
    : row?.kind !== "subagent" && crewOf(sessions.rows, session).length > 0
      ? "Thread spend"
      : "Spend";

  const children = useMemo(
    () => (isCaptain ? threadsOf(sessions.rows, session) : NO_CREW),
    [isCaptain, sessions.rows, session],
  );

  const crewChanges = useCrewChanges(
    endpoint.base,
    endpoint.headers,
    children,
    panel === "changes",
  );

  const filesChanged = crewChanges.reduce(
    (sum, each) => sum + (each.summary?.files ?? 0),
    diffState.summary?.files ?? 0,
  );

  const sendFeedbackTo = useCallback(
    async (to: string, message: string) => {
      try {
        await submit({ ...endpoint, session: to }, message, crypto.randomUUID(), []);
      } catch (error) {
        setNote(String(error));
        throw error;
      }
    },
    [endpoint],
  );

  const sendFeedback = async (message: string) => sendFeedbackTo(session, message);

  const [storedPreviewNotes, setStoredPreviewNotes] = useState<{
    readonly session: string;
    readonly items: ReadonlyArray<PreviewAnnotation>;
  }>({ session, items: [] });

  const previewNotes = storedPreviewNotes.session === session ? storedPreviewNotes.items : [];

  const setPreviewNotes = (items: ReadonlyArray<PreviewAnnotation>) =>
    setStoredPreviewNotes({ session, items });

  const addPreviewToChat = (message: string) => {
    draft.setText((current) => mergeDraft(current, message));
    setPreviewNotes([]);

    if (typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches) {
      openPanel(undefined);
    }

    requestAnimationFrame(() => composer.current?.focus());
  };

  const keys = useRef(new Map<string, string>());

  const act: Act = (name, run) => {
    const key = keys.current.get(name) ?? crypto.randomUUID();

    keys.current.set(name, key);
    setNote(undefined);
    void (async () => {
      try {
        await run(key);
        keys.current.delete(name);
      } catch (error) {
        if (Predicate.hasProperty(error, "status")) {
          keys.current.delete(name);
        }

        setNote(String(error));
      }
    })();
  };

  const fork = async () => {
    const id = forking.current ?? crypto.randomUUID();

    forking.current = id;
    setBusyFork(true);
    setNote(undefined);

    try {
      await forkSession(
        { base: endpoint.base, headers: endpoint.headers },
        { id, from: session },
        id,
      );
      forking.current = undefined;
      await navigate({ to: "/s/$sessionId", params: { sessionId: id } });
    } catch (error) {
      if (Predicate.hasProperty(error, "status")) {
        forking.current = undefined;
      }

      setNote(String(error));
    } finally {
      setBusyFork(false);
    }
  };

  const [opened, setOpened] = useState<string>();

  const composer = useRef<HTMLTextAreaElement>(null);

  const takeBack = (back: ReadonlyArray<HandedBack>) => {
    draft.setText((now) =>
      [...back.map(({ text }) => text), now].filter((part) => part.trim() !== "").join("\n\n"),
    );
    draft.restore(back.flatMap(({ files }) => files));
    composer.current?.focus();
  };

  const thread = useRef<HTMLDivElement>(null);

  const savedAt = useRef(0);

  const pending = useRef<
    { readonly lines: Parameters<typeof chatTextOf>[0]; readonly fresh: number } | undefined
  >(undefined);

  const savedFor = useRef<string>(undefined);

  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const model = useMemo(
    () => (history === undefined ? Option.none() : historyTranscript(history)),
    [history],
  );

  const hasTranscript = Option.isSome(model);
  const unseen = useUnseen(session, row, model);

  const queued = Option.match(model, { onNone: () => [], onSome: (value) => value.queued });

  const showsTurn = Option.exists(model, ({ busy }) => busy);

  const settled = Option.match(model, {
    onNone: () => 0,
    onSome: (value) => value.lines.filter((line) => line.tool?.running === false).length,
  });

  const moment = `${settled}:${row?.ui._tag ?? ""}:${row?.rev ?? ""}`;

  const sandbox = useSandbox(endpoint, project ? moment : undefined);

  const sandboxState =
    row !== undefined && Ui.guards.running_command(row.ui)
      ? "running"
      : sandbox.status?.running === true
        ? "on"
        : "off";

  const prState = usePr(endpoint, project ? moment : undefined);

  const { pr } = prState;

  const prCrew = useMemo(
    () => (isCaptain ? crewOf(sessions.rows, session) : NO_CREW),
    [isCaptain, sessions.rows, session],
  );

  const hasPulls =
    panel === "pr" || prState.count > 0 || prCrew.length > 0 || prState.loaded.state === "failed";

  const gallery = useMemo(
    () =>
      Option.match(model, {
        onNone: () => [],
        onSome: (value) =>
          value.lines.flatMap((line) =>
            line.files.map((tile, index) => ({ key: `${line.id}:${index}`, tile })),
          ),
      }),
    [model],
  );

  const index = gallery.findIndex((item) => item.key === opened);
  const current = gallery[index];

  const serving =
    (sandbox.status?.servers.length ?? 0) > 0 ||
    Option.exists(model, (value) =>
      value.lines.some((line) => line.tool?.name === "serve" && !line.tool.failed),
    );

  const scrollToBottom = useCallback(() => {
    const element = thread.current;

    if (element !== null) {
      readingActive.current = false;
      pinned.current = true;
      gliding.current = !still();
      element.scrollTo({ top: element.scrollHeight, behavior: still() ? "auto" : "smooth" });
      setAway(false);
    }
  }, []);

  useLayoutEffect(() => {
    const element = thread.current;

    if (element !== null && initialReading !== undefined) {
      element.scrollTop = initialReading.top;
    }

    return () => {
      if (element !== null) {
        rememberReading({ top: element.scrollTop, pinned: pinned.current });
      }
    };
  }, [initialReading, rememberReading]);

  useLayoutEffect(() => {
    const element = thread.current;

    if (element !== null && pinned.current && !gliding.current) {
      element.scrollTo({ top: element.scrollHeight });
    }
  }, [view, forkedFrom, diffState.summary]);

  useEffect(() => {
    const element = thread.current;

    if (element === null) {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (pinned.current && !gliding.current) {
        element.scrollTo({ top: element.scrollHeight });
      }
    });

    observer.observe(element);
    const content = element.querySelector(".thread-inner");

    if (content !== null) {
      observer.observe(content);
    }

    return () => observer.disconnect();
  }, [hasTranscript]);

  useEffect(() => {
    if (
      unseen >= 0 &&
      transcriptCall === undefined &&
      reading === undefined &&
      !readingActive.current
    ) {
      thread.current?.querySelector(".new-divider")?.scrollIntoView({ block: "nearest" });
    }
  }, [unseen, reading, transcriptCall]);

  const onScroll = () => {
    const element = thread.current;

    if (element === null) {
      return;
    }

    const below = element.scrollHeight - element.scrollTop - element.clientHeight;

    if (gliding.current) {
      gliding.current = below > 2;

      return;
    }

    pinned.current = !readingActive.current && below < 120;
    rememberReading({ top: element.scrollTop, pinned: pinned.current });
    setAway(below > 160);

    const now = Date.now();

    if (now - savedAt.current > 1500) {
      savedAt.current = now;
      const range = element.scrollHeight - element.clientHeight;

      void savePosition(session, range <= 0 ? 0 : element.scrollTop / range);
    }
  };

  const stopGliding = () => {
    gliding.current = false;
  };

  const stop = async () => {
    setStopping(true);
    setNote(undefined);

    try {
      takeBack((await interrupt(endpoint)).back);
    } catch (error) {
      if (!Predicate.hasProperty(error, "status")) {
        takeBack(queued.filter(({ origin }) => origin === "user"));
      }

      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setStopping(false);
    }
  };

  const title = row === undefined ? session : displayName(row);

  const flush = useCallback(() => {
    flushTimer.current = undefined;

    const next = pending.current;

    pending.current = undefined;

    if (next === undefined) {
      return;
    }

    const text = chatTextOf(next.lines);

    if (text === "") {
      return;
    }

    savedFor.current = session;
    void saveChatSnapshot({ id: session, title, text, fresh: next.fresh });
  }, [session, title]);

  useLayoutEffect(() => {
    if (Option.isNone(model)) {
      return;
    }

    pending.current = { lines: model.value.lines, fresh: Date.now() };

    if (savedFor.current !== session) {
      flush();

      return;
    }

    flushTimer.current ??= setTimeout(flush, 1200);
  }, [session, model, flush]);

  useEffect(() => {
    return () => {
      if (flushTimer.current !== undefined) {
        clearTimeout(flushTimer.current);
      }

      flush();
    };
  }, [flush]);

  const openPanel = (next: Panel | undefined) => {
    const update = () => {
      setPanel(next);

      if (next === undefined) {
        setSelectedPr(undefined);
        setExpanded(false);
      }
    };

    if (panel === undefined || next === undefined) {
      glide(next === undefined ? "close" : "open", update);
    } else {
      update();
    }
  };

  const togglePanel = (next: Panel) => openPanel(panel === next ? undefined : next);

  const managed = row === undefined || row.kind === "subagent" ? undefined : row;

  const share =
    row === undefined ? null : (
      <CopyButton text={shareText(row, window.location.origin)} label="Copy for a local agent" />
    );

  return (
    <main ref={readingHost} className="chat" data-ui={row?.ui._tag} data-panel={panel}>
      <Reading
        key={session}
        host={readingHost}
        composer={composer}
        session={session}
        captains={captainsOf(sessions.rows).map((each) => each.id)}
        captain={captain?.id ?? session}
        settled={managed?.settled === true}
        onCaptain={(id) => {
          void navigate({ to: "/s/$sessionId", params: { sessionId: id } });
        }}
        onSettle={managed === undefined || busySettle ? undefined : () => void toggleSettle()}
        onAdd={(text) => draft.setText((current) => mergeDraft(current, text))}
        onInsert={() => {
          readingActive.current = false;
        }}
        onRead={() => {
          readingActive.current = true;
          pinned.current = false;
          gliding.current = false;
        }}
      />
      <div className="chat-body workspace" data-panel={panel} data-expanded={expanded || undefined}>
        <div className="chat-column">
          <header className="header chat-header">
            <div className="chat-header-edge" aria-hidden="true" />
            <div className="header-side">
              <SidebarButton />
            </div>
            <div className="title-pill">
              {parentRow === undefined ? null : (
                <Link
                  to="/s/$sessionId"
                  params={{ sessionId: parentRow.id }}
                  className="title-parent pressable"
                  aria-label={`Back to ${displayName(parentRow)}`}
                  title={`Back to ${displayName(parentRow)}`}
                >
                  {parentRow.kind === "captain" ? (
                    <CaptainAvatar id={parentRow.id} avatar={parentRow.avatar} size={26} />
                  ) : (
                    <Icon name="thread" size={14} />
                  )}
                  <Icon name="chevronRight" size={11} />
                </Link>
              )}
              {row?.kind === "captain" ? (
                <CaptainAvatar id={row.id} avatar={row.avatar} size={28} travels />
              ) : null}
              <h1 className="chat-title" title={title}>
                {title}
              </h1>
              {row === undefined || row.kind === "captain" ? null : <TierBadge kind={row.kind} />}
              {row === undefined || markOf(row, true, now) === "quiet" ? null : (
                <StatusMark mark={markOf(row, true, now)} />
              )}
              {row?.kind === "captain" ? (
                <div className="title-identity">
                  <CaptainIdentityMenu row={row} />
                </div>
              ) : null}
            </div>
            <div className="header-actions">
              {connection === "reconnecting" ? (
                <span className="title-note" role="status">
                  Reconnecting…
                </span>
              ) : null}
              <div className="desktop-only">{share}</div>
            </div>
          </header>
          <div
            className="thread"
            data-scroll
            ref={thread}
            onScroll={onScroll}
            onWheel={stopGliding}
            {...swipeBack}
            onTouchMove={(event) => {
              stopGliding();
              swipeBack.onTouchMove(event);
            }}
          >
            {forkedFrom === undefined ? null : (
              <div className="fork-crumb" data-forked-from={forkedFrom}>
                <Link
                  to="/s/$sessionId"
                  params={{ sessionId: forkedFrom }}
                  className="fork-crumb-link pressable"
                >
                  <Icon name="fork" size={13} />
                  <span>
                    Forked from{" "}
                    {forkedRow === undefined ? forkedFrom.slice(0, 8) : displayName(forkedRow)}
                  </span>
                </Link>
              </div>
            )}
            {Option.match(model, {
              onNone: () => (
                <div className="thread-inner quiet">
                  {view === undefined ? "Loading…" : "Unreadable view."}
                </div>
              ),
              onSome: (value) => (
                <Thread
                  model={value}
                  endpoint={endpoint}
                  rows={sessions.rows}
                  parent={parentRow}
                  unseen={unseen}
                  hasEarlier={history?.items[0]?.kind === "earlier"}
                  sourceCall={transcriptCall}
                  gaps={history?.items.filter((item) => item.kind === "gap") ?? []}
                  loadHistory={loadHistory}
                  initialReached={reached}
                  rememberHistory={rememberHistory}
                  onReadHistory={() => {
                    pinned.current = false;
                    gliding.current = false;
                  }}
                  summary={diffState.summary}
                  onOpen={setOpened}
                  onChanges={() => openPanel("changes")}
                  onRetry={() => act("rerun", async (key) => rerun(endpoint, key))}
                />
              ),
            })}
          </div>
          <ChatReminders session={session} call={reminderCall ? sourceCall : undefined} />
          <div className="composer-wrap">
            <div className="perch">
              <CrewBar
                rows={sessions.rows}
                session={session}
                waits={
                  !Option.exists(model, (value) => value.busy) &&
                  !(row !== undefined && Ui.guards.waiting(row.ui))
                }
                now={now}
              />
              {jump.mounted ? (
                <button
                  type="button"
                  className="jump pressable"
                  data-state={jump.state}
                  inert={jump.state === "closing"}
                  aria-label="Jump to latest"
                  title="Latest"
                  onClick={scrollToBottom}
                >
                  <Icon name="arrowDown" size={15} />
                </button>
              ) : null}
            </div>
            <SessionComposer
              question={
                status !== undefined && Ui.guards.waiting(status.ui) ? status.ui.call : undefined
              }
              skills={skills}
              endpoint={endpoint}
              inputRef={composer}
              placeholder={
                Option.exists(model, (value) => value.lines.length > 0) ? "Reply" : "Ask anything…"
              }
              note={note}
              onNote={setNote}
              status={<ComposerStatus row={status} act={act} />}
              modelPicker={<ModelPicker endpoint={endpoint} view={view} onError={setNote} />}
              stopButton={
                stopping || (row !== undefined && runs(row.ui, showsTurn)) ? (
                  <StopButton busy={stopping} onStop={() => void stop()} />
                ) : null
              }
            >
              <LostLogin view={view} />
              <Reveal open={queued.length > 0}>
                <QueueTray
                  endpoint={endpoint}
                  queued={queued}
                  onTake={(item) => takeBack([item])}
                  onError={setNote}
                />
              </Reveal>
            </SessionComposer>
          </div>
        </div>
        {panel === undefined ? null : (
          <aside className="panel">
            <div className="panel-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                className="tab"
                aria-selected={panel === "changes"}
                onClick={() => setPanel("changes")}
              >
                <span>Changes</span>
                {filesChanged === 0 ? null : (
                  <span className="tab-count tabular">{filesChanged}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                className="tab"
                aria-selected={panel === "preview"}
                onClick={() => setPanel("preview")}
              >
                {serving ? <span className="preview-live-dot" aria-hidden="true" /> : null}
                <span>Preview</span>
                {previewNotes.length === 0 ? null : (
                  <span className="tab-count tabular">{previewNotes.length}</span>
                )}
              </button>
              {row === undefined ? null : (
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={panel === "boxes"}
                  onClick={() => setPanel("boxes")}
                >
                  <Icon name="box" size={12} />
                  <span>Boxes</span>
                </button>
              )}
              {!hasPulls ? null : (
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={panel === "pr"}
                  aria-label="Pull requests"
                  title="Pull requests"
                  onClick={() => setPanel("pr")}
                >
                  <Icon name="branch" size={12} />
                  <span>PRs</span>
                  {pr === undefined ? null : <ChecksDot rollup={pr.checksRollup} />}
                </button>
              )}
              <div className="panel-actions">
                <button
                  type="button"
                  className="icon-button pressable desktop-only"
                  aria-label={expanded ? "Dock side panel" : "Expand side panel"}
                  title={expanded ? "Dock side panel" : "Expand side panel"}
                  onClick={() => glide("panel", () => setExpanded((value) => !value))}
                >
                  <Icon name={expanded ? "compress" : "expand"} size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button pressable"
                  aria-label="Close panel"
                  onClick={() => openPanel(undefined)}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            </div>
            <div className="panel-body" data-scroll>
              {panel === "changes" && isCaptain ? (
                <CaptainChanges
                  session={session}
                  loaded={diffState.loaded}
                  crew={crewChanges}
                  now={now}
                  onSendFeedback={sendFeedbackTo}
                />
              ) : null}
              {panel === "changes" && !isCaptain ? (
                <Changes
                  endpoint={endpoint}
                  loaded={diffState.loaded}
                  onSendFeedback={sendFeedbackTo}
                />
              ) : null}
              {panel === "pr" ? (
                <PrPanel
                  endpoint={endpoint}
                  loaded={prState.loaded}
                  media={gallery.map((item) => item.tile)}
                  now={now}
                  onRefresh={prState.refresh}
                  crew={prCrew}
                  selected={selectedPr}
                  onSelect={setSelectedPr}
                  onSend={sendFeedbackTo}
                />
              ) : null}
              {panel === "preview" ? (
                <Preview
                  endpoint={endpoint}
                  servers={sandbox.status?.servers}
                  onSandboxChange={sandbox.setStatus}
                  annotations={previewNotes}
                  onAnnotationsChange={setPreviewNotes}
                  onAddToChat={addPreviewToChat}
                  onSendFeedback={sendFeedback}
                />
              ) : null}
              {panel === "boxes" && project ? <BoxesPanel repo={row.repo} /> : null}
            </div>
          </aside>
        )}
      </div>
      <Rail
        share={share}
        row={row}
        session={session}
        captain={captain}
        crew={<CrewMenu key={session} rows={sessions.rows} session={session} now={now} />}
        panel={panel}
        onPanel={togglePanel}
        diffFiles={diffState.summary?.files ?? 0}
        previewNotes={previewNotes.length}
        serving={serving}
        pr={pr}
        hasPulls={hasPulls}
        shipping={row !== undefined && Ui.guards.shipping(row.ui)}
        actions={{
          settle:
            managed === undefined
              ? undefined
              : {
                  label: managed.settled === true ? "Unsettle" : "Settle",
                  settled: managed.settled === true,
                  run: () => void toggleSettle(),
                  disabled: busySettle,
                },
          fork:
            managed === undefined
              ? undefined
              : {
                  label: "Fork",
                  run: () => void fork(),
                  disabled: busyFork || !forkable(managed),
                },
          remove:
            row === undefined
              ? undefined
              : {
                  label: "Delete",
                  run: () => void remove(),
                  disabled: busyDelete,
                },
          spend: totalSpend === null ? undefined : { label: spendLabel, spend: totalSpend },
        }}
        connection={connection}
        sandbox={sandboxState}
        setup={
          sandbox.status?.setup === undefined ? null : (
            <SetupRow
              endpoint={endpoint}
              setup={sandbox.status.setup}
              running={
                row !== undefined && Ui.guards.running_command(row.ui) && row.ui.command === SETUP
                  ? "setup"
                  : sandboxState
              }
              onStatus={sandbox.setStatus}
              onStop={() => void stop()}
            />
          )
        }
        status={
          <>
            {row === undefined ||
            (pr !== undefined && Ui.guards.pr_open(row.ui)) ||
            (showsTurn &&
              (Ui.guards.running_turn(row.ui) || Ui.guards.running_command(row.ui))) ? null : (
              <StatusPill row={row} />
            )}
            {pr === undefined ? null : (
              <PrPill
                pr={pr}
                onOpen={() => {
                  setSelectedPr({ session, number: pr.number });
                  openPanel("pr");
                }}
              />
            )}
          </>
        }
      />
      {current === undefined ? null : (
        <Lightbox
          src={fileUrl(endpoint, current.tile.file)}
          name={current.tile.name}
          video={current.tile.kind === "video"}
          previous={gallery[index - 1] && (() => setOpened(gallery[index - 1]?.key))}
          next={gallery[index + 1] && (() => setOpened(gallery[index + 1]?.key))}
          onClose={() => setOpened(undefined)}
        />
      )}
    </main>
  );
};
