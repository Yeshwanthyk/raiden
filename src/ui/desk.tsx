import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ComponentProps,
  ReactNode,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent,
} from "react";
import {
  dismissBrief,
  fileUrl,
  replyFromDesk,
  retryClone,
  sendFeedback,
} from "../protocol/client.ts";
import { audit, chainOf, needsReview, feedOf, workingOf, readingFeed } from "../protocol/desk.ts";
import type {
  Ask,
  Blocker,
  Brief,
  DeskEvent,
  DeskView,
  Shown,
  Track,
  Verdict,
} from "../protocol/desk.ts";
import type { Row } from "../protocol/home.ts";
import { captainsOf, crewOf, displayName } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { CaptainAvatar } from "./captain.tsx";
import { Amber, Icon, Spinner } from "./icon.tsx";
import {
  ago,
  markOf,
  SidebarButton,
  useAnswer,
  useLayout,
  useNow,
  useQuestionId,
} from "./layout.tsx";
import { DeskHtml } from "./html-render.tsx";
import { Markdown } from "./markdown.tsx";
import { bandOf, BRIEF_LABEL, failureLabel, grouped, InboxList, InboxSlot } from "./inbox.tsx";
import { useDeskDraft, useWorkingDrafts } from "./desk-drafts.ts";
import { Reveal, still, useStableOrder } from "./motion.tsx";
import { usePopover } from "./popover.ts";
import { ProactiveFeed, ready, useFeed } from "./feed.tsx";
import { PAGE, resurfacedFirst, SNOOZE_DURATIONS, useDeskView, useSessions } from "./sessions.tsx";
import { Lightbox } from "./tiles.tsx";
import { Visual } from "./visual.tsx";
import { Ui } from "../session/state.ts";

const LAST_VISIT = "raiden:desk-visit";

const OPTION_KEYS: ReadonlyArray<string> = ["1", "2", "3", "4"];

const readVisit = () => {
  try {
    return Number(localStorage.getItem(LAST_VISIT) ?? 0);
  } catch {
    return 0;
  }
};

const keepVisit = (at: number) => {
  try {
    localStorage.setItem(LAST_VISIT, String(at));
  } catch {
    return;
  }
};

const TIER = { captain: "Captain", session: "Thread", subagent: "Subagent" } as const;

const tierOf = (row: Row) => TIER[row.kind ?? "session"];

const nameOf = (rows: Rows, session: string) => {
  const row = rows.get(session);

  return row === undefined ? session.slice(0, 8) : displayName(row);
};

export const Desk = ({ item }: { item: string | undefined }) => {
  const sessions = useSessions();

  const now = useNow();

  const { view, error, loading, dismissed, snoozed } = useDeskView();

  const { search, blockers } = useLayout();
  const data = useFeed();
  const [tab, choose] = useState<"feed" | "inbox">();
  const count = ready(data.view, now);
  const dismissal = useDismissal(dismissed);

  const waiting =
    blockers.filter(({ id }) => !snoozed.has(id)).length +
    view.briefs.filter(
      (brief) =>
        needsReview(brief) &&
        !brief.dismissed &&
        !snoozed.has(brief.id) &&
        !dismissal.hidden.has(brief.id),
    ).length;

  const watch = item !== undefined && /^[a-f0-9-]{36}$/u.test(item);

  const showFeed = tab
    ? tab === "feed"
    : watch ||
      (!item &&
        !loading &&
        sessions.loaded &&
        !dismissal.undo &&
        waiting === 0 &&
        (count > 0 || (!snoozed.size && !!data.view?.cards.length)));

  const target = item?.startsWith("row:") ? item.slice(4) : undefined;

  const [visit] = useState(readVisit);

  useEffect(() => {
    const leave = () => keepVisit(Date.now());

    window.addEventListener("pagehide", leave);

    return () => {
      leave();
      window.removeEventListener("pagehide", leave);
    };
  }, []);

  return (
    <div className="page desk-page">
      <header className="header">
        <SidebarButton />
        <div className="header-title">
          <h1>Desk</h1>
        </div>
        <nav className="pulse-tabs" aria-label="Desk views">
          <button type="button" aria-pressed={!showFeed} onClick={() => choose("inbox")}>
            Inbox {waiting ? <span>{waiting}</span> : null}
          </button>
          <button type="button" aria-pressed={showFeed} onClick={() => choose("feed")}>
            Feed {count ? <span>{count}</span> : null}
            {data.error ? <Icon name="alert" size={14} label="Feed unavailable" /> : null}
          </button>
        </nav>
        <Link to="/automations" className="check-link" aria-label="Automations" title="Automations">
          <Icon name="bolt" size={16} /> <span>Automations</span>
        </Link>
        <DeskMenu rows={sessions.rows} events={view.events} now={now} target={target} />
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Search Desk and sessions"
          title="Search Desk and sessions (⌘K)"
          onClick={search}
        >
          <Icon name="search" size={17} />
        </button>
      </header>
      <main className="desk" data-scroll onFocusCapture={() => choose(showFeed ? "feed" : "inbox")}>
        {error === undefined ? null : (
          <div className="notice" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
        {showFeed ? <ProactiveFeed data={data} item={item} now={now} /> : null}
        <DeskBoard
          key={item}
          hidden={showFeed}
          dismissal={dismissal}
          loading={loading}
          unavailable={error !== undefined}
          rowsLoaded={sessions.loaded}
          item={watch || target ? undefined : item}
          onDismissed={dismissed}
          rows={sessions.rows}
          view={view}
          visit={visit}
          now={now}
        />
      </main>
    </div>
  );
};

const DeskMenu = ({
  rows,
  events,
  now,
  target,
}: ComponentProps<typeof AuditBoard> & { target: string | undefined }) => {
  const active = workingOf(rows);
  const saved = useWorkingDrafts().filter((id) => rows.has(id));
  const { open, setOpen, rootRef, mounted, menu } = usePopover();
  const { blockers, openBoxes } = useLayout();
  const { snoozed } = useDeskView();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const [panel, setPanel] = useState<"Captains" | "History" | "Working" | undefined>(
    target ? "Working" : undefined,
  );

  useLayoutEffect(() => {
    if (panel) {
      if (panel !== "Working") {
        trigger.current?.focus({ preventScroll: true });
      }

      dialog.current?.showModal();
    }
  }, [panel]);

  const show = (name: NonNullable<typeof panel>) => {
    setOpen(false);
    setPanel(name);
  };

  return (
    <>
      {active.length || saved.length ? (
        <button
          type="button"
          className="working-count pressable"
          onClick={() => show("Working")}
          aria-haspopup="dialog"
        >
          <Icon name="list" size={15} />
          {active.length ? active.length + " working" : "Drafts"}
        </button>
      ) : null}
      <div
        className="popover desk-menu"
        ref={rootRef}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            trigger.current?.focus();
          }
        }}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
            setOpen(false);
          }
        }}
      >
        <button
          type="button"
          className="icon-button pressable"
          ref={trigger}
          aria-label="More Desk options"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name="more" size={18} />
        </button>
        {mounted ? (
          <div className="popover-menu" data-align="end" {...menu}>
            {active.length || saved.length ? (
              <button
                type="button"
                className="popover-item compact-working"
                onClick={() => show("Working")}
              >
                <Icon name="list" /> {active.length ? active.length + " working" : "Drafts"}
              </button>
            ) : null}
            <button
              type="button"
              className="popover-item mobile-only"
              onClick={() => {
                setOpen(false);
                openBoxes();
              }}
            >
              <Icon name="box" /> Boxes
            </button>
            {captainsOf(rows).length > 0 ? (
              <button type="button" className="popover-item" onClick={() => show("Captains")}>
                <Icon name="people" /> Captains
              </button>
            ) : null}
            <button type="button" className="popover-item" onClick={() => show("History")}>
              <Icon name="chart" /> History
            </button>
          </div>
        ) : null}
      </div>
      {panel ? (
        <dialog
          ref={dialog}
          className="visual-viewer desk-panel"
          aria-label={panel}
          onKeyDown={(event) => event.stopPropagation()}
          onClose={() => setPanel(undefined)}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              dialog.current?.close();
            }
          }}
        >
          <div className="visual-viewer-head">
            <h2>{panel}</h2>
            <span className="desk-spacer" />
            <button
              type="button"
              className="icon-button pressable"
              aria-label="Close"
              onClick={() => dialog.current?.close()}
            >
              <Icon name="x" />
            </button>
          </div>
          <div className="visual-viewer-body">
            {panel === "Working" ? (
              <WorkingList rows={rows} active={active} saved={saved} target={target} />
            ) : null}
            {panel === "History" ? <AuditBoard rows={rows} events={events} now={now} /> : null}
            {panel === "Captains" ? (
              <CaptainStrip
                rows={rows}
                asks={blockers.filter(
                  (item): item is Ask => item.kind === "ask" && !snoozed.has(item.id),
                )}
                now={now}
              />
            ) : null}
          </div>
        </dialog>
      ) : null}
    </>
  );
};

