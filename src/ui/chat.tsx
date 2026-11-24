import { Link, useNavigate } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { forkSession, retryClone, settle, ship, submit } from "../protocol/client.ts";
import type { Line, Transcript } from "../protocol/conversation.ts";
import { transcript } from "../protocol/conversation.ts";
import type { Row } from "../protocol/home.ts";
import { childrenOf, firstLine } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import type { ShipAction } from "../session/state.ts";
import { Changes, useChanges } from "./changes.tsx";
import { Icon, Spinner } from "./icon.tsx";
import { markOf, SidebarButton, StatusMark, useNow } from "./layout.tsx";
import { useLive } from "./live.ts";
import { Markdown } from "./markdown.tsx";
import { LostLogin, ModelPicker } from "./model-picker.tsx";
import { ChecksDot, PrPanel, PrPill, usePr } from "./pr.tsx";
import { Preview } from "./preview.tsx";
import { BoxesPanel } from "./box.tsx";
import { SandboxChip, useSandbox } from "./sandbox.tsx";
import { markSeen, useSessions } from "./sessions.tsx";
import type { Picked } from "./tiles.tsx";
import { Lightbox, Strip, Tiles, useAttachments } from "./tiles.tsx";
import { ToolRow } from "./tools.tsx";

type Pending = { readonly text: string; readonly files: string; readonly key: string };

type Block =
  | { readonly kind: "line"; readonly line: Line }
  | { readonly kind: "work"; readonly lines: ReadonlyArray<Line> };

const blocksOf = (lines: ReadonlyArray<Line>) => {
  const blocks: Array<Block> = [];

  for (const line of lines) {
    const last = blocks.at(-1);

    if (line.role !== "tool") {
      blocks.push({ kind: "line", line });
    } else if (last?.kind === "work") {
      blocks[blocks.length - 1] = { kind: "work", lines: [...last.lines, line] };
    } else {
      blocks.push({ kind: "work", lines: [line] });
    }
  }

  return blocks;
};

const CopyButton = ({ text }: { text: string }) => {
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
      aria-label={copied ? "Copied" : "Copy response"}
      title={copied ? "Copied" : "Copy"}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setCopied(true));
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
    </button>
  );
};

const Said = ({
  line,
  endpoint,
  onOpen,
}: {
  line: Line;
  endpoint: Endpoint;
  onOpen: (src: string) => void;
}) => {
  const tiles =
    line.files.length === 0 ? null : (
      <Tiles endpoint={endpoint} files={line.files} onOpen={onOpen} />
    );

  return line.role === "user" ? (
    <div className="user-turn">
      {tiles}
      {line.text === "" ? null : <div className="user-message">{line.text}</div>}
    </div>
  ) : (
    <div className="assistant-turn">
      <div className="answer" data-role="assistant">
        {tiles}
        <Markdown text={line.text} />
      </div>
      {line.text.trim() === "" ? null : (
        <div className="answer-actions">
          <CopyButton text={line.text} />
        </div>
      )}
    </div>
  );
};

const Thread = ({
  model,
  endpoint,
  onOpen,
}: {
  model: Transcript;
  endpoint: Endpoint;
  onOpen: (src: string) => void;
}) => (
  <div className="thread-inner">
    {blocksOf(model.lines).map((block, index) =>
      block.kind === "line" ? (
        <Said
          key={`${block.line.id}-${index}`}
          line={block.line}
          endpoint={endpoint}
          onOpen={onOpen}
        />
      ) : (
        <div
          className="worklog"
          data-live={block.lines.some((line) => line.tool?.running === true) || undefined}
          key={`work-${block.lines[0]?.tool?.call ?? index}`}
        >
          {block.lines.map((line) =>
            line.tool === undefined ? null : (
              <ToolRow key={line.tool.call} line={line} tool={line.tool} />
            ),
          )}
        </div>
      ),
    )}
    {model.busy && model.streaming !== "" ? (
      <div className="answer" data-streaming="true">
        <Markdown text={model.streaming} streaming />
      </div>
    ) : null}
    {model.busy ? (
      <div className="live">
        <Spinner size={13} />
        <span className="shimmer">Working</span>
      </div>
    ) : null}
    {!model.busy && model.failure !== undefined ? (
      <div className="notice" data-tone="error">
        <Icon name="alert" size={14} />
        <span>{cleanFailure(model.failure)}</span>
      </div>
    ) : null}
  </div>
);

