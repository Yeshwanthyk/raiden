import { Link, useNavigate } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { forkSession, rerun, retryClone, settle, ship, submit } from "../protocol/client.ts";
import type { Line, Transcript } from "../protocol/conversation.ts";
import { transcript } from "../protocol/conversation.ts";
import type { Row } from "../protocol/home.ts";
import { displayName } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import type { ShipAction } from "../session/state.ts";
import { CaptainAvatar, TierBadge } from "./captain.tsx";
import { Changes, useChanges } from "./changes.tsx";
import { CrewBar, CrewEvent, reportOf } from "./crew.tsx";
import { Icon, Spinner } from "./icon.tsx";
import { markOf, SidebarButton, StatusMark, useNow } from "./layout.tsx";
import { useLive } from "./live.ts";
import { Markdown } from "./markdown.tsx";
import { LostLogin, ModelPicker } from "./model-picker.tsx";
import { glide, Reveal, still, usePresence } from "./motion.tsx";
import { ChecksDot, PrPanel, PrPill, usePr } from "./pr.tsx";
import { Preview } from "./preview.tsx";
import { BoxesPanel } from "./box.tsx";
import { Rail } from "./rail.tsx";
import type { Panel } from "./rail.tsx";
import { SandboxChip, useSandbox } from "./sandbox.tsx";
import { markSeen, markSeenLine, seenLine, seenRev, useSessions } from "./sessions.tsx";
import type { Picked } from "./tiles.tsx";
import { Lightbox, Strip, Tiles, useAttachments } from "./tiles.tsx";
import { ToolRow } from "./tools.tsx";
import { firstUnseen, workedLabel, workedOf } from "./turns.ts";

type Pending = { readonly text: string; readonly files: string; readonly key: string };

type Block =
  | { readonly kind: "line"; readonly line: Line; readonly index: number }
  | { readonly kind: "work"; readonly lines: ReadonlyArray<Line>; readonly index: number };

const blocksOf = (lines: ReadonlyArray<Line>, split: number) => {
  const blocks: Array<Block> = [];

  for (const [index, line] of lines.entries()) {
    const last = blocks.at(-1);

    if (line.role !== "tool") {
      blocks.push({ kind: "line", line, index });
    } else if (last?.kind === "work" && index !== split) {
      blocks[blocks.length - 1] = { ...last, lines: [...last.lines, line] };
    } else {
      blocks.push({ kind: "work", lines: [line], index });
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
      data-copied={copied || undefined}
      aria-label={copied ? "Copied" : "Copy response"}
      title={copied ? "Copied" : "Copy"}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setCopied(true));
      }}
    >
      <Icon key={String(copied)} name={copied ? "check" : "copy"} size={14} />
    </button>
  );
};