const ProjectLabel = ({ row }: { row: Row | undefined }) => {
  const repo = row?.repo?.split("/").at(-1);

  return row && repo && repo.toLowerCase() !== displayName(row).toLowerCase() ? (
    <span className="post-repo">{repo}</span>
  ) : null;
};

const WorkingList = ({
  rows,
  active,
  saved,
  target,
}: {
  rows: Rows;
  active: ReadonlyArray<Row>;
  saved: ReadonlyArray<string>;
  target: string | undefined;
}) => {
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const live = new Set(active.map((row) => row.id));
  const ids = new Set([...live, ...saved, ...editing]);

  if (target) {
    ids.add(target);
  }

  const ordered = useStableOrder([...ids], (id) => id, "last");
  const groups = new Map<string, Array<Row>>();

  for (const id of ordered) {
    const row = rows.get(id);

    if (!row) {
      continue;
    }

    const root = chainOf(rows, row)[0];
    const owner = root?.kind === "captain" ? root.id : "";
    const members = groups.get(owner);

    if (members) {
      members.push(row);
    } else {
      groups.set(owner, [row]);
    }
  }

  const list = useRef<HTMLDivElement>(null);
  const { loaded } = useSessions();
  const found = target !== undefined && rows.has(target);
  useEffect(() => {
    if (found) {
      const link = list.current?.querySelector<HTMLAnchorElement>("[aria-current]");
      link?.closest("details")?.setAttribute("open", "");
      link?.focus();
    }
  }, [found, target]);

  return (
    <div className="working-list" ref={list}>
      {loaded && target && !found ? (
        <p role="status" className="quiet">
          This thread is no longer available.
        </p>
      ) : null}
      {loaded && groups.size === 0 && !target ? <p className="quiet">No active sessions</p> : null}
      {[...groups].map(([owner, members]) => (
        <details key={owner} open>
          <summary>
            <Icon name="chevronRight" className="fold-chevron" size={13} />
            {owner ? <CaptainAvatar id={owner} avatar={rows.get(owner)?.avatar} size={24} /> : null}
            {owner ? nameOf(rows, owner) : "Independent threads"}
            <ProjectLabel row={rows.get(owner)} />
            <span className="fold-count">
              {members.filter((row) => live.has(row.id)).length} working
            </span>
          </summary>
          {members.map((row) => (
            <div className="working-row" key={row.id}>
              <Link
                to="/s/$sessionId"
                params={{ sessionId: row.id }}
                aria-current={target === row.id ? "true" : undefined}
                title={row.summary || displayName(row)}
              >
                {displayName(row)}
              </Link>
              {row.repo && row.repo !== rows.get(owner)?.repo ? (
                <span className="post-repo">{row.repo.split("/").at(-1)}</span>
              ) : null}
              {!live.has(row.id) ? <span className="quiet">Inactive</span> : null}
              <PostActions
                id={"row:" + row.id}
                rows={rows}
                session={row.id}
                onReplyChange={(open) =>
                  setEditing((current) => {
                    const next = new Set(current);

                    if (open) {
                      next.add(row.id);
                    } else {
                      next.delete(row.id);
                    }

                    return next;
                  })
                }
              />
            </div>
          ))}
        </details>
      ))}
    </div>
  );
};

const CAPTAINS_SHOWN = 6;

const CaptainCard = ({
  captain,
  asking,
  working,
  crew,
  waiting,
}: {
  captain: Row;
  asking: number;
  working: number;
  crew: number;
  waiting: boolean;
}) => {
  const total = Math.max(1, crew + (waiting ? 1 : 0));

  const rest = Math.max(0, total - asking - working);

  return (
    <Link to="/s/$sessionId" params={{ sessionId: captain.id }} className="desk-captain pressable">
      <span className="desk-captain-head">
        <span className="desk-captain-name">{displayName(captain)}</span>
        {asking > 0 ? <span className="desk-count">{asking}</span> : null}
      </span>
      <span className="desk-funnel" aria-hidden="true">
        <i data-part="ask" style={{ flexGrow: asking }} />
        <i data-part="working" style={{ flexGrow: working }} />
        <i data-part="rest" style={{ flexGrow: rest }} />
      </span>
      <span className="desk-captain-sub">
        {asking > 0 ? `${asking} for you · ` : ""}
        {working} working · {crew} in crew
      </span>
    </Link>
  );
};