const cleanFailure = (detail: string) => {
  const lower = detail.toLowerCase();

  if (lower.includes("<html") || lower.includes("<!doctype html")) {
    if (lower.includes("blocked-icon") || lower.includes("unable to load site")) {
      return "ChatGPT blocked the Worker request (403 HTML). Retry or switch models.";
    }

    return "Provider returned an HTML error page instead of a model response.";
  }

  return detail;
};

const SHIP_LABEL = { ship: "Ship", update: "Push update" } satisfies Record<
  typeof ShipAction.Type,
  string
>;

const offered = (ui: Ui) => ("ship" in ui ? ui.ship : undefined);

const forkable = (row: Row) =>
  row.kind !== "subagent" &&
  (row.parent === undefined || row.parent === null) &&
  (Ui.guards.ready(row.ui) || Ui.guards.settled(row.ui));

type Act = (action: string, run: (key: string) => ReturnType<typeof ship>) => void;

const StatusPill = ({ row }: { row: Row }) =>
  Ui.match(row.ui, {
    new: () => (
      <span className="pill" data-status="working">
        <Spinner size={11} />
        <span>Starting</span>
      </span>
    ),
    cloning: () => (
      <span className="pill" data-status="working">
        <Spinner size={11} />
        <span>Cloning</span>
      </span>
    ),
    ready: () => null,
    running_turn: () => (
      <span className="pill" data-status="working">
        <Spinner size={11} />
        <span>Working</span>
      </span>
    ),
    running_command: (running) => (
      <span className="pill" data-status="working" title={running.command}>
        <Spinner size={11} />
        <span className="pill-text">Running {running.command}</span>
      </span>
    ),
    settled: () => null,
    shipping: () => (
      <span className="pill" data-status="working">
        <Spinner size={11} />
        <span>Shipping</span>
      </span>
    ),
    pr_open: (open) => (
      <a
        className="pill pressable"
        data-status="unseen"
        href={`https://github.com/${row.repo}/pull/${open.number}`}
        target="_blank"
        rel="noreferrer"
      >
        <Icon name="branch" size={11} />
        <span>PR #{open.number}</span>
      </a>
    ),
    pulled: (pulled) => (
      <span className="pill" data-status="asleep">
        Pulled · {pulled.machine}
      </span>
    ),
    resuming: () => (
      <span className="pill" data-status="working">
        <Spinner size={11} />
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
  cause: string;
  detail: string;
  act: Act;
}) => {
  if (cause === "ship") {
    return (
      <div className="session-state" data-state="ship_failed" data-tone="error">
        <Icon name="alert" size={14} />
        <span>Ship failed: {detail}</span>
      </div>
    );
  }

  if (cause !== "clone") {
    return null;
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

const State = ({ row, act }: { row: Row; act: Act }) =>
  Ui.match(row.ui, {
    new: () => null,
    cloning: () => (
      <div className="session-state">
        <Spinner size={13} />
        <span>Cloning {row.repo}…</span>
      </div>
    ),
    ready: () => null,
    running_turn: () => null,
    running_command: (running) => (
      <div className="session-state" data-state="running_command">
        <Spinner size={13} />
        <span>
          Running <code>{running.command}</code>
        </span>
      </div>
    ),
    settled: () => null,
    shipping: () => (
      <div className="session-state" data-state="shipping">
        <Spinner size={13} />
        <span>Committing, pushing and opening a pull request…</span>
      </div>
    ),
    pr_open: (open) => (
      <div className="session-state" data-state="pr_open">
        <Icon name="branch" size={13} />
        <span>
          <a
            href={`https://github.com/${row.repo}/pull/${open.number}`}
            target="_blank"
            rel="noreferrer"
          >
            Pull request #{open.number}
          </a>{" "}
          is open on {row.repo}.
        </span>
      </div>
    ),
    pulled: () => null,
    resuming: () => (
      <div className="session-state">
        <Spinner size={13} />
        <span>Resuming…</span>
      </div>
    ),
    deleted: () => null,
    error: (error) => <Failure row={row} cause={error.cause} detail={error.detail} act={act} />,
  });

export const Chat = ({ session }: { session: string }) => {
  const endpoint = useMemo(
    () => ({ base: window.location.origin, session, headers: {} }) satisfies Endpoint,
    [session],
  );

  const { view, connection } = useLive(endpoint);

  const sessions = useSessions();

  const row = sessions.rows.get(session);

  const now = useNow();

  const children = useMemo(() => childrenOf(sessions.rows, session), [sessions.rows, session]);

  const parentRow =
    row?.parent !== undefined && row.parent !== null ? sessions.rows.get(row.parent) : undefined;

  const forkedRow =
    row?.forkedFrom !== undefined && row.forkedFrom !== null
      ? sessions.rows.get(row.forkedFrom)
      : undefined;

  const navigate = useNavigate();

  const forking = useRef<string>(undefined);

  const [busyFork, setBusyFork] = useState(false);

  const [busySettle, setBusySettle] = useState(false);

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

  const seen = row?.rev;

  const action = row === undefined ? undefined : offered(row.ui);

  useEffect(() => {
    if (seen !== undefined) {
      markSeen(session, seen);
    }
  }, [session, seen]);

  const [draft, setDraft] = useState("");

  const [note, setNote] = useState<string>();

  const [panel, setPanel] = useState<"changes" | "preview" | "pr" | "boxes">();

  const [expanded, setExpanded] = useState(false);

  const [away, setAway] = useState(false);

  const diffState = useChanges(endpoint, row?.rev);

  const sendFeedback = async (message: string) => {
    try {
      await submit(endpoint, message, crypto.randomUUID(), []);
    } catch (error) {
      setNote(String(error));
      throw error;
    }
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

  const failed = useRef<Pending>(undefined);

  const [opened, setOpened] = useState<string>();

  const attachments = useAttachments(endpoint);

  const attach = (picked: ReadonlyArray<Picked>) => {
    setNote(attachments.add(picked));
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files);

    if (pasted.length > 0) {
      event.preventDefault();
      attach(pasted.map((file) => ({ blob: file, name: file.name || "Pasted image" })));
    }
  };

  const sendable = attachments.ready && (draft.trim() !== "" || attachments.held.length > 0);

  const thread = useRef<HTMLDivElement>(null);

  const model = view === undefined ? Option.none() : transcript(view);

  const settled = Option.match(model, {
    onNone: () => 0,
    onSome: (value) => value.lines.filter((line) => line.tool?.running === false).length,
  });

  const moment = `${settled}:${row?.ui._tag ?? ""}:${row?.rev ?? ""}`;

  const sandbox = useSandbox(endpoint, moment);

  const prState = usePr(endpoint, moment);

  const pr = prState.loaded.state === "loaded" ? prState.loaded.pr : undefined;

  const media = useMemo(
    () =>
      Option.match(model, {
        onNone: () => [],
        onSome: (value) => value.lines.flatMap((line) => line.files),
      }),
    [model],
  );

  const serving =
    (sandbox.status?.servers.length ?? 0) > 0 ||
    Option.exists(model, (value) =>
      value.lines.some((line) => line.tool?.name === "serve" && !line.tool.failed),
    );

  const scrollToBottom = useCallback(() => {
    const element = thread.current;

    if (element !== null) {
      element.scrollTo({ top: element.scrollHeight });
      setAway(false);
    }
  }, []);

  useEffect(() => {
    const element = thread.current;

    if (element === null) {
      return;
    }

    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 120;

    if (nearBottom) {
      element.scrollTo({ top: element.scrollHeight });
    }
  }, [view]);

  const onScroll = () => {
    const element = thread.current;

    if (element === null) {
      return;
    }

    setAway(element.scrollHeight - element.scrollTop - element.clientHeight > 160);
  };

  const send = async () => {
    const text = draft.trim();

    const files = attachments.files;

    if (!sendable) {
      return;
    }

    const joined = files.join(",");

    const key =
      failed.current?.text === text && failed.current.files === joined
        ? failed.current.key
        : crypto.randomUUID();

    setDraft("");
    setNote(undefined);

    try {
      const receipt = await submit(endpoint, text, key, files);

      failed.current = undefined;
      attachments.clear();

      if (!receipt.accepted) {
        setNote("Already sent.");
      }
    } catch (error) {
      failed.current = { text, files: joined, key };
      setDraft(text);
      setNote(String(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const title = row === undefined ? session : (row.title ?? firstLine(row.prompt));

  return (
    <main className="chat" data-ui={row?.ui._tag}>
      <header className="header chat-header">
        <Link to="/" className="back icon-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <SidebarButton />
        <div className="header-title">
          <h1 className="chat-title" title={title}>
            {row?.kind === "captain" ? (
              <span className="captain-badge">
                <Icon name="bolt" size={11} />
                <span>Captain</span>
              </span>
            ) : null}
            <span>{title}</span>
          </h1>
          {row === undefined ? null : (
            <div className="header-sub chat-repo">
              {row.repo} · raiden/{session.slice(0, 8)}
            </div>
          )}
        </div>
        <div className="header-actions">
          <span className="connection" data-state={connection}>
            {connection}
          </span>
          {row === undefined || (pr !== undefined && Ui.guards.pr_open(row.ui)) ? null : (
            <StatusPill row={row} />
          )}
          {pr === undefined ? null : <PrPill pr={pr} onOpen={() => setPanel("pr")} />}
          {row === undefined ? null : (
            <button
              type="button"
              className="header-button button pressable"
              aria-label="Boxes"
              aria-pressed={panel === "boxes"}
              onClick={() => setPanel((open) => (open === "boxes" ? undefined : "boxes"))}
            >
              <Icon name="columns" size={14} />
              <span>Boxes</span>
            </button>
          )}
          <button
            type="button"
            className="header-button button pressable"
            aria-label="Preview"
            aria-pressed={panel === "preview"}
            onClick={() => setPanel((open) => (open === "preview" ? undefined : "preview"))}
          >
            {serving ? (
              <span className="preview-live-dot" aria-hidden="true" />
            ) : (
              <Icon name="globe" size={14} />
            )}
            <span>Preview</span>
          </button>
          <button
            type="button"
            className="header-button button pressable changes-button"
            aria-label="Changes"
            aria-pressed={panel === "changes"}
            onClick={() => setPanel((open) => (open === "changes" ? undefined : "changes"))}
          >
            <Icon name="diff" size={14} />
            {diffState.summary === undefined ? (
              <span>Changes</span>
            ) : (
              <span className="diff-stat tabular">
                {diffState.summary.additions > 0 ? (
                  <span className="stat-add">+{diffState.summary.additions}</span>
                ) : null}
                {diffState.summary.deletions > 0 ? (
                  <span className="stat-del">−{diffState.summary.deletions}</span>
                ) : null}
              </span>
            )}
          </button>
          {row === undefined || row.kind === "subagent" ? null : (
            <button
              type="button"
              className="header-button button pressable"
              aria-label={row.settled === true ? "Unsettle" : "Settle"}
              data-settled={row.settled === true || undefined}
              disabled={busySettle}
              title={
                row.settled === true
                  ? "Move back to active sessions"
                  : "Settle session (archive to Settled; you can always unsettle)"
              }
              onClick={() => void toggleSettle()}
            >
              {busySettle ? (
                <Spinner size={12} />
              ) : (
                <Icon name={row.settled === true ? "refresh" : "check"} size={14} />
              )}
              <span>{row.settled === true ? "Unsettle" : "Settle"}</span>
            </button>
          )}
          {row === undefined || row.kind === "subagent" ? null : (
            <button
              type="button"
              className="header-button button pressable"
              aria-label="Fork"
              data-fork
              disabled={busyFork || !forkable(row)}
              title="Fork this session: copy the conversation and the workspace into a new session"
              onClick={() => void fork()}
            >
              {busyFork ? <Spinner size={12} /> : <Icon name="fork" size={14} />}
              <span>Fork</span>
            </button>
          )}
          {action === undefined ? null : (
            <button
              type="button"
              className="header-button button pressable"
              data-primary="true"
              data-ship={action}
              onClick={() => act("ship", async (key) => ship(endpoint, key))}
            >
              <Icon name="branch" size={14} />
              <span>{SHIP_LABEL[action]}</span>
            </button>
          )}
        </div>
      </header>
      <div className="chat-body workspace" data-panel={panel} data-expanded={expanded || undefined}>
        <div className="chat-column">
          {parentRow === undefined ? null : (
            <div className="parent-crumb">
              <Link
                to="/s/$sessionId"
                params={{ sessionId: parentRow.id }}
                className="parent-crumb-link pressable"
              >
                <Icon name="chevronLeft" size={13} />
                <span>Back to {parentRow.title ?? firstLine(parentRow.prompt)}</span>
              </Link>
            </div>
          )}
          {row?.forkedFrom === undefined || row.forkedFrom === null ? null : (
            <div className="parent-crumb" data-forked-from={row.forkedFrom}>
              <Link
                to="/s/$sessionId"
                params={{ sessionId: row.forkedFrom }}
                className="parent-crumb-link pressable"
              >
                <Icon name="fork" size={13} />
                <span>
                  Forked from{" "}
                  {forkedRow === undefined
                    ? row.forkedFrom.slice(0, 8)
                    : (forkedRow.title ?? firstLine(forkedRow.prompt))}
                </span>
              </Link>
            </div>
          )}
          {children.length === 0 ? null : (
            <div className="fleet-strip" aria-label="Subagents">
              <span className="fleet-label">
                Subagents <span className="tabular">{children.length}</span>
              </span>
              <div className="fleet-pills">
                {children.map((child) => (
                  <Link
                    key={child.id}
                    to="/s/$sessionId"
                    params={{ sessionId: child.id }}
                    className="fleet-pill pressable"
                    title={child.title ?? child.prompt}
                  >
                    <StatusMark mark={markOf(child, false, now)} />
                    <span className="fleet-pill-title">
                      {child.title ?? firstLine(child.prompt)}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}
          {row === undefined ? null : <State row={row} act={act} />}
          <div className="thread" data-scroll ref={thread} onScroll={onScroll}>
            {Option.match(model, {
              onNone: () => (
                <div className="thread-inner quiet">
                  {view === undefined ? "Loading…" : "Unreadable view."}
                </div>
              ),
              onSome: (value) => <Thread model={value} endpoint={endpoint} onOpen={setOpened} />,
            })}
          </div>
          {away ? (
            <button type="button" className="jump pressable" onClick={scrollToBottom}>
              <Icon name="arrowDown" size={13} />
              <span>Latest</span>
            </button>
          ) : null}
          <div className="composer-wrap">
            {(note ?? attachments.failure) === undefined ? null : (
              <div className="composer-note" data-tone="error" role="alert">
                <Icon name="alert" size={13} />
                <span>{note ?? attachments.failure}</span>
              </div>
            )}
            <LostLogin view={view} />
            <form
              className="composer"
              data-open="true"
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes("Files")) {
                  event.preventDefault();
                }
              }}
              onDrop={(event) => {
                const dropped = Array.from(event.dataTransfer.files);

                if (dropped.length > 0) {
                  event.preventDefault();
                  attach(dropped.map((file) => ({ blob: file, name: file.name })));
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <Strip held={attachments.held} onRemove={attachments.remove} />
              <textarea
                aria-label="Message"
                placeholder="Ask raiden…"
                rows={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
              />
              <div className="composer-bar">
                <label
                  className="composer-tool icon-button pressable"
                  aria-label="Attach"
                  title="Attach image or video"
                >
                  <Icon name="plus" size={16} />
                  <input
                    type="file"
                    accept="image/*,video/*"
                    multiple
                    hidden
                    onChange={(event) => {
                      attach(
                        Array.from(event.target.files ?? [], (file) => ({
                          blob: file,
                          name: file.name,
                        })),
                      );
                      event.target.value = "";
                    }}
                  />
                </label>
                <div className="composer-spacer" />
                <ModelPicker endpoint={endpoint} view={view} onError={setNote} />
                <SandboxChip
                  endpoint={endpoint}
                  status={sandbox.status}
                  running={row?.ui._tag === "running_command"}
                  onStatus={sandbox.setStatus}
                  onError={setNote}
                />
                <button
                  className="send-button pressable"
                  type="submit"
                  disabled={!sendable}
                  aria-label="Send"
                >
                  <Icon name="arrowUp" size={15} />
                </button>
              </div>
            </form>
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
                {diffState.summary === undefined ? null : (
                  <span className="tab-count tabular">{diffState.summary.files}</span>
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
              </button>
              {row === undefined ? null : (
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={panel === "boxes"}
                  onClick={() => setPanel("boxes")}
                >
                  <Icon name="columns" size={12} />
                  <span>Boxes</span>
                </button>
              )}
              {prState.loaded.state === "none" ? null : (
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={panel === "pr"}
                  onClick={() => setPanel("pr")}
                >
                  <Icon name="branch" size={12} />
                  <span>{pr === undefined ? "PR" : `PR #${pr.number}`}</span>
                  {pr === undefined ? null : <ChecksDot rollup={pr.checksRollup} />}
                </button>
              )}
              <div className="panel-actions">
                <button
                  type="button"
                  className="icon-button pressable desktop-only"
                  aria-label={expanded ? "Dock side panel" : "Expand side panel"}
                  title={expanded ? "Dock side panel" : "Expand side panel"}
                  onClick={() => setExpanded((value) => !value)}
                >
                  <Icon name={expanded ? "compress" : "expand"} size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button pressable"
                  aria-label="Close panel"
                  onClick={() => {
                    setPanel(undefined);
                    setExpanded(false);
                  }}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            </div>
            <div className="panel-body" data-scroll>
              {panel === "changes" ? (
                <Changes
                  endpoint={endpoint}
                  loaded={diffState.loaded}
                  onSendFeedback={sendFeedback}
                />
              ) : null}
              {panel === "pr" ? (
                <PrPanel
                  endpoint={endpoint}
                  loaded={prState.loaded}
                  media={media}
                  onRefresh={prState.refresh}
                  onAnswer={prState.accept}
                  onSend={sendFeedback}
                />
              ) : null}
              {panel === "preview" ? (
                <Preview
                  endpoint={endpoint}
                  servers={sandbox.status?.servers}
                  onSandboxChange={sandbox.setStatus}
                  onStartServer={() =>
                    void sendFeedback("Start the dev server and serve it for live preview.")
                  }
                />
              ) : null}
              {panel === "boxes" && row !== undefined ? <BoxesPanel repo={row.repo} /> : null}
            </div>
          </aside>
        )}
      </div>
      {opened === undefined ? null : <Lightbox src={opened} onClose={() => setOpened(undefined)} />}
    </main>
  );
};