const Said = ({
  line,
  arrived,
  endpoint,
  rows,
  onOpen,
}: {
  line: Line;
  arrived: boolean;
  endpoint: Endpoint;
  rows: Rows;
  onOpen: (src: string) => void;
}) => {
  const tiles =
    line.files.length === 0 ? null : (
      <Tiles endpoint={endpoint} files={line.files} onOpen={onOpen} />
    );

  const report = line.role === "user" ? reportOf(line.text) : undefined;

  if (report !== undefined) {
    return <CrewEvent report={report} rows={rows} arrived={arrived} />;
  }

  return line.role === "user" ? (
    <div className="user-turn" data-arrived={arrived || undefined}>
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
  unseen,
  onOpen,
  onRetry,
}: {
  model: Transcript;
  endpoint: Endpoint;
  rows: Rows;
  unseen: number;
  onOpen: (src: string) => void;
  onRetry: () => void;
}) => {
  const worked = workedOf(model.lines, model.busy);

  const [first] = useState(() => model.lines.length);

  return (
    <div className="thread-inner">
      {blocksOf(model.lines, unseen).map((block) => {
        const took = worked.get(block.index);

        return (
          <Fragment key={`${block.kind}-${block.index}`}>
            {block.index === unseen ? (
              <div className="new-divider" role="separator">
                <span>New</span>
              </div>
            ) : null}
            {took === undefined ? null : (
              <div className="worked" data-arrived={block.index >= first || undefined}>
                {workedLabel(took)}
              </div>
            )}
            {block.kind === "line" ? (
              <Said
                line={block.line}
                arrived={block.index >= first}
                endpoint={endpoint}
                rows={rows}
                onOpen={onOpen}
              />
            ) : (
              <div
                className="worklog"
                data-arrived={block.index >= first || undefined}
                data-live={block.lines.some((line) => line.tool?.running === true) || undefined}
              >
                {block.lines.map((line) =>
                  line.tool === undefined ? null : (
                    <ToolRow key={line.tool.call} line={line} tool={line.tool} />
                  ),
                )}
              </div>
            )}
          </Fragment>
        );
      })}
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

const SHIP_LABEL = { ship: "Ship", update: "Push update" } satisfies Record<
  typeof ShipAction.Type,
  string
>;

const offered = (ui: Ui) => ("ship" in ui ? ui.ship : undefined);

const forkable = (row: Row) =>
  row.kind !== "subagent" && (Ui.guards.ready(row.ui) || Ui.guards.settled(row.ui));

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
  cause: "ship" | "clone";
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

const stated = (ui: Ui) =>
  Ui.match(ui, {
    new: () => false,
    cloning: () => true,
    ready: () => false,
    running_turn: () => false,
    running_command: () => true,
    settled: () => false,
    shipping: () => true,
    pr_open: () => true,
    pulled: () => false,
    resuming: () => true,
    deleted: () => false,
    error: (error) => error.cause === "ship" || error.cause === "clone",
  });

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
    error: (error) =>
      error.cause === "ship" || error.cause === "clone" ? (
        <Failure row={row} cause={error.cause} detail={error.detail} act={act} />
      ) : null,
  });

const useUnseen = (session: string, row: Row | undefined, model: Option.Option<Transcript>) => {
  const [before] = useState(() => ({ rev: seenRev(session), line: seenLine(session) }));

  const [unseen, setUnseen] = useState<number>();

  const lines = Option.getOrUndefined(model)?.lines;

  if (unseen === undefined && row !== undefined && lines !== undefined) {
    setUnseen(before.rev > 0 && row.rev > before.rev ? firstUnseen(lines, before.line) : -1);
  }

  const lastLine = lines?.at(-1)?.id ?? 0;

  useEffect(() => {
    if (lastLine > 0) {
      markSeenLine(session, lastLine);
    }
  }, [session, lastLine]);

  return unseen ?? -1;
};