const CaptainStrip = ({
  rows,
  asks,
  now,
}: {
  rows: Rows;
  asks: ReadonlyArray<Ask>;
  now: number;
}) => {
  const [all, setAll] = useState(false);

  const captains = captainsOf(rows).map((captain) => {
    const crew = crewOf(rows, captain.id);

    return {
      captain,
      asking: asks.filter((ask) => ask.chain[0]?.id === captain.id).length,
      working: crew.filter((row) => markOf(row, false, now) === "working").length,
      crew: crew.length,
      waiting: Ui.guards.waiting(captain.ui),
    };
  });

  if (captains.length === 0) {
    return null;
  }

  const active = captains
    .filter((each) => each.asking > 0 || each.working > 0)
    .toSorted((a, b) => b.asking - a.asking || b.working - a.working);

  const idle = captains.filter((each) => each.asking === 0 && each.working === 0);

  const shown = all ? active : active.slice(0, CAPTAINS_SHOWN);

  return (
    <div className="desk-crew">
      {shown.length === 0 ? null : (
        <div className="desk-captains">
          {shown.map((each) => (
            <CaptainCard key={each.captain.id} {...each} />
          ))}
        </div>
      )}
      {all || active.length <= CAPTAINS_SHOWN ? null : (
        <button className="show-more" type="button" onClick={() => setAll(true)}>
          Show {active.length - CAPTAINS_SHOWN} more active
        </button>
      )}
      {idle.length === 0 ? null : (
        <section className="desk-section desk-idle">
          <div className="desk-section-head">
            <h2>Idle captains</h2>
            <span className="desk-hint">{idle.length}</span>
          </div>
          <div className="desk-idle-list">
            {idle.map(({ captain, crew }) => (
              <Link
                key={captain.id}
                to="/s/$sessionId"
                params={{ sessionId: captain.id }}
                className="desk-idle-chip pressable"
              >
                <span className="desk-idle-name">{displayName(captain)}</span>
                {crew > 0 ? <span className="desk-idle-crew">{crew}</span> : null}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

const SnoozePicker = ({
  id,
  onClose,
  onSaved,
}: {
  id: string;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) => {
  const { snooze } = useDeskView();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useLayoutEffect(() => dialog.current?.showModal(), []);

  const save = async (hours: number) => {
    setBusy(true);
    setError(undefined);

    try {
      await snooze(id, Date.now() + hours * 3_600_000);
      dialog.current?.close();
      onClose();
      onSaved?.(id);
    } catch (error_) {
      setError(String(error_));
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="visual-viewer desk-panel snooze-picker"
      aria-label="Snooze until"
      onClose={onClose}
      onCancel={(event) => {
        if (busy) {
          event.preventDefault();
        }
      }}
    >
      <div className="visual-viewer-head">
        <h2>Snooze until</h2>
        <span className="desk-spacer" />
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Cancel snooze"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="visual-viewer-body">
        <div className="desk-actions">
          {SNOOZE_DURATIONS.map(({ hours, label }) => (
            <button
              key={hours}
              type="button"
              className="button pressable"
              disabled={busy}
              onClick={() => void save(hours)}
            >
              {label}
            </button>
          ))}
        </div>
        {error === undefined ? null : <p role="alert">{error}</p>}
      </div>
    </dialog>
  );
};

const callOf = (brief: Brief) => brief.id.slice(brief.session.length + 1);

type Failure = Extract<Blocker, { kind: "failure" }>;

const Face = ({ rows, session }: { rows: Rows; session: string }) => {
  const row = rows.get(session);

  const owner = row === undefined ? undefined : chainOf(rows, row)[0];

  return <CaptainAvatar id={owner?.id ?? session} avatar={owner?.avatar} size={40} />;
};

const Byline = ({
  rows,
  session,
  call,
  label,
  at,
  now,
}: {
  rows: Rows;
  session: string;
  call?: string | undefined;
  label: string;
  at: number;
  now: number;
}) => {
  const row = rows.get(session);
  const name = nameOf(rows, session);

  return (
    <div className="post-byline">
      {row === undefined || Ui.guards.deleted(row.ui) ? (
        <strong>{name}</strong>
      ) : (
        <Link
          className="post-source"
          to="/s/$sessionId"
          params={{ sessionId: session }}
          search={{ call }}
          title={[row.repo ?? "No project", ...chainOf(rows, row).map(displayName)].join(" / ")}
        >
          {name}
        </Link>
      )}
      <ProjectLabel row={row} />
      <span className="post-kind">{label}</span>
      <time title={new Date(at).toLocaleString()} dateTime={new Date(at).toISOString()}>
        {ago(at, now)}
      </time>
    </div>
  );
};

const PostBody = ({
  children,
  ...source
}: ComponentProps<typeof Byline> & { children: ReactNode }) => (
  <>
    <div className="post-faces">
      <Face rows={source.rows} session={source.session} />
    </div>
    <div className="post-main">
      <Byline {...source} />
      {children}
    </div>
  </>
);

const RetryClone = ({ row }: { row: Row }) => {
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState<string>();

  const retryKey = useRef<string>(undefined);

  const retry = async () => {
    retryKey.current ??= crypto.randomUUID();
    setBusy(true);
    setError(undefined);

    try {
      await retryClone({ ...PAGE, session: row.id }, retryKey.current);
    } catch (error_) {
      setError(String(error_));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label={`Retry clone for ${displayName(row)}`}
        disabled={busy}
        onClick={() => void retry()}
      >
        {busy ? <Spinner /> : <Icon name="refresh" size={15} />} Retry
      </button>
      {error === undefined ? null : (
        <p className="desk-rate-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
};

const FailurePost = ({
  first,
  others,
  rows,
  now,
  selected,
}: {
  first: Failure;
  others: ReadonlyArray<Failure>;
  rows: Rows;
  now: number;
  selected: string | undefined;
}) => {
  const entries = [first, ...others];

  const [expanded, setExpanded] = useState(selected !== undefined);

  return (
    <article
      className="desk-post"
      data-tone="failure"
      data-item={first.id}
      data-desk-focus={selected !== undefined || undefined}
    >
      <div className="post-faces">
        {entries.slice(0, 2).map(({ row }) => (
          <Face key={row.id} rows={rows} session={row.id} />
        ))}
      </div>
      <div className="post-main">
        {others.length > 0 ? (
          <div className="post-byline">
            <strong>{first.row.repo?.split("/").at(-1) ?? "No project"}</strong>
            <span className="post-kind">{failureLabel(first.cause)}</span>
            <time title={new Date(first.row.updated).toLocaleString()}>
              {ago(first.row.updated, now)}
            </time>
          </div>
        ) : (
          <Byline
            rows={rows}
            session={first.row.id}
            label={failureLabel(first.cause)}
            at={first.row.updated}
            now={now}
          />
        )}
        <p className="post-detail">{first.detail}</p>
        {others.length === 0 ? (
          <div className="post-actions">
            {first.cause === "clone" ? <RetryClone row={first.row} /> : null}
            <Link to="/s/$sessionId" params={{ sessionId: first.row.id }}>
              Open thread <Icon name="arrowRight" size={14} />
            </Link>
          </div>
        ) : (
          <>
            <div className="post-actions">
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                <Icon name="people" size={16} />
                {entries.length} threads
                <Icon name={expanded ? "chevronUp" : "chevronDown"} size={13} />
              </button>
            </div>
            <Reveal open={expanded}>
              <div className="post-threads">
                {entries.map(({ id, row }) => (
                  <div key={id} className="post-actions">
                    <Link
                      to="/s/$sessionId"
                      params={{ sessionId: row.id }}
                      data-selected={selected === id || undefined}
                    >
                      <CaptainAvatar id={row.id} avatar={row.avatar} size={24} />
                      <span>{displayName(row)}</span>
                      <Icon name="arrowRight" size={14} />
                    </Link>
                    {first.cause === "clone" ? <RetryClone row={row} /> : null}
                  </div>
                ))}
              </div>
            </Reveal>
          </>
        )}
      </div>
    </article>
  );
};

const UNDO_MS = 4500;

const useDismissal = (onDismissed: (id: string) => void) => {
  const pending = useRef<{ brief: Brief; timer: ReturnType<typeof setTimeout> }>(undefined);
  const [undo, setUndo] = useState<Brief>();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();

  const restore = useCallback((id: string) => {
    setHidden((current) => {
      const next = new Set(current);
      next.delete(id);

      return next;
    });
  }, []);

  const flush = useCallback(() => {
    const entry = pending.current;

    if (entry === undefined) {
      return;
    }

    pending.current = undefined;
    clearTimeout(entry.timer);
    setUndo(undefined);

    const { id, title } = entry.brief;

    void dismissBrief(PAGE, id).then(
      () => {
        onDismissed(id);
        restore(id);
      },
      () => {
        restore(id);
        setError(`Couldn’t dismiss “${title}”. Try again.`);
      },
    );
  }, [onDismissed, restore]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);

    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  const queue = (brief: Brief) => {
    flush();
    setError(undefined);
    setHidden((current) => new Set(current).add(brief.id));
    setUndo(brief);
    pending.current = { brief, timer: setTimeout(flush, UNDO_MS) };
  };

  const cancel = () => {
    const entry = pending.current;

    if (entry !== undefined) {
      clearTimeout(entry.timer);
      pending.current = undefined;
      restore(entry.brief.id);
      setUndo(undefined);
    }
  };

  return { queue, undo, cancel, hidden, error };
};

const DeskBoard = ({
  hidden,
  dismissal,
  loading,
  unavailable,
  rowsLoaded,
  item,
  onDismissed,
  rows,
  view,
  visit,
  now,
}: {
  hidden: boolean;
  dismissal: ReturnType<typeof useDismissal>;
  loading: boolean;
  unavailable: boolean;
  rowsLoaded: boolean;
  item: string | undefined;
  onDismissed: (id: string) => void;
  rows: Rows;
  view: DeskView;
  visit: number;
  now: number;
}) => {
  const [selection, setSelection] = useState(item);
  const [heldAsk, setHeldAsk] = useState<Ask>();
  const { blockers } = useLayout();
  const { snoozed, snooze } = useDeskView();
  const [snoozing, setSnoozing] = useState<string>();
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string>();
  const [replying, respond] = useState<string>();

  const selected = blockers.find((entry) => entry.id === selection);

  if (selected?.kind === "ask" && heldAsk?.id !== selected.id) {
    setHeldAsk(selected);
  }

  const stale = selected === undefined && heldAsk?.id === selection ? heldAsk : undefined;

  const later = [...snoozed.keys()];

  const incoming = resurfacedFirst(
    feedOf(rows, view, later, stale === undefined ? blockers : [stale, ...blockers]).filter(
      ({ id }) => !dismissal.hidden.has(id),
    ),
    view.resurfaced?.filter((id) => !snoozed.has(id)),
  );

  const [focused, setFocused] = useState(false);
  const [heldIds, setHeldIds] = useState<ReadonlyArray<string>>();
  const [scrolled, setScrolled] = useState(false);
  const hold = (selection !== undefined || scrolled || focused) && !loading && rowsLoaded;
  const { feed, updates } = readingFeed(incoming, heldIds, later);

  if (hold && !heldIds && incoming.length) {
    setHeldIds(incoming.map(({ id }) => id));
  }

  if (heldIds && ((!hold && updates === 0) || !feed.length)) {
    setHeldIds(undefined);
  }

  const groups = grouped(feed);
  const missing = selection !== undefined && !incoming.some(({ id }) => id === selection);

  const deferred = new Set(later);

  const match = groups.findIndex(
    ({ first, others }) => first.id === selection || others.some(({ id }) => id === selection),
  );

  const reading = match >= 0;
  const index = Math.max(match, 0);
  const active = groups[index]?.first.id;
  const until = active === undefined ? undefined : snoozed.get(active);
  const reader = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLDivElement>(null);
  const origin = useRef<string>(undefined);

  const select = (id: string | undefined) => {
    respond(undefined);
    setSelection(id);
  };

  const back = () => {
    origin.current = active;
    select(undefined);
  };

  useLayoutEffect(() => {
    if (hidden) {
      return;
    }

    if (origin.current) {
      const id = origin.current;
      origin.current = undefined;
      const links = [...(focus.current?.querySelectorAll<HTMLButtonElement>("[data-row]") ?? [])];
      const row = links.find((link) => link.dataset.row === id) ?? links[0];
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
    } else if (reading) {
      reader.current?.scrollTo(0, 0);
      focus.current
        ?.querySelector<HTMLElement>('[aria-current="true"]')
        ?.scrollIntoView({ block: "nearest" });

      if (focus.current?.querySelector(".inbox-back")?.getClientRects().length) {
        reader.current?.focus({ preventScroll: true });
      }
    }
  }, [hidden, selection, reading, active]);

  const originId = selection?.replace(/^row:/u, "").split(/[:/]/u, 1)[0];
  const originRow = originId === undefined ? undefined : rows.get(originId);

  const retained =
    originRow !== undefined && !Ui.guards.deleted(originRow.ui) ? originRow : undefined;

  const undo = () => {
    if (dismissal.undo) {
      select(dismissal.undo.id);
    }

    dismissal.cancel();
  };

  const advance = (id: string) => {
    if (active === id) {
      origin.current = groups[index + 1]?.first.id ?? groups[index - 1]?.first.id ?? id;
      select(undefined);
    }
  };

  const restore = async (id: string) => {
    setRestoring(true);
    setRestoreError(undefined);

    try {
      await snooze(id, 0);
    } catch (error) {
      setRestoreError(String(error));
    } finally {
      setRestoring(false);
    }
  };

  const dismiss = (id: string) => {
    advance(id);
    onDismissed(id);
  };

  const empty = incoming.length === 0;

  return (
    <div
      className="desk-board inbox-board"
      hidden={hidden}
      ref={focus}
      onScrollCapture={(event) => {
        const panes = event.currentTarget.querySelectorAll(".inbox-reader, .inbox-index");
        setScrolled([...panes].some((pane) => pane.scrollTop > 0));
      }}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false);
        }
      }}
    >
      {updates ? (
        <div className="desk-updates">
          <button
            type="button"
            className="button pressable"
            onClick={() => {
              setHeldIds(undefined);
              focus.current?.querySelector(".inbox-index")?.scrollTo({ top: 0 });
            }}
          >
            {updates} new {updates === 1 ? "update" : "updates"}
          </button>
        </div>
      ) : null}
      {dismissal.error || restoreError ? (
        <div className="notice" data-tone="error" role="alert">
          {restoreError ?? dismissal.error}
        </div>
      ) : null}
      {missing && !unavailable && rowsLoaded && !loading ? (
        <div className="notice desk-moved">
          <span role="status">This Desk item is no longer in the queue.</span>
          {retained === undefined ? (
            <span className="quiet">The source thread is no longer available.</span>
          ) : (
            <Link
              to="/s/$sessionId"
              params={{ sessionId: retained.id }}
              className="button pressable"
            >
              Open thread
            </Link>
          )}
        </div>
      ) : null}
      {empty && !unavailable ? (
        <div className="desk-caught-up" role="status" tabIndex={-1}>
          {loading || !rowsLoaded ? (
            <>
              <Spinner /> Loading Desk…
            </>
          ) : (
            <>
              <Amber pose="done" />
              You’re all caught up.
            </>
          )}
        </div>
      ) : null}
      {empty ? null : (
        <div className="inbox-split" data-inbox-open={reading || undefined}>
          <InboxList
            groups={groups}
            deferred={deferred}
            active={active}
            rows={rows}
            now={now}
            select={select}
          />
          <div
            className="inbox-reader"
            ref={reader}
            tabIndex={-1}
            role="region"
            aria-label="Inbox detail"
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                !event.defaultPrevented &&
                !editing() &&
                event.target === event.currentTarget
              ) {
                back();
              }
            }}
          >
            <div className="inbox-tools">
              <span className="inbox-context">
                {groups[index] ? bandOf(groups[index].first, deferred) : null}
              </span>
              <button type="button" className="inbox-back" onClick={back}>
                <Icon name="chevronLeft" size={16} />
                Inbox
              </button>
              {active !== undefined && until !== undefined ? (
                <button type="button" disabled={restoring} onClick={() => void restore(active)}>
                  Restore
                </button>
              ) : null}
              <span>
                {index + 1} of {groups.length}
              </span>
              <button
                type="button"
                aria-label="Previous item"
                disabled={index === 0}
                onClick={() => select(groups[index - 1]?.first.id)}
              >
                <Icon name="chevronUp" size={17} />
              </button>
              <button
                type="button"
                aria-label="Next item"
                disabled={index === groups.length - 1}
                onClick={() => select(groups[index + 1]?.first.id)}
              >
                <Icon name="chevronDown" size={17} />
              </button>
            </div>
            {until === undefined ? null : (
              <p className="inbox-snooze-until">Snoozed until {new Date(until).toLocaleString()}</p>
            )}
            {groups
              .map(({ first, others }) => {
                if (first.kind === "brief") {
                  return (
                    <BriefPost
                      key={first.id}
                      brief={first.brief}
                      rows={rows}
                      now={now}
                      fresh={first.at > visit}
                      selected={first.id === selection}
                      canSkip={needsReview(first.brief) && !snoozed.has(first.id)}
                      onLater={setSnoozing}
                      onDismissed={() => {
                        advance(first.id);
                        dismissal.queue(first.brief);
                      }}
                    />
                  );
                }

                if (first.kind === "track") {
                  return (
                    <TrackCard
                      key={first.id}
                      track={first.track}
                      shown={first.shown}
                      rows={rows}
                      now={now}
                      selected={first.id === selection}
                      onDismissed={dismiss}
                    />
                  );
                }

                if (first.kind === "failure") {
                  const active =
                    selection === first.id || others.some(({ id }) => id === selection);

                  return (
                    <FailurePost
                      key={first.id}
                      first={first}
                      others={others}
                      rows={rows}
                      now={now}
                      selected={active ? selection : undefined}
                    />
                  );
                }

                const ask = first;
                const { id, row } = ask;
                const open = (replying === id || id === stale?.id) && selection === id;
                const canSkip = ask.call !== undefined && !snoozed.has(id) && id !== stale?.id;

                const expand = () => {
                  setSelection(id);
                  respond(id);
                };

                const toggle = () => (open ? respond(undefined) : expand());

                return (
                  <QuestionPost
                    key={id}
                    id={id}
                    open={open}
                    stale={id === stale?.id || ask.call === undefined}
                    canSkip={canSkip}
                    onReply={expand}
                    onLater={() => setSnoozing(id)}
                  >
                    <PostBody
                      rows={rows}
                      session={row.id}
                      call={ask.call}
                      label="Question"
                      at={row.updated}
                      now={now}
                    >
                      <button
                        type="button"
                        className="post-question"
                        aria-expanded={open}
                        onClick={toggle}
                      >
                        {ask.question}
                      </button>
                      {ask.why === undefined ? null : <p className="post-detail">{ask.why}</p>}
                      <AskCard
                        ask={ask}
                        rows={rows}
                        now={now}
                        place="desk"
                        expanded={open}
                        onExpand={expand}
                        canSkip={canSkip}
                        stale={id === stale?.id}
                        replacement={
                          open
                            ? blockers.find(
                                (next) =>
                                  next.kind === "ask" && next.row.id === row.id && next.id !== id,
                              )?.id
                            : undefined
                        }
                        onReplacement={select}
                        onLater={() => setSnoozing(id)}
                        onClose={() => advance(id)}
                      />
                    </PostBody>
                  </QuestionPost>
                );
              })
              .map((post, i) => (
                <InboxSlot key={post.key} shown={!hidden && groups[i]?.first.id === active}>
                  {post}
                </InboxSlot>
              ))}
          </div>
        </div>
      )}
      {dismissal.undo ? (
        <div className="brief-undo" role="status" key={dismissal.undo.id}>
          <span className="brief-undo-text">
            {needsReview(dismissal.undo) ? "Reviewed" : "Dismissed"} “{dismissal.undo.title}”
          </span>
          <button type="button" className="brief-undo-action pressable" onClick={undo}>
            Undo
          </button>
          <span
            className="brief-undo-bar"
            aria-hidden="true"
            style={{ animationDuration: `${UNDO_MS}ms` }}
          />
        </div>
      ) : null}
      {snoozing === undefined ? null : (
        <SnoozePicker id={snoozing} onClose={() => setSnoozing(undefined)} onSaved={advance} />
      )}
    </div>
  );
};

export const Waiting = ({ rows, now }: { rows: Rows; now: number }) => {
  const { attention, nextAttention: top } = useLayout();
  const [snoozing, setSnoozing] = useState<string>();

  if (attention === 0) {
    return null;
  }

  return (
    <section className="waiting" aria-labelledby="waiting-label">
      <div className="waiting-head">
        <h2 id="waiting-label">Waiting on you</h2>
        <span className="desk-count">{attention}</span>
        <Link to="/desk" search={{ item: top?.id }} className="waiting-all pressable">
          Open Desk <Icon name="arrowRight" size={12} />
        </Link>
      </div>
      {top === undefined ? null : top.kind === "failure" ? (
        <p className="desk-why">
          {failureLabel(top.cause)} · {displayName(top.row)}
        </p>
      ) : top.kind === "brief" ? (
        <p className="desk-why">
          {top.brief.title} · {nameOf(rows, top.brief.session)}
        </p>
      ) : (
        <AskCard
          key={top.id}
          ask={top}
          rows={rows}
          now={now}
          place="home"
          canSkip={top.call !== undefined}
          onLater={() => setSnoozing(top.id)}
        />
      )}
      {snoozing === undefined ? null : (
        <SnoozePicker id={snoozing} onClose={() => setSnoozing(undefined)} />
      )}
    </section>
  );
};

const Crumb = ({ ask, now }: { ask: Ask; now: number }) => (
  <div className="desk-crumb">
    {ask.chain.map((row, index) => (
      <span key={row.id} className="desk-crumb-step">
        {index > 0 ? <Icon name="chevronRight" size={11} /> : null}
        <span data-last={index === ask.chain.length - 1 || undefined}>{displayName(row)}</span>
      </span>
    ))}
    <span className="desk-tier">{tierOf(ask.row)}</span>
    <span className="desk-spacer" />
    <span className="desk-ago">{ago(ask.row.updated, now)}</span>
  </div>
);

const editing = () =>
  document.activeElement?.matches("input, textarea, select, [contenteditable='true']") === true;

const AskCard = ({
  ask,
  rows,
  now,
  place,
  expanded = true,
  canSkip = true,
  onExpand,
  stale = false,
  replacement,
  onReplacement,
  onLater,
  onClose,
}: {
  ask: Ask;
  rows: Rows;
  now: number;
  place: "desk" | "home";
  expanded?: boolean;
  canSkip?: boolean;
  onExpand?: () => void;
  stale?: boolean;
  replacement?: string | undefined;
  onReplacement?: (id: string) => void;
  onLater: () => void;
  onClose?: () => void;
}) => {
  const navigate = useNavigate();

  const { text, edit: setText, begin, finish } = useDeskDraft("ask:" + ask.id);

  const [choice, setChoice] = useState<string>();

  const [failed, setFailed] = useState<string>();

  const [moved, setMoved] = useState<string>();

  const [copied, setCopied] = useState(false);

  const card = useRef<HTMLElement>(null);

  const reply = useRef<HTMLTextAreaElement>(null);

  const { call } = ask;
  const { answer, busy } = useAnswer(ask.row.id, call);

  const source = rows.get(ask.row.id);

  const hasSource = source !== undefined && !Ui.guards.deleted(source.ui);

  const closed = stale || moved !== undefined || call === undefined;

  const closedReason =
    moved ?? (stale ? "This question is no longer waiting." : "Reply in the thread.");

  const send = async (said: string) => {
    if (busy || closed || call === undefined || said.trim() === "") {
      return;
    }

    if (!expanded) {
      onExpand?.();
    }

    const key = begin(said);

    if (!key) {
      return;
    }

    setChoice(expanded ? undefined : said);
    setFailed(undefined);

    try {
      const result = await answer({ ...PAGE, session: ask.row.id }, { call, text: said }, key);

      finish(key, result.sent ? undefined : result.error);

      if (result.sent) {
        onClose?.();
      } else {
        setMoved(result.error);
      }
    } catch (error) {
      finish(key, String(error));
      setFailed(String(error));
    } finally {
      setChoice(undefined);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      reply.current?.select();
    }
  };

  const open = () =>
    void navigate({ to: "/s/$sessionId", params: { sessionId: ask.row.id }, search: { call } });

  const onKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (
      place === "home" ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      editing()
    ) {
      return;
    }

    const option = ask.options[OPTION_KEYS.indexOf(event.key)];

    if (!closed && option !== undefined) {
      event.preventDefault();
      void send(option.label);
    } else if (event.key === "r" && !closed) {
      event.preventDefault();
      reply.current?.focus();
    } else if (event.key === "l" && canSkip && !closed && !busy) {
      event.preventDefault();
      onLater();
    } else if (event.key === "o" && hasSource) {
      event.preventDefault();
      open();
    }
  };

  useEffect(() => {
    if (place === "desk" && expanded && choice === undefined) {
      const target = !closed ? reply.current : card.current;
      target?.focus({ preventScroll: true });
    }
  }, [place, expanded, closed, choice]);

  const options = closed
    ? []
    : ask.options.map((option, index) => (
        <button
          key={option.label}
          type="button"
          className="desk-option pressable"
          disabled={busy}
          aria-busy={choice === option.label || undefined}
          onClick={() => void send(option.label)}
        >
          <span className="desk-option-text">
            <span>{option.label}</span>
            {option.detail === undefined ? null : <small>{option.detail}</small>}
          </span>
          {choice === option.label ? <Spinner /> : null}
          {place === "desk" && expanded && choice === undefined && index < OPTION_KEYS.length ? (
            <kbd>{OPTION_KEYS[index]}</kbd>
          ) : null}
        </button>
      ));

  if (!expanded || choice !== undefined) {
    return (
      <>
        {options.length === 0 ? null : <div className="desk-options">{options}</div>}
        <div className="post-actions reply-actions">
          <button type="button" className="post-reply" disabled={busy} onClick={onExpand}>
            <Icon name="chat" size={16} />{" "}
            {closed ? "View question" : text ? "Edit draft" : "Answer"}
          </button>
          {canSkip ? (
            <button type="button" disabled={busy} onClick={onLater}>
              <Icon name="defer" size={16} /> Later
            </button>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <article
      ref={card}
      tabIndex={place === "desk" ? -1 : undefined}
      onKeyDown={onKey}
      className="desk-card"
      data-busy={busy || undefined}
      aria-label={ask.question}
    >
      {place === "home" ? (
        <>
          <Crumb ask={ask} now={now} />
          <p className="desk-question">{ask.question}</p>
        </>
      ) : null}
      {place === "desk" || ask.why === undefined ? null : <p className="desk-why">{ask.why}</p>}
      {ask.html === undefined ? null : (
        <DeskHtml session={ask.row.id} rev={ask.html} title={ask.question} />
      )}
      {ask.visual === undefined ? null : (
        <Visual session={ask.row.id} rev={ask.visual} actions={options} />
      )}
      {options.length === 0 ? null : <div className="desk-options">{options}</div>}
      {!closed ? null : (
        <div className="notice desk-moved" data-tone="warning" role="status">
          <span>
            {hasSource ? closedReason : "This thread is no longer available."}
            {moved === undefined ? "" : " Your answer was not sent."}
            {text === "" ? "" : " You can copy your draft below."}
          </span>
        </div>
      )}
      {failed === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={14} />
          <span>{failed}</span>
        </div>
      )}
      <form
        className="desk-reply"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text);
        }}
      >
        {!closed || text !== "" ? (
          <textarea
            ref={reply}
            value={text}
            rows={2}
            placeholder="Your answer…"
            aria-label="Your answer"
            readOnly={closed || busy}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void send(text);
              }

              if (event.key === "Escape") {
                card.current?.focus({ preventScroll: true });
              }
            }}
          />
        ) : null}
        <div className="desk-actions">
          {closed ? (
            <>
              {replacement === undefined || onReplacement === undefined ? null : (
                <button
                  type="button"
                  className="button pressable"
                  data-primary
                  onClick={() => onReplacement(replacement)}
                >
                  View new question
                </button>
              )}
              {text === "" ? null : (
                <button type="button" className="button pressable" onClick={() => void copy()}>
                  {copied ? "Copied" : "Copy answer"}
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="submit"
                className="button pressable"
                data-primary
                disabled={busy || text.trim() === ""}
              >
                {busy ? <Spinner /> : null} Answer
              </button>
              {canSkip || place === "desk" ? (
                <button
                  type="button"
                  className="button pressable"
                  disabled={busy}
                  onClick={canSkip ? onLater : onClose}
                >
                  {canSkip ? "Later" : "Cancel"}
                </button>
              ) : null}
            </>
          )}
          <span className="desk-spacer" />
          {hasSource ? (
            <button type="button" className="button pressable" onClick={open}>
              Open thread
            </button>
          ) : null}
        </div>
      </form>
      {place === "home" || !hasSource ? null : (
        <details className="desk-ask-feedback">
          <summary>Feedback</summary>
          <Rate
            session={ask.row.id}
            call={call ?? `rev:${ask.row.rev}`}
            rows={rows}
            what="question"
          />
        </details>
      )}
    </article>
  );
};

const Rate = ({
  session,
  call,
  what,
}: {
  session: string;
  call: string;
  rows: Rows;
  what: "question" | "brief";
}) => {
  const [rated, setRated] = useState<Verdict>();

  const [noting, setNoting] = useState(false);

  const [note, setNote] = useState("");

  const [failed, setFailed] = useState<string>();

  const rate = async (verdict: Verdict, said: string) => {
    try {
      const trimmed = said.trim();

      await sendFeedback(
        PAGE,
        trimmed === "" ? { session, call, verdict } : { session, call, verdict, note: trimmed },
      );
      setRated(verdict);
      setNoting(false);
    } catch (error_) {
      setFailed(String(error_));
    }
  };

  if (rated !== undefined) {
    return (
      <p className="desk-rate" data-done>
        {rated === "useful" ? "Marked useful." : "Noted. Crews in this repo will see it next turn."}
      </p>
    );
  }

  return (
    <div className="desk-rate">
      {noting ? (
        <form
          className="desk-rate-note"
          onSubmit={(event) => {
            event.preventDefault();
            void rate("noise", note);
          }}
        >
          <input
            autoFocus
            value={note}
            maxLength={500}
            placeholder="What should they have done instead? (optional)"
            onChange={(event) => setNote(event.target.value)}
          />
          <button type="submit" className="button pressable">
            Send
          </button>
          <button type="button" className="button pressable" onClick={() => setNoting(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          {what === "question" ? (
            <span className="desk-rate-label">Was this worth your time?</span>
          ) : null}
          <button
            type="button"
            className="desk-rate-button pressable"
            onClick={() => void rate("useful", "")}
          >
            Useful
          </button>
          <button
            type="button"
            className="desk-rate-button pressable"
            onClick={() => setNoting(true)}
          >
            {what === "question" ? "Shouldn't have asked" : "Unnecessary"}
          </button>
        </>
      )}
      {failed === undefined ? null : <span className="desk-rate-error">{failed}</span>}
    </div>
  );
};

type Swipe = { readonly x: number; readonly active: boolean };

type Leave = "done" | "later";

const SWIPE_REST: Swipe = { x: 0, active: false };

const SWIPE_THRESHOLD = 100;

const SWIPE_FLY_MS = 210;

const INTERACTIVE = "a, button, input, textarea, select, summary, details, iframe, pre, code";

const PostActions = ({
  id,
  rows,
  session,
  title,
  actions = [],
  saving = false,
  onReplyChange,
  children,
}: {
  id: string;
  rows: Rows;
  session: string;
  title?: string;
  actions?: Brief["actions"];
  saving?: boolean;
  onReplyChange?: (open: boolean) => void;
  children?: ReactNode;
}) => {
  const [replying, setReplying] = useState(false);

  const {
    text: draft,
    edit: setDraft,
    begin,
    finish,
    sending,
    error: sendError,
  } = useDeskDraft(id);

  const [sent, setSent] = useState(false);

  const replyButton = useRef<HTMLButtonElement>(null);
  const source = rows.get(session);
  const question = useQuestionId(source);

  const canReply =
    source !== undefined &&
    !Ui.isAnyOf(["deleted", "new", "cloning"])(source.ui) &&
    !(Ui.guards.error(source.ui) && source.ui.cause === "clone");

  const closeReply = () => {
    setReplying(false);
    onReplyChange?.(false);
    requestAnimationFrame(() => replyButton.current?.focus({ preventScroll: true }));
  };

  const send = async (said = draft) => {
    const text = said.trim();

    if (sending || !text || !canReply || question !== undefined) {
      return;
    }

    const message = title ? `> ${title}\n\n${text}` : text;
    const key = begin(message, text);

    if (!key) {
      return;
    }

    onReplyChange?.(true);

    try {
      await replyFromDesk({ ...PAGE, session }, message, key);
      finish(key);
      setSent(true);
      closeReply();
    } catch (error) {
      finish(key, error instanceof Error ? error.message : String(error));
      setReplying(true);
      onReplyChange?.(true);
    }
  };

  if (replying) {
    return (
      <form
        className="desk-reply"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          autoFocus
          aria-label="Reply"
          placeholder={`Reply to ${nameOf(rows, session)}…`}
          rows={2}
          value={draft}
          readOnly={sending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !sending) {
              closeReply();
            }

            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send();
            }
          }}
        />
        {question !== undefined ? (
          <span className="desk-rate-error" role="status">
            Answer the open question before sending this reply.
          </span>
        ) : sendError === undefined ? null : (
          <span role="alert" className="desk-rate-error">
            {sendError}
          </span>
        )}
        <div className="desk-actions">
          <button
            type="submit"
            className="button pressable"
            data-primary
            disabled={!draft.trim() || sending || !canReply || question !== undefined}
          >
            {sending ? <Spinner /> : null}Send reply
          </button>
          <button
            type="button"
            className="button pressable"
            disabled={sending}
            onClick={closeReply}
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      {canReply && question === undefined && !sent && !draft && actions.length > 0 ? (
        <div className="desk-options">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className="desk-option pressable"
              disabled={saving || sending}
              onClick={() => void send(action.reply ?? action.label)}
            >
              <span className="desk-option-text">
                <span>{action.label}</span>
                {action.detail ? <small>{action.detail}</small> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="post-actions reply-actions">
        {question !== undefined ? (
          <Link to="/desk" search={{ item: question }}>
            <Icon name="chat" size={16} /> Answer question
          </Link>
        ) : canReply ? (
          <button
            ref={replyButton}
            className="post-reply"
            data-sent={(sent && !draft) || undefined}
            title={sent ? "Reply again" : undefined}
            type="button"
            disabled={saving || sending}
            onClick={() => {
              setReplying(true);
              onReplyChange?.(true);
            }}
          >
            <Icon name={sent && !draft ? "check" : "chat"} size={16} />
            {draft ? "Edit draft" : sent ? <span role="status">Replied</span> : "Reply"}
          </button>
        ) : null}
        {sending ? <Spinner /> : children}
      </div>
    </>
  );
};

const usePostSwipe = ({
  disabled,
  canSkip,
  dismiss,
  onLeft,
  onRight,
}: {
  disabled: boolean;
  canSkip: boolean;
  dismiss: boolean;
  onLeft: () => void;
  onRight: () => void;
}) => {
  const [drag, setDrag] = useState<Swipe>(SWIPE_REST);

  const [leaving, setLeaving] = useState<Leave>();

  const saving = leaving !== undefined;

  const gesture = useRef<{
    id: number;
    x0: number;
    y0: number;
    t0: number;
    locked: "none" | "x" | "y";
  }>(undefined);

  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(leaveTimer.current);
    },
    [],
  );

  const finish = (swipe = false) => {
    if (disabled || saving) {
      return;
    }

    setDrag(SWIPE_REST);

    if (swipe && dismiss && !still()) {
      setLeaving("done");
      leaveTimer.current = setTimeout(() => onRight(), SWIPE_FLY_MS);
    } else {
      onRight();
    }
  };

  const skip = (swipe = false) => {
    if (disabled || !canSkip || saving) {
      return;
    }

    setDrag(SWIPE_REST);

    if (!swipe || still()) {
      onLeft();

      return;
    }

    setLeaving("later");
    leaveTimer.current = setTimeout(() => {
      setLeaving(undefined);
      onLeft();
    }, SWIPE_FLY_MS);
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (
      disabled ||
      event.currentTarget.querySelector("[aria-busy=true], [data-busy]") ||
      editing() ||
      event.clientX < 24 ||
      !event.isPrimary ||
      event.button !== 0 ||
      saving
    ) {
      return;
    }

    if (
      document
        .elementsFromPoint(event.clientX, event.clientY)
        .some((element) => element.matches(INTERACTIVE))
    ) {
      return;
    }

    gesture.current = {
      id: event.pointerId,
      x0: event.clientX,
      y0: event.clientY,
      t0: performance.now(),
      locked: "none",
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const active = gesture.current;

    if (active === undefined || active.id !== event.pointerId) {
      return;
    }

    const dx = event.clientX - active.x0;
    const dy = event.clientY - active.y0;

    if (active.locked === "none") {
      if (Math.hypot(dx, dy) < 8) {
        return;
      }

      if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        active.locked = "x";
        event.currentTarget.setPointerCapture(event.pointerId);
      } else {
        active.locked = "y";

        return;
      }
    }

    if (active.locked === "x") {
      const clamped = !canSkip && dx < 0 ? dx * 0.25 : dx;

      setDrag({ x: clamped, active: true });
    }
  };

  const endGesture = (event: PointerEvent<HTMLElement>, cancelled: boolean) => {
    const active = gesture.current;

    if (active === undefined || active.id !== event.pointerId) {
      return;
    }

    gesture.current = undefined;

    if (active.locked !== "x") {
      return;
    }

    if (cancelled || disabled || saving) {
      setDrag(SWIPE_REST);

      return;
    }

    const dx = event.clientX - active.x0;
    const elapsed = Math.max(1, performance.now() - active.t0);
    const vx = dx / elapsed;

    if (dx >= SWIPE_THRESHOLD || (vx > 0.45 && dx > 42)) {
      finish(true);

      return;
    }

    if (canSkip && (dx <= -SWIPE_THRESHOLD || (vx < -0.45 && dx < -42))) {
      skip(true);

      return;
    }

    setDrag(SWIPE_REST);
  };

  const doneAlpha = leaving === "done" ? 1 : Math.min(1, Math.max(0, (drag.x - 24) / 76));

  const laterAlpha = !canSkip
    ? 0
    : leaving === "later"
      ? 1
      : Math.min(1, Math.max(0, (-drag.x - 24) / 76));

  const topTransform =
    leaving === "done"
      ? "translate3d(105%, 0, 0)"
      : leaving === "later"
        ? "translate3d(-105%, 0, 0)"
        : drag.active || drag.x !== 0
          ? `translate3d(${drag.x}px, 0, 0)`
          : undefined;

  const handlers = {
    "data-dragging": drag.active || undefined,
    "data-leaving": leaving,
    style: { transform: topTransform },
    onPointerDown,
    onPointerMove,
    onPointerUp: (event: PointerEvent<HTMLElement>) => endGesture(event, false),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => endGesture(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => endGesture(event, true),
  };

  const stamps = (label: string) => (
    <>
      {doneAlpha > 0 ? (
        <span
          className="brief-stamp"
          data-kind="done"
          aria-hidden="true"
          style={{ opacity: doneAlpha }}
        >
          {label}
        </span>
      ) : null}
      {laterAlpha > 0 ? (
        <span
          className="brief-stamp"
          data-kind="later"
          aria-hidden="true"
          style={{ opacity: laterAlpha }}
        >
          Later
        </span>
      ) : null}
    </>
  );

  return { handlers, stamps, saving, finish, skip };
};

const QuestionPost = ({
  id,
  open,
  stale,
  canSkip,
  onReply,
  onLater,
  children,
}: {
  id: string;
  open: boolean;
  stale: boolean;
  canSkip: boolean;
  onReply: () => void;
  onLater: () => void;
  children: ReactNode;
}) => {
  const { handlers, stamps } = usePostSwipe({
    disabled: open || stale,
    canSkip,
    dismiss: false,
    onLeft: onLater,
    onRight: onReply,
  });

  return (
    <article
      className="brief-sheet desk-post"
      data-tone="ask"
      data-item={id}
      data-desk-focus={open || undefined}
      {...handlers}
    >
      {stamps("Answer")}
      {children}
    </article>
  );
};

const BriefPost = ({
  brief,
  rows,
  now,
  fresh,
  selected,
  canSkip,
  onLater,
  onDismissed,
}: {
  brief: Brief;
  rows: Rows;
  now: number;
  fresh: boolean;
  selected: boolean;
  canSkip: boolean;
  onLater: (id: string) => void;
  onDismissed: (id: string) => void;
}) => {
  const review = needsReview(brief);
  const [panel, setPanel] = useState<"reply" | "feedback">();
  const replying = panel === "reply";
  const feedback = panel === "feedback";

  const { handlers, stamps, saving, finish, skip } = usePostSwipe({
    disabled: replying || feedback,
    canSkip,
    dismiss: true,
    onLeft: () => onLater(brief.id),
    onRight: () => onDismissed(brief.id),
  });

  const onKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || editing()) {
      return;
    }

    if (event.key === "ArrowRight") {
      event.preventDefault();
      finish();
    }

    if (event.key === "ArrowLeft" && canSkip) {
      event.preventDefault();
      skip();
    }
  };

  return (
    <article
      className="brief-sheet desk-post"
      data-item={brief.id}
      data-tone={brief.tone}
      data-desk-focus={selected || undefined}
      tabIndex={0}
      aria-label={brief.title}
      aria-keyshortcuts={canSkip ? "ArrowLeft ArrowRight" : "ArrowRight"}
      onKeyDown={onKey}
      {...handlers}
    >
      {stamps(review ? "Reviewed" : "Dismissed")}
      <PostBody
        rows={rows}
        session={brief.session}
        call={callOf(brief)}
        label={
          brief.id.includes(":reminder:")
            ? "Reminder"
            : callOf(brief).startsWith("automation:")
              ? "Automation"
              : BRIEF_LABEL[brief.tone]
        }
        at={brief.at}
        now={now}
      >
        <h3 className="post-title">
          {fresh ? <span className="sr-only">New. </span> : null}
          {brief.title}
        </h3>
        <BriefContent brief={brief} />
        {callOf(brief).startsWith("automation:") ? (
          <Link
            className="check-link"
            to="/automations"
            search={{ id: callOf(brief).split(":")[1], run: callOf(brief).split(":")[2] }}
          >
            <Icon name="bolt" size={14} />{" "}
            {callOf(brief).split(":")[2] ? "View automation run" : "Review automation"}
          </Link>
        ) : null}
        <PostActions
          id={brief.id}
          rows={rows}
          session={brief.session}
          title={brief.title}
          actions={brief.actions}
          saving={saving}
          onReplyChange={(open) => setPanel(open ? "reply" : undefined)}
        >
          {canSkip ? (
            <button type="button" disabled={saving} onClick={() => skip()}>
              <Icon name="defer" size={16} /> Later
            </button>
          ) : null}
          <button type="button" className="post-review" disabled={saving} onClick={() => finish()}>
            {saving ? <Spinner /> : <Icon name="check" size={16} />}{" "}
            {review ? "Mark reviewed" : "Dismiss"}
          </button>
          <button
            type="button"
            className="post-more"
            aria-label="Feedback"
            title="Feedback"
            aria-expanded={feedback}
            onClick={() => setPanel(feedback ? undefined : "feedback")}
          >
            <Icon name="more" size={18} />
          </button>
        </PostActions>
        {feedback ? (
          <Rate session={brief.session} call={callOf(brief)} rows={rows} what="brief" />
        ) : null}
      </PostBody>
    </article>
  );
};

const BriefContent = ({ brief }: { brief: Brief }) => {
  const [opened, setOpened] = useState<{ src: string; from: DOMRect }>();
  const endpoint = { ...PAGE, session: brief.session };

  return (
    <>
      <div className="desk-brief-body">
        <Markdown text={brief.body} streaming={false} />
      </div>
      {brief.html === null ? null : (
        <DeskHtml session={brief.session} rev={brief.html} title={brief.title} />
      )}
      {brief.files.length === 0 ? null : (
        <div className="brief-files">
          {brief.files.map((file, index) => {
            const src = fileUrl(endpoint, file);

            return (
              <button
                key={file}
                type="button"
                className="brief-file pressable"
                aria-label={`Open attachment ${index + 1}`}
                onClick={(event) =>
                  setOpened({ src, from: event.currentTarget.getBoundingClientRect() })
                }
              >
                <img src={src} alt="" loading="lazy" />
              </button>
            );
          })}
        </div>
      )}
      {brief.visual !== null ? <Visual session={brief.session} rev={brief.visual} /> : null}
      {opened === undefined ? null : (
        <Lightbox src={opened.src} from={opened.from} onClose={() => setOpened(undefined)} />
      )}
    </>
  );
};

const STEP_MARK = { done: "check", now: undefined, todo: undefined, skipped: "x" } as const;

const TrackCard = ({
  track,
  shown,
  rows,
  now,
  selected,
  onDismissed,
}: {
  track: Track;
  shown: Shown;
  rows: Rows;
  now: number;
  selected: boolean;
  onDismissed: (id: string) => void;
}) => {
  const [open, setOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = track.steps.filter((step) => step.state === "done").length;
  const current = track.steps.find((step) => step.state === "now")?.label;
  const expandable = track.steps.length > 0 || track.note !== null || track.visual !== null;

  const dismiss = async () => {
    setSaving(true);
    setFailed(false);

    try {
      await dismissBrief(PAGE, track.id);
      onDismissed(track.id);
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <article
      className="desk-post desk-track"
      data-item={track.id}
      data-desk-focus={selected || undefined}
      data-shown={shown.kind}
    >
      <PostBody rows={rows} session={track.session} label={shown.label} at={track.at} now={now}>
        {expandable ? (
          <button
            type="button"
            className="desk-track-toggle"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
          >
            <span className="post-title">{track.title}</span>
            {track.steps.length === 0 ? null : (
              <span className="desk-track-count">
                {done}/{track.steps.length}
              </span>
            )}
            <Icon name="chevronDown" size={14} />
          </button>
        ) : (
          <h3 className="post-title">{track.title}</h3>
        )}
        {!open && current ? <p className="post-detail">{current}</p> : null}
        <Reveal open={open}>
          <div className="desk-track-body">
            {track.steps.length === 0 ? null : (
              <ol className="desk-steps">
                {track.steps.map((step, index) => {
                  const mark = STEP_MARK[step.state];

                  return (
                    <li key={`${index}:${step.label}`} data-state={step.state}>
                      <span className="desk-step-mark" aria-hidden="true">
                        {mark === undefined ? null : <Icon name={mark} size={10} />}
                      </span>
                      <span className="desk-step-label">{step.label}</span>
                      {step.state === "now" ? <span className="desk-step-now">now</span> : null}
                    </li>
                  );
                })}
              </ol>
            )}
            {track.note === null ? null : <p className="desk-track-note">{track.note}</p>}
            {track.visual === null ? null : <Visual session={track.session} rev={track.visual} />}
          </div>
        </Reveal>
        <PostActions
          id={track.id}
          rows={rows}
          session={track.session}
          title={track.title}
          saving={saving}
        >
          {track.status === "working" ? null : (
            <>
              <button type="button" disabled={saving} onClick={() => void dismiss()}>
                {saving ? <Spinner /> : <Icon name="check" size={16} />} Dismiss
              </button>
              {failed ? (
                <span className="desk-rate-error" role="alert">
                  Couldn’t save. Try again.
                </span>
              ) : null}
            </>
          )}
        </PostActions>
      </PostBody>
    </article>
  );
};

const seconds = (ms: number | undefined) => {
  if (ms === undefined) {
    return "–";
  }

  const minutes = ms / 60_000;

  return minutes < 1
    ? `${Math.round(ms / 1000)}s`
    : minutes < 90
      ? `${Math.round(minutes)}m`
      : `${(minutes / 60).toFixed(1)}h`;
};

const Tile = ({ label, value, sub }: { label: string; value: string | number; sub?: string }) => (
  <div className="desk-tile">
    <span className="desk-tile-value">{value}</span>
    <span className="desk-tile-label">{label}</span>
    {sub === undefined ? null : <span className="desk-tile-sub">{sub}</span>}
  </div>
);

const KIND = {
  asked: "asked",
  answered: "answered",
  stale: "late answer",
  withdrawn: "withdrawn",
  brief: "brief",
  track: "progress card",
  dismissed: "dismissed",
  feedback: "feedback",
} as const satisfies Record<DeskEvent["kind"], string>;

const AuditBoard = ({
  rows,
  events,
  now,
}: {
  rows: Rows;
  events: ReadonlyArray<DeskEvent>;
  now: number;
}) => {
  const report = audit(events);

  const answered = report.answered.desk + report.answered.chat + report.answered.captain;

  const rated = report.useful + report.noise;

  return (
    <div className="desk-board">
      <section className="desk-section" aria-label="Log">
        {events.length === 0 ? (
          <p className="desk-empty">No activity yet.</p>
        ) : (
          <div className="desk-list desk-log">
            {events.slice(0, 80).map((event) => (
              <div key={event.seq} className="desk-event" data-kind={event.kind}>
                <span className="desk-event-kind">{KIND[event.kind]}</span>
                <Link
                  to="/s/$sessionId"
                  params={{ sessionId: event.session }}
                  search={
                    event.kind === "track" || event.kind === "dismissed" ? {} : { call: event.call }
                  }
                  className="desk-event-who"
                >
                  {nameOf(rows, event.session)}
                </Link>
                <span className="desk-event-text">
                  {[
                    event.by === null ? undefined : `by ${event.by}`,
                    event.verdict ?? undefined,
                    event.text ?? undefined,
                  ]
                    .filter((part) => part !== undefined && part !== "")
                    .join(" · ")}
                </span>
                <span className="desk-ago">{ago(event.at, now)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
      {report.noisy.length === 0 ? null : (
        <section className="desk-section" aria-label="Marked as noise">
          <div className="desk-section-head">
            <h2>Marked as noise</h2>
            <span className="desk-hint">Crews use recent feedback</span>
          </div>
          <div className="desk-list">
            {report.noisy.map((event) => (
              <div key={event.seq} className="desk-event">
                <span className="desk-event-who">{nameOf(rows, event.session)}</span>
                <span className="desk-event-text">
                  {event.text === null || event.text === "" ? "no note" : event.text}
                </span>
                <span className="desk-ago">{ago(event.at, now)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="desk-tiles">
        <Tile label="asked" value={report.asked} sub={`${report.open} open`} />
        <Tile
          label="answered"
          value={answered}
          sub={`desk ${report.answered.desk} · chat ${report.answered.chat} · captain ${report.answered.captain}`}
        />
        <Tile
          label="time to answer"
          value={seconds(report.p50)}
          sub={`p90 ${seconds(report.p90)}`}
        />
        <Tile label="withdrawn" value={report.withdrawn} sub={`${report.stale} late answers`} />
        <Tile label="briefs" value={report.briefs} sub={`${report.dismissed} dismissed`} />
        <Tile
          label="signal"
          value={rated === 0 ? "–" : `${Math.round((report.useful / rated) * 100)}%`}
          sub={`${report.useful} useful · ${report.noise} noise`}
        />
      </div>
    </div>
  );
};