export const Chat = ({ session }: { session: string }) => {
  const endpoint = useMemo(
    () => ({ base: window.location.origin, session, headers: {} }) satisfies Endpoint,
    [session],
  );

  const { view, connection } = useLive(endpoint);

  const sessions = useSessions();

  const row = sessions.rows.get(session);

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

  const [panel, setPanel] = useState<Panel>();

  const [expanded, setExpanded] = useState(false);

  const [away, setAway] = useState(false);

  const jump = usePresence(away);

  const pinned = useRef(true);

  const gliding = useRef(false);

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

  const unseen = useUnseen(session, row, model);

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
      pinned.current = true;
      gliding.current = !still();
      element.scrollTo({ top: element.scrollHeight, behavior: still() ? "auto" : "smooth" });
      setAway(false);
    }
  }, []);

  useEffect(() => {
    const element = thread.current;

    if (element !== null && pinned.current) {
      element.scrollTo({ top: element.scrollHeight });
    }
  }, [view, forkedFrom]);

  useEffect(() => {
    const element = thread.current;

    if (element === null) {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (pinned.current) {
        element.scrollTo({ top: element.scrollHeight });
      }
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (unseen >= 0) {
      thread.current?.querySelector(".new-divider")?.scrollIntoView({ block: "nearest" });
    }
  }, [unseen]);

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

    pinned.current = below < 120;
    setAway(below > 160);
  };

  const stopGliding = () => {
    gliding.current = false;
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

  const title = row === undefined ? session : displayName(row);

  const trouble = note ?? attachments.failure;

  const openPanel = (next: Panel | undefined) => {
    const update = () => {
      setPanel(next);

      if (next === undefined) {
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

  const runShip = () => act("ship", async (key) => ship(endpoint, key));

  const managed = row === undefined || row.kind === "subagent" ? undefined : row;

  return (
    <main className="chat" data-ui={row?.ui._tag} data-panel={panel}>
      <div className="chat-body workspace" data-panel={panel} data-expanded={expanded || undefined}>
        <div className="chat-column">
          <header className="header chat-header">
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
                    <CaptainAvatar id={parentRow.id} size={26} />
                  ) : (
                    <Icon name="thread" size={14} />
                  )}
                  <Icon name="chevronRight" size={11} />
                </Link>
              )}
              {row?.kind === "captain" ? <CaptainAvatar id={row.id} size={28} travels /> : null}
              <h1 className="chat-title" title={title}>
                {title}
              </h1>
              {row === undefined || row.kind === "captain" ? null : <TierBadge kind={row.kind} />}
              {row === undefined || markOf(row, true, now) === "quiet" ? null : (
                <StatusMark mark={markOf(row, true, now)} />
              )}
            </div>
            <div className="header-actions">
              {connection === "reconnecting" ? (
                <span className="title-note" role="status">
                  Reconnecting…
                </span>
              ) : null}
              {action === undefined ? null : (
                <button
                  type="button"
                  className="header-button button pressable"
                  data-primary="true"
                  data-ship={action}
                  onClick={runShip}
                >
                  <span>{SHIP_LABEL[action]}</span>
                </button>
              )}
            </div>
          </header>
          <div
            className="thread"
            data-scroll
            ref={thread}
            onScroll={onScroll}
            onWheel={stopGliding}
            onTouchMove={stopGliding}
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
                  unseen={unseen}
                  onOpen={setOpened}
                  onRetry={() => act("rerun", async (key) => rerun(endpoint, key))}
                />
              ),
            })}
          </div>
          <div className="composer-wrap">
            {jump.mounted ? (
              <button
                type="button"
                className="jump pressable"
                data-state={jump.state}
                inert={jump.state === "closing"}
                onClick={scrollToBottom}
              >
                <Icon name="arrowDown" size={13} />
                <span>Latest</span>
              </button>
            ) : null}
            <Reveal open={row !== undefined && stated(row.ui)}>
              {row === undefined ? null : <State row={row} act={act} />}
            </Reveal>
            <CrewBar rows={sessions.rows} session={session} now={now} />
            <Reveal open={trouble !== undefined}>
              <div className="composer-note" data-tone="error" role="alert">
                <Icon name="alert" size={13} />
                <span>{trouble}</span>
              </div>
            </Reveal>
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
                placeholder={
                  Option.exists(model, (value) => value.lines.length > 0)
                    ? "Reply"
                    : "Ask anything…"
                }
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
                  <Icon name="arrowUp" size={16} />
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
      <Rail
        row={row}
        session={session}
        captain={captain}
        panel={panel}
        onPanel={togglePanel}
        diff={(diffState.summary?.files ?? 0) > 0}
        serving={serving}
        pr={pr}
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
          ship:
            action === undefined
              ? undefined
              : { label: SHIP_LABEL[action], run: runShip, disabled: false },
        }}
        connection={connection}
        sandbox={sandbox.status}
        status={
          <>
            {row === undefined || (pr !== undefined && Ui.guards.pr_open(row.ui)) ? null : (
              <StatusPill row={row} />
            )}
            {pr === undefined ? null : <PrPill pr={pr} onOpen={() => openPanel("pr")} />}
          </>
        }
      />
      {opened === undefined ? null : <Lightbox src={opened} onClose={() => setOpened(undefined)} />}
    </main>
  );
};
