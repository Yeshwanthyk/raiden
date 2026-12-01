import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent } from "react";
import type { Origin } from "../protocol/client.ts";
import {
  answerAsk,
  deskView,
  dismissBrief,
  fileUrl,
  sendFeedback,
  submit,
} from "../protocol/client.ts";
import { askKey, asksOf, audit, blockersOf, progressOf, queueOf } from "../protocol/desk.ts";
import type {
  Ask,
  Blocker,
  Brief,
  DeskEvent,
  DeskView,
  Progress,
  Shown,
  Track,
  Verdict,
} from "../protocol/desk.ts";
import type { Row } from "../protocol/home.ts";
import { captainsOf, crewOf, displayName } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { DeskHtml } from "./html-render.tsx";
import { Icon, Spinner } from "./icon.tsx";
import { ago, markOf, SidebarButton, ViewSwitch, StatusMark, useNow } from "./layout.tsx";
import { Markdown } from "./markdown.tsx";
import { Reveal, still, Tick } from "./motion.tsx";
import { PAGE, useSessions } from "./sessions.tsx";
import { Lightbox } from "./tiles.tsx";
import type { OriginRect } from "./tiles.tsx";
import { Visual } from "./visual.tsx";
import { Ui } from "../session/state.ts";

const origin = () => PAGE satisfies Origin;

const LAST_VISIT = "raiden:desk-visit";

const PEEK = 2;

const WAITING_PEEK = 3;

const OPTION_KEYS: ReadonlyArray<string> = ["1", "2", "3", "4"];

const EMPTY_VIEW: DeskView = { briefs: [], tracks: [], events: [] };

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

const useDeskView = (seq: number) => {
  const [view, setView] = useState(EMPTY_VIEW);

  const [loaded, setLoaded] = useState(false);

  const [error, setError] = useState<string>();

  const [revision, setRevision] = useState(0);

  const reviewed = (id: string) => {
    setView((current) => ({
      ...current,
      briefs: current.briefs.filter((brief) => brief.id !== id),
    }));
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    let current = true;

    const load = async () => {
      try {
        const next = await deskView(origin());

        if (current) {
          setView(next);
          setLoaded(true);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setLoaded(true);
          setError(String(error_));
        }
      }
    };

    void load();

    return () => {
      current = false;
    };
  }, [seq, revision]);

  return { view, error, loading: !loaded && error === undefined, reviewed };
};

const nameOf = (rows: Rows, session: string) => {
  const row = rows.get(session);

  return row === undefined ? session.slice(0, 8) : displayName(row);
};

const needsReview = (brief: Brief) => brief.tone === "review" || brief.tone === "risk";

const callOf = (brief: Brief) => brief.id.slice(brief.session.length + 1);

const failureLabel = (cause: Extract<Blocker, { kind: "failure" }>["cause"]) => {
  const labels = {
    clone: "Clone failed",
    sign_in: "Sign-in needed",
    run: "Run failed",
    ship: "Hand-off failed",
    blocked: "Work stopped",
  };

  return labels[cause];
};

export const Desk = ({ item }: { item: string | undefined }) => {
  const sessions = useSessions();

  const now = useNow();

  const { view, error, loading, reviewed } = useDeskView(sessions.desk);

  const blockers = blockersOf(sessions.rows);

  const [history, setHistory] = useState(false);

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
        <Link to="/" className="back icon-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <SidebarButton />
        <div className="header-title">
          <h1>Desk</h1>
        </div>
        <button
          type="button"
          className="button pressable desk-history-toggle"
          aria-pressed={history}
          onClick={() => setHistory((open) => !open)}
        >
          {history ? "Back to Desk" : "History"}
        </button>
      </header>
      <main className="desk" data-scroll>
        {error === undefined ? null : (
          <div className="notice" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
        <DeskBoard
          history={history}
          loading={loading}
          rowsLoaded={sessions.loaded}
          item={item}
          blockers={blockers}
          onReviewed={reviewed}
          rows={sessions.rows}
          view={view}
          visit={visit}
          now={now}
        />
      </main>
      <footer className="desk-mobile-foot mobile-only">
        <ViewSwitch asking={blockers.length} />
      </footer>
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
    <section className="desk-section desk-crew" aria-label="Crew">
      <div className="desk-section-head">
        <h2>Crew</h2>
        <span className="desk-hint">
          {active.length > 0 ? `${active.length} active · ` : ""}
          {captains.length} {captains.length === 1 ? "captain" : "captains"}
        </span>
      </div>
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
        <div className="desk-idle-bar">
          <span className="desk-idle-label">Idle</span>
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
        </div>
      )}
    </section>
  );
};

const useQueue = (rows: Rows) => {
  const asks = useMemo(() => asksOf(rows), [rows]);

  const [later, setLater] = useState<ReadonlyArray<string>>([]);

  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());

  const queue = queueOf(
    asks.filter((ask) => !sent.has(askKey(ask))),
    later,
  );

  const defer = useCallback((ask: Ask) => {
    const key = askKey(ask);

    setLater((keys) => [...keys.filter((each) => each !== key), key]);
  }, []);

  const done = useCallback((ask: Ask) => {
    setSent((keys) => new Set(keys).add(askKey(ask)));
  }, []);

  return { asks, queue, defer, done };
};

const UNDO_MS = 4500;

type DeskItem =
  | { readonly kind: "ask"; readonly id: string; readonly ask: Ask }
  | { readonly kind: "brief"; readonly id: string; readonly brief: Brief };

const CaughtUp = ({ reserved }: { reserved: boolean }) => (
  <div className="brief-caught-up" data-reserved={reserved || undefined} role="status">
    <svg
      className="brief-caught-mark"
      viewBox="0 0 36 36"
      width="36"
      height="36"
      aria-hidden="true"
    >
      <circle className="brief-caught-ring" cx="18" cy="18" r="15" />
      <path className="brief-caught-check" d="M11.5 18.5l4.25 4.25L24.5 13.75" />
    </svg>
    <p className="brief-caught-title">All caught up</p>
    <p className="brief-caught-sub">No briefs waiting on you.</p>
  </div>
);

const DeskRow = ({
  title,
  subtitle,
  mark,
  at,
  now,
  open,
  onPick,
}: {
  title: string;
  subtitle: string;
  mark: "waiting" | "failed" | "review" | "risk";
  at: number;
  now: number;
  open?: boolean;
  onPick: () => void;
}) => (
  <button
    type="button"
    className="desk-inbox-row pressable"
    data-mark={mark}
    aria-expanded={open}
    onClick={onPick}
  >
    <span className="desk-inbox-copy">
      <strong>{title}</strong>
      <small>{subtitle}</small>
    </span>
    <span className="desk-ago">{ago(at, now)}</span>
    <Icon name={open ? "chevronDown" : "chevronRight"} className="desk-inbox-arrow" size={14} />
  </button>
);

const DeskBoard = ({
  history,
  loading,
  rowsLoaded,
  item,
  blockers,
  onReviewed,
  rows,
  view,
  visit,
  now,
}: {
  history: boolean;
  loading: boolean;
  rowsLoaded: boolean;
  item: string | undefined;
  blockers: ReadonlyArray<Blocker>;
  onReviewed: (id: string) => void;
  rows: Rows;
  view: DeskView;
  visit: number;
  now: number;
}) => {
  const { asks, done } = useQueue(rows);

  const [selection, setSelection] = useState(item);

  const [heldAsk, setHeldAsk] = useState<Extract<Blocker, { kind: "ask" }>>();

  const [more, setMore] = useState(false);

  const [later, setLater] = useState<ReadonlyArray<string>>([]);

  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());

  const [reviewedCount, setReviewedCount] = useState(0);

  const [laterBriefs, setLaterBriefs] = useState<ReadonlyArray<string>>([]);

  const [pendingDismiss, setPendingDismiss] = useState<Brief>();

  const [returnedId, setReturnedId] = useState<string>();

  const [dismissError, setDismissError] = useState<string>();

  const focus = useRef<HTMLDivElement>(null);

  const restoreBriefFocus = useRef(false);

  const restoreWaitingFocus = useRef(false);

  const pendingRef = useRef<{
    readonly brief: Brief;
    readonly timer: ReturnType<typeof setTimeout>;
  }>(undefined);

  const commitDismiss = useCallback(
    (brief: Brief) => {
      void dismissBrief(origin(), brief.id).then(
        () => {
          onReviewed(brief.id);
        },
        () => {
          setDismissError("Couldn’t dismiss brief. Try again.");
          setPendingDismiss((current) => (current?.id === brief.id ? undefined : current));
        },
      );
    },
    [onReviewed],
  );

  const flushPending = useCallback(() => {
    const active = pendingRef.current;

    if (active === undefined) {
      return;
    }

    clearTimeout(active.timer);
    pendingRef.current = undefined;
    setPendingDismiss(undefined);
    commitDismiss(active.brief);
  }, [commitDismiss]);

  useEffect(() => {
    window.addEventListener("pagehide", flushPending);

    return () => {
      window.removeEventListener("pagehide", flushPending);
      flushPending();
    };
  }, [flushPending]);

  const rememberWaitingFocus = (id: string) => {
    const active = focus.current?.querySelector(".desk-waiting .desk-card:focus-within");

    restoreWaitingFocus.current =
      active?.closest<HTMLElement>(".desk-inbox-item")?.dataset.item === id;
  };

  const rememberBriefFocus = () => {
    restoreBriefFocus.current = Boolean(focus.current?.querySelector(".brief-stack:focus-within"));
  };

  const queueDismiss = useCallback(
    (brief: Brief) => {
      rememberBriefFocus();
      flushPending();
      setReviewedCount((count) => count + 1);
      setDismissError(undefined);
      setReturnedId(undefined);
      setSelection((current) => (current === brief.id ? undefined : current));
      setLaterBriefs((ids) => ids.filter((each) => each !== brief.id));
      setPendingDismiss(brief);

      const timer = setTimeout(() => {
        if (pendingRef.current?.brief.id === brief.id) {
          pendingRef.current = undefined;
          setPendingDismiss(undefined);
          commitDismiss(brief);
        }
      }, UNDO_MS);

      pendingRef.current = { brief, timer };
    },
    [commitDismiss, flushPending],
  );

  const undoDismiss = useCallback(() => {
    const active = pendingRef.current;

    if (active === undefined) {
      return;
    }

    clearTimeout(active.timer);
    pendingRef.current = undefined;
    setPendingDismiss(undefined);
    setReviewedCount((count) => Math.max(0, count - 1));
    setReturnedId(active.brief.id);
  }, []);

  const selected = blockers.find((entry) => entry.id === selection);

  if (selected?.kind === "ask" && heldAsk?.id !== selected.id) {
    setHeldAsk(selected);
  }

  const stale = selected === undefined && heldAsk?.id === selection ? heldAsk : undefined;

  const opened = selected ?? stale;

  const waiting = blockers
    .filter(({ id }) => !sent.has(id) && !later.includes(id))
    .concat(later.flatMap((id) => blockers.filter((entry) => entry.id === id && !sent.has(id))));

  const listed = stale === undefined ? waiting : [stale, ...waiting];

  const shown = more
    ? listed
    : listed.filter((entry, index) => index < WAITING_PEEK || entry.id === selection);

  const canToggle = more ? listed.length > WAITING_PEEK : listed.length > shown.length;

  const pending = view.briefs.filter(
    (brief) => needsReview(brief) && brief.id !== pendingDismiss?.id,
  );

  const deferredBriefs = [
    ...pending.filter(({ id }) => id !== selection && !laterBriefs.includes(id)),
    ...laterBriefs.flatMap((id) => pending.filter((brief) => brief.id === id && id !== selection)),
  ];

  const selectedBrief = pending.find((brief) => brief.id === selection);

  const ordered = selectedBrief === undefined ? deferredBriefs : [selectedBrief, ...deferredBriefs];

  const [brief, ...otherBriefs] = ordered;

  const reviewItems: ReadonlyArray<DeskItem> = ordered.map(
    (entry) => ({ kind: "brief", id: entry.id, brief: entry }) satisfies DeskItem,
  );

  const missing = selection !== undefined && opened === undefined && selectedBrief === undefined;

  const originId = selection?.split(":", 1)[0];

  const originRow = originId === undefined ? undefined : rows.get(originId);

  const retained =
    originRow !== undefined && !Ui.guards.deleted(originRow.ui) ? originRow : undefined;

  const deferItem = useCallback((id: string) => {
    rememberBriefFocus();
    setReturnedId(undefined);
    setLaterBriefs((ids) => [...ids.filter((each) => each !== id), id]);
    setSelection(undefined);
  }, []);

  const finishAsk = useCallback(
    (ask: Ask) => {
      const id = askKey(ask);

      if (selection === id) {
        rememberWaitingFocus(id);
      }

      setSent((ids) => new Set(ids).add(id));
      setSelection((current) => (current === id ? undefined : current));
      done(ask);
    },
    [done, selection],
  );

  useEffect(() => {
    if (restoreBriefFocus.current) {
      restoreBriefFocus.current = false;

      const next =
        focus.current?.querySelector<HTMLElement>(".brief-stack") ??
        focus.current?.querySelector<HTMLElement>(".desk-review-head h2");

      next?.focus({ preventScroll: true });
    }
  }, [brief?.id]);

  useEffect(() => {
    if (restoreWaitingFocus.current && selection === undefined) {
      restoreWaitingFocus.current = false;

      const next =
        focus.current?.querySelector<HTMLElement>(".desk-waiting .desk-inbox-row") ??
        focus.current?.querySelector<HTMLElement>(".desk-waiting-head h2");

      next?.focus({ preventScroll: true });
      next?.scrollIntoView({ block: "nearest" });
    }

    if (!history && item !== undefined && selection === item && !missing) {
      focus.current?.querySelector("[data-desk-focus]")?.scrollIntoView({ block: "nearest" });
    }
  }, [history, item, selection, missing]);

  const deckTotal = reviewedCount + reviewItems.length;

  const deckStep = Math.min(deckTotal, reviewedCount + 1);

  const progress = progressOf(view.tracks, rows);

  const updates = view.briefs.filter((entry) => !needsReview(entry));

  const hasActivity = progress.length > 0 || captainsOf(rows).length > 0 || updates.length > 0;

  if (history) {
    return <AuditBoard rows={rows} events={view.events} now={now} />;
  }

  return (
    <div className="desk-board" ref={focus}>
      {missing && rowsLoaded && !loading ? (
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
      <section className="desk-section desk-waiting" aria-label="Waiting on you">
        <div className="desk-section-head desk-waiting-head">
          <h2 tabIndex={-1}>Waiting on you</h2>
          {blockers.length === 0 ? null : <span className="desk-count">{blockers.length}</span>}
        </div>
        {shown.length === 0 ? (
          <p className="desk-empty">
            {rowsLoaded ? "Nothing is waiting on you." : "Loading sessions…"}
          </p>
        ) : (
          <div className="desk-list desk-inbox">
            {shown.map((entry) => {
              const open = entry.id === selection;

              return (
                <div
                  key={entry.id}
                  className="desk-inbox-item"
                  data-item={entry.id}
                  data-desk-focus={open || undefined}
                >
                  <DeskRow
                    title={entry.kind === "ask" ? entry.ask.question : failureLabel(entry.cause)}
                    subtitle={
                      entry.kind === "ask"
                        ? entry.ask.chain.map(displayName).join(" / ")
                        : displayName(entry.row)
                    }
                    mark={entry.kind === "ask" ? "waiting" : "failed"}
                    at={entry.row.updated}
                    now={now}
                    open={open}
                    onPick={() => setSelection(open ? undefined : entry.id)}
                  />
                  {!open ? null : entry.kind === "ask" ? (
                    <AskCard
                      ask={entry.ask}
                      rows={rows}
                      now={now}
                      place="desk"
                      stale={entry.id === stale?.id}
                      replacement={
                        blockers.find(
                          (next) =>
                            next.kind === "ask" &&
                            next.row.id === entry.row.id &&
                            next.id !== entry.id,
                        )?.id
                      }
                      onReplacement={setSelection}
                      onLater={(ask) => {
                        const id = askKey(ask);

                        rememberWaitingFocus(id);
                        setLater((ids) => [...ids.filter((each) => each !== id), id]);
                        setSelection(undefined);
                      }}
                      onDone={finishAsk}
                    />
                  ) : (
                    <div className="desk-card">
                      <p className="desk-why">{entry.detail}</p>
                      <div>
                        <Link
                          to="/s/$sessionId"
                          params={{ sessionId: entry.row.id }}
                          className="button pressable"
                        >
                          Open thread
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!canToggle ? null : (
          <button
            type="button"
            className="show-more"
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            {more ? "Show fewer" : `Show ${listed.length - shown.length} more waiting`}
          </button>
        )}
      </section>
      <section
        className="desk-section brief-review"
        aria-label="Briefs to review"
        data-desk-focus={selectedBrief !== undefined || undefined}
      >
        <div className="desk-section-head desk-review-head">
          <h2 tabIndex={-1}>Briefs to review</h2>
          {brief !== undefined && opened === undefined ? (
            <span className="desk-keys desktop-only">
              {brief.actions.length > 0 ? (
                <>
                  <kbd>1</kbd>–<kbd>{brief.actions.length}</kbd> pick ·{" "}
                </>
              ) : null}
              <kbd>r</kbd> reply ·{" "}
              {reviewItems.length > 1 ? (
                <>
                  <kbd>←</kbd> later ·{" "}
                </>
              ) : null}
              <kbd>→</kbd> done · <kbd>o</kbd> open
            </span>
          ) : null}
          {brief === undefined ? null : (
            <span className="desk-hint">
              {deckTotal > 1 ? (
                <>
                  <Tick value={deckStep} /> / {deckTotal}
                </>
              ) : (
                <>
                  <Tick value={reviewItems.length} /> left
                </>
              )}
            </span>
          )}
        </div>
        {brief !== undefined && opened === undefined && deckTotal > 1 ? (
          <div className="brief-progress" aria-hidden="true">
            <span
              className="brief-progress-fill"
              style={{ width: `${Math.round((reviewedCount / deckTotal) * 100)}%` }}
            />
          </div>
        ) : null}
        {dismissError === undefined ? null : (
          <div className="notice" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{dismissError}</span>
          </div>
        )}
        {brief === undefined ? (
          loading ? (
            <p className="desk-empty" data-reserved="true" role="status">
              Loading briefs…
            </p>
          ) : (
            <CaughtUp reserved={reviewedCount > 0} />
          )
        ) : opened === undefined ? (
          <BriefDeck
            key={brief.id}
            items={reviewItems}
            rows={rows}
            visit={visit}
            now={now}
            returned={brief.id === returnedId}
            onLater={deferItem}
            onReviewed={queueDismiss}
            onAnswered={finishAsk}
          />
        ) : (
          <div className="desk-list desk-inbox">
            <DeskRow
              title={brief.title}
              subtitle={nameOf(rows, brief.session)}
              mark={brief.tone === "risk" ? "risk" : "review"}
              at={brief.at}
              now={now}
              onPick={() => setSelection(brief.id)}
            />
          </div>
        )}
        {pendingDismiss === undefined ? null : (
          <div className="brief-undo" role="status" key={pendingDismiss.id}>
            <span className="brief-undo-text">Dismissed “{pendingDismiss.title}”</span>
            <button type="button" className="brief-undo-action pressable" onClick={undoDismiss}>
              Undo
            </button>
            <span className="brief-undo-bar" aria-hidden="true" />
          </div>
        )}
        {otherBriefs.length === 0 ? null : (
          <details className="desk-browse">
            <summary>
              Browse briefs · {ordered.length}
              <Icon name="chevronDown" size={13} />
            </summary>
            <div className="desk-list desk-inbox">
              {otherBriefs.map((candidate) => (
                <DeskRow
                  key={candidate.id}
                  title={candidate.title}
                  subtitle={nameOf(rows, candidate.session)}
                  mark={candidate.tone === "risk" ? "risk" : "review"}
                  at={candidate.at}
                  now={now}
                  onPick={() => setSelection(candidate.id)}
                />
              ))}
            </div>
          </details>
        )}
      </section>
      {hasActivity ? (
        <div className="desk-activity">
          {progress.length > 0 ? (
            <section className="desk-section" aria-label="Work status">
              <div className="desk-section-head">
                <h2>Work status</h2>
                <span className="desk-hint">{progress.length}</span>
              </div>
              <div className="desk-list">
                {progress.map((each) => (
                  <ProgressRow key={progressKey(each)} progress={each} rows={rows} now={now} />
                ))}
              </div>
            </section>
          ) : null}
          <CaptainStrip rows={rows} asks={asks} now={now} />
          {updates.length === 0 ? null : (
            <section className="desk-section" aria-label="Updates">
              <div className="desk-section-head">
                <h2>Updates</h2>
              </div>
              <div className="desk-list">
                {updates.map((update) => (
                  <Link
                    key={update.id}
                    to="/s/$sessionId"
                    params={{ sessionId: update.session }}
                    search={{ call: callOf(update) }}
                    className="desk-working pressable"
                  >
                    <span className="desk-working-name">{update.title}</span>
                    <span className="desk-tier">
                      {update.tone === "done" ? "Done" : "Progress"}
                    </span>
                    <span className="desk-working-sub">{nameOf(rows, update.session)}</span>
                    <span className="desk-ago">{ago(update.at, now)}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
};

export const Waiting = ({ rows, now }: { rows: Rows; now: number }) => {
  const { queue, defer, done } = useQueue(rows);

  const [top] = queue;

  const blockers = blockersOf(rows);

  const failure = blockers.find((entry) => entry.kind === "failure");

  const item = top === undefined ? failure?.id : askKey(top);

  if (item === undefined) {
    return null;
  }

  return (
    <section className="waiting" aria-labelledby="waiting-label">
      <div className="waiting-head">
        <h2 id="waiting-label">Waiting on you</h2>
        <span className="desk-count">{blockers.length}</span>
        <Link to="/desk" search={{ item }} className="waiting-all pressable">
          Open Desk
          <Icon name="arrowRight" size={12} />
        </Link>
      </div>
      {top === undefined ? (
        <p className="desk-why">
          {failure === undefined
            ? null
            : `${failureLabel(failure.cause)} · ${displayName(failure.row)}`}
        </p>
      ) : (
        <AskCard
          key={askKey(top)}
          ask={top}
          rows={rows}
          now={now}
          place="home"
          onLater={defer}
          onDone={done}
        />
      )}
    </section>
  );
};

const Crumb = ({
  ask,
  now,
  position,
  total,
}: {
  ask: Ask;
  now: number;
  position?: number | undefined;
  total?: number | undefined;
}) => (
  <div className="desk-crumb">
    {ask.chain.map((row, index) => (
      <span key={row.id} className="desk-crumb-step">
        {index > 0 ? <Icon name="chevronRight" size={11} /> : null}
        <span data-last={index === ask.chain.length - 1 || undefined}>{displayName(row)}</span>
      </span>
    ))}
    <span className="desk-tier">{tierOf(ask.row)}</span>
    <span className="desk-spacer" />
    <span className="desk-ago">
      {ago(ask.row.updated, now)}
      {position === undefined || total === undefined ? "" : ` · ${position} of ${total}`}
    </span>
  </div>
);

const editing = () =>
  document.activeElement?.matches("input, textarea, select, [contenteditable='true']") === true;

const AskCard = ({
  ask,
  rows,
  now,
  position,
  total,
  place,
  stale = false,
  replacement,
  onReplacement,
  onLater,
  onDone,
}: {
  ask: Ask;
  rows: Rows;
  now: number;
  position?: number;
  total?: number;
  place: "desk" | "home";
  stale?: boolean;
  replacement?: string | undefined;
  onReplacement?: (id: string) => void;
  onLater: (ask: Ask) => void;
  onDone: (ask: Ask) => void;
}) => {
  const navigate = useNavigate();

  const [text, setText] = useState("");

  const [busy, setBusy] = useState(false);

  const [picked, setPicked] = useState<string>();

  const [failed, setFailed] = useState<string>();

  const [moved, setMoved] = useState<string>();

  const [copied, setCopied] = useState(false);

  const card = useRef<HTMLElement>(null);

  const reply = useRef<HTMLTextAreaElement>(null);

  const locked = useRef(false);

  const keys = useRef(new Map<string, string>());

  const confirmTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(confirmTimer.current);
    },
    [],
  );

  const { call } = ask;

  const source = rows.get(ask.row.id);

  const hasSource = source !== undefined && !Ui.guards.deleted(source.ui);

  const closed = stale || moved !== undefined || call === undefined;

  const closedReason =
    moved ?? (stale ? "This question is no longer waiting." : "Reply in the thread.");

  const send = async (said: string, chosen?: string) => {
    if (locked.current || closed || call === undefined || said.trim() === "") {
      return;
    }

    const key = keys.current.get(said) ?? crypto.randomUUID();

    keys.current.set(said, key);
    locked.current = true;
    setBusy(true);
    setPicked(chosen);
    setFailed(undefined);

    const beat =
      chosen === undefined || still()
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            confirmTimer.current = setTimeout(resolve, 180);
          });

    try {
      const [result] = await Promise.all([
        answerAsk({ ...origin(), session: ask.row.id }, { call, text: said }, key),
        beat,
      ]);

      if (result.sent) {
        onDone(ask);
      } else {
        setPicked(undefined);
        setMoved(result.error);
        setText((draft) => draft || said);
      }
    } catch (error_) {
      setPicked(undefined);
      setFailed(String(error_));
    } finally {
      locked.current = false;
      setBusy(false);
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
      void send(option.label, option.label);
    } else if (event.key === "r" && !closed) {
      event.preventDefault();
      reply.current?.focus();
    } else if (event.key === "l" && !closed && !busy) {
      event.preventDefault();
      onLater(ask);
    } else if (event.key === "o" && hasSource) {
      event.preventDefault();
      open();
    }
  };

  useEffect(() => {
    if (place === "desk") {
      card.current?.focus({ preventScroll: true });
    }
  }, [place]);

  const options = closed
    ? []
    : ask.options.map((option, index) => {
        const chosen = picked === option.label;

        return (
          <button
            key={option.label}
            type="button"
            className="desk-option pressable"
            data-picked={chosen ? "true" : undefined}
            disabled={busy}
            onClick={() => void send(option.label, option.label)}
          >
            <span className="desk-option-text">
              <span>{option.label}</span>
              {option.detail === undefined ? null : <small>{option.detail}</small>}
            </span>
            {chosen ? (
              <span className="desk-option-check" aria-hidden="true">
                <Icon name="check" size={12} />
              </span>
            ) : place === "desk" && index < OPTION_KEYS.length ? (
              <kbd>{OPTION_KEYS[index]}</kbd>
            ) : null}
          </button>
        );
      });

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
          <Crumb ask={ask} now={now} position={position} total={total} />
          <p className="desk-question">{ask.question}</p>
        </>
      ) : null}
      {ask.why === undefined ? null : <p className="desk-why">{ask.why}</p>}
      {ask.html === undefined ? null : (
        <DeskHtml session={ask.row.id} rev={ask.html} title={ask.question} />
      )}
      {ask.visual === undefined ? null : (
        <Visual session={ask.row.id} rev={ask.visual} actions={options} />
      )}
      {options.length === 0 ? null : (
        <div className="desk-options" data-picked={picked === undefined ? undefined : "true"}>
          {options}
        </div>
      )}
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
            placeholder={`Reply to ${displayName(ask.row)}…`}
            aria-label="Reply"
            readOnly={closed}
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
                  {copied ? "Copied" : "Copy reply"}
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
                {busy ? <Spinner /> : null} Send reply
              </button>
              <button
                type="button"
                className="button pressable"
                disabled={busy}
                onClick={() => onLater(ask)}
              >
                Later
              </button>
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
        origin(),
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
        <span className="desk-rate-mark" aria-hidden="true">
          <Icon name="check" size={12} />
        </span>
        <span>
          {rated === "useful"
            ? "Marked useful."
            : "Noted. Crews in this repo will see it next turn."}
        </span>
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

type Swipe = {
  readonly x: number;
  readonly y: number;
  readonly rot: number;
  readonly active: boolean;
};

type Leave = "done" | "later";

type Exit = {
  readonly kind: Leave;
  readonly x: number;
  readonly y: number;
  readonly rot: number;
  readonly ms: number;
};

const SWIPE_REST: Swipe = { x: 0, y: 0, rot: 0, active: false };

const SWIPE_THRESHOLD = 100;

const SWIPE_FLY_MS = 220;

const INTERACTIVE = "a, button, input, textarea, select, summary, details, iframe, pre, code";

const tiltFor = (offset: number) => 0.034 * (1 - Math.max(-1, Math.min(1, offset)) * 1.25);

const TUCK_OUT_MS = 165;

const TUCK_IN_MS = 195;

const BriefDeck = ({
  items,
  rows,
  visit,
  now,
  returned,
  onLater,
  onReviewed,
  onAnswered,
}: {
  items: ReadonlyArray<DeskItem>;
  rows: Rows;
  visit: number;
  now: number;
  returned: boolean;
  onLater: (id: string) => void;
  onReviewed: (brief: Brief) => void;
  onAnswered: (ask: Ask) => void;
}) => {
  const [top] = items;

  const canSkip = items.length > 1;

  const canDismiss = top?.kind === "brief";

  const [drag, setDrag] = useState<Swipe>(SWIPE_REST);

  const [exit, setExit] = useState<Exit>();

  const [tucking, setTucking] = useState(false);

  const gesture = useRef<{
    id: number;
    x0: number;
    y0: number;
    t0: number;
    tilt: number;
    armed: Leave | undefined;
    locked: "none" | "x" | "y";
  }>(undefined);

  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const tuckTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(leaveTimer.current);
      clearTimeout(tuckTimer.current);
    },
    [],
  );

  const finish = (thrown?: Omit<Exit, "kind">) => {
    if (top === undefined || top.kind !== "brief" || exit !== undefined) {
      return;
    }

    if (still()) {
      onReviewed(top.brief);

      return;
    }

    const next: Exit = {
      kind: "done",
      x: thrown?.x ?? 520,
      y: thrown?.y ?? 22,
      rot: thrown?.rot ?? 12,
      ms: thrown?.ms ?? SWIPE_FLY_MS,
    };

    setDrag(SWIPE_REST);
    setExit(next);

    leaveTimer.current = setTimeout(() => {
      onReviewed(top.brief);
    }, next.ms);
  };

  const skip = (thrown?: Omit<Exit, "kind">) => {
    if (top === undefined || !canSkip || exit !== undefined) {
      return;
    }

    if (still()) {
      onLater(top.id);

      return;
    }

    const next: Exit = {
      kind: "later",
      x: thrown?.x ?? -320,
      y: thrown?.y ?? 14,
      rot: thrown?.rot ?? -8,
      ms: TUCK_OUT_MS,
    };

    setDrag(SWIPE_REST);
    setExit(next);

    tuckTimer.current = setTimeout(() => {
      setTucking(true);
    }, TUCK_OUT_MS);

    leaveTimer.current = setTimeout(() => {
      onLater(top.id);
    }, TUCK_OUT_MS + TUCK_IN_MS);
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || editing()) {
      return;
    }

    if (event.key === "ArrowRight" && canDismiss) {
      event.preventDefault();
      finish();
    }

    if (event.key === "ArrowLeft" && canSkip) {
      event.preventDefault();
      skip();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || exit !== undefined) {
      return;
    }

    if (
      document
        .elementsFromPoint(event.clientX, event.clientY)
        .some((element) => element.matches(INTERACTIVE))
    ) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();

    const offset =
      rect.height > 0 ? (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2) : 0;

    gesture.current = {
      id: event.pointerId,
      x0: event.clientX,
      y0: event.clientY,
      t0: performance.now(),
      tilt: tiltFor(offset),
      armed: undefined,
      locked: "none",
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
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
      const clamped = (!canSkip && dx < 0) || (!canDismiss && dx > 0) ? dx * 0.25 : dx;

      const nextArmed: Leave | undefined =
        canDismiss && clamped >= SWIPE_THRESHOLD
          ? "done"
          : canSkip && clamped <= -SWIPE_THRESHOLD
            ? "later"
            : undefined;

      if (nextArmed !== undefined && active.armed !== nextArmed) {
        navigator.vibrate?.(8);
      }

      active.armed = nextArmed;
      setDrag({ x: clamped, y: dy * 0.14, rot: clamped * active.tilt, active: true });
    }
  };

  const endGesture = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const active = gesture.current;

    if (active === undefined || active.id !== event.pointerId) {
      return;
    }

    gesture.current = undefined;

    if (active.locked !== "x") {
      return;
    }

    if (cancelled) {
      setDrag(SWIPE_REST);

      return;
    }

    const dx = event.clientX - active.x0;
    const dy = event.clientY - active.y0;
    const elapsed = Math.max(1, performance.now() - active.t0);
    const vx = dx / elapsed;
    const vy = dy / elapsed;
    const width = Math.max(event.currentTarget.clientWidth, 380);
    const speed = Math.min(2.2, Math.abs(vx));
    const ms = Math.round(Math.max(150, 230 - speed * 45));
    const throwY = dy * 0.14 + Math.max(-110, Math.min(130, vy * 160));

    if (canDismiss && (dx >= SWIPE_THRESHOLD || (vx > 0.45 && dx > 42))) {
      finish({
        x: Math.max(width * 1.15, dx + Math.max(260, vx * 220)),
        y: throwY,
        rot: dx * active.tilt + 8,
        ms,
      });

      return;
    }

    if (canSkip && (dx <= -SWIPE_THRESHOLD || (vx < -0.45 && dx < -42))) {
      skip({
        x: Math.min(-width * 0.72, dx - 90),
        y: Math.max(-40, Math.min(40, throwY * 0.4)),
        rot: Math.max(-12, dx * active.tilt - 4),
        ms: TUCK_OUT_MS,
      });

      return;
    }

    setDrag(SWIPE_REST);
  };

  const leaving = exit?.kind;

  const lift = exit === undefined ? Math.min(1, Math.abs(drag.x) / 140) : 1;

  const doneAlpha = !canDismiss
    ? 0
    : leaving === "done"
      ? 1
      : Math.min(1, Math.max(0, (drag.x - 24) / 76));

  const laterAlpha = !canSkip
    ? 0
    : leaving === "later"
      ? tucking
        ? 0
        : 1
      : Math.min(1, Math.max(0, (-drag.x - 24) / 76));

  const armedDone = canDismiss && (leaving === "done" || drag.x >= SWIPE_THRESHOLD);

  const armedLater = canSkip && (leaving === "later" || drag.x <= -SWIPE_THRESHOLD);

  const topTransform = tucking
    ? "translate3d(0, 18px, 0) scaleX(0.95) rotate(0deg)"
    : exit !== undefined
      ? `translate3d(${exit.x}px, ${exit.y}px, 0) rotate(${exit.rot}deg)`
      : drag.active || drag.x !== 0
        ? `translate3d(${drag.x}px, ${drag.y}px, 0) rotate(${drag.rot}deg)`
        : undefined;

  return (
    <div className="brief-stack" data-depth={Math.min(PEEK, items.length - 1)}>
      {items.slice(0, PEEK + 1).map((item, depth) => {
        const behindTransform =
          depth > 0
            ? `translateY(${(depth - lift) * 10}px) scaleX(${1 - (depth - lift) * 0.025})`
            : undefined;

        const renderItem = (entry: DeskItem, interactive: boolean) =>
          entry.kind === "ask" ? (
            <AskCard
              ask={entry.ask}
              rows={rows}
              now={now}
              position={1}
              total={items.length}
              place={interactive ? "desk" : "home"}
              onLater={() => skip()}
              onDone={onAnswered}
            />
          ) : (
            <BriefCard
              brief={entry.brief}
              rows={rows}
              fresh={entry.brief.at > visit}
              now={now}
              canSkip={interactive ? canSkip : items.length > 2}
              saving={interactive && exit !== undefined}
              failed={false}
              interactive={interactive}
              onLater={() => skip()}
              onDone={() => finish()}
            />
          );

        return (
          <div
            className="brief-sheet"
            key={item.id}
            data-depth={depth}
            data-kind={item.kind}
            data-dragging={depth === 0 && drag.active ? "true" : undefined}
            data-leaving={depth === 0 && leaving === "done" ? "done" : undefined}
            data-tuck-out={depth === 0 && leaving === "later" && !tucking ? "true" : undefined}
            data-tucking={depth === 0 && tucking ? "true" : undefined}
            data-promoted={depth === 1 && tucking ? "true" : undefined}
            data-returned={depth === 0 && returned ? "true" : undefined}
            data-swipe={
              depth === 0 && doneAlpha > 0.25
                ? "done"
                : depth === 0 && laterAlpha > 0.25
                  ? "later"
                  : undefined
            }
            aria-hidden={depth > 0 || undefined}
            style={
              depth === 0
                ? topTransform === undefined
                  ? undefined
                  : {
                      transform: topTransform,
                      transitionDuration: tucking
                        ? `${TUCK_IN_MS}ms`
                        : exit === undefined
                          ? undefined
                          : `${exit.ms}ms`,
                    }
                : behindTransform === undefined
                  ? undefined
                  : { transform: behindTransform }
            }
            onPointerDown={depth === 0 ? onPointerDown : undefined}
            onPointerMove={depth === 0 ? onPointerMove : undefined}
            onPointerUp={depth === 0 ? (event) => endGesture(event, false) : undefined}
            onPointerCancel={depth === 0 ? (event) => endGesture(event, true) : undefined}
          >
            {depth === 0 ? (
              <>
                {doneAlpha > 0 ? (
                  <span
                    className="brief-stamp"
                    data-kind="done"
                    data-armed={armedDone ? "true" : undefined}
                    aria-hidden="true"
                    style={{ opacity: doneAlpha }}
                  >
                    <Icon name="check" size={14} /> Done
                  </span>
                ) : null}
                {laterAlpha > 0 ? (
                  <span
                    className="brief-stamp"
                    data-kind="later"
                    data-armed={armedLater ? "true" : undefined}
                    aria-hidden="true"
                    style={{ opacity: laterAlpha }}
                  >
                    Later
                  </span>
                ) : null}
                {renderItem(item, true)}
              </>
            ) : null}
            {depth === 1 ? (
              <div className="brief-peek" style={{ opacity: 0.42 + 0.58 * lift }}>
                {renderItem(item, false)}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

const BriefCard = ({
  brief,
  rows,
  fresh,
  now,
  canSkip,
  saving,
  failed,
  interactive = true,
  onLater,
  onDone,
}: {
  brief: Brief;
  rows: Rows;
  fresh: boolean;
  now: number;
  canSkip: boolean;
  saving: boolean;
  failed: boolean;
  interactive?: boolean;
  onLater: () => void;
  onDone: () => void;
}) => {
  const navigate = useNavigate();

  const [opened, setOpened] = useState<{ readonly src: string; readonly from: OriginRect }>();

  const [feedbackOpen, setFeedbackOpen] = useState(false);

  const [replyOpen, setReplyOpen] = useState(false);

  const [replyText, setReplyText] = useState("");

  const [sending, setSending] = useState(false);

  const [picked, setPicked] = useState<string>();

  const [sendError, setSendError] = useState<string>();

  const replyRef = useRef<HTMLTextAreaElement>(null);

  const beatTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(beatTimer.current);
    },
    [],
  );

  const endpoint = { ...origin(), session: brief.session };

  const sendReply = async (said: string, chosen?: string) => {
    if (sending || saving || said.trim() === "") {
      return;
    }

    setSending(true);
    setPicked(chosen);
    setSendError(undefined);

    const payload = `Re: ${brief.title}\n\n${said.trim()}`;

    const beat =
      chosen === undefined || still()
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            beatTimer.current = setTimeout(resolve, 180);
          });

    try {
      await Promise.all([submit(endpoint, payload, crypto.randomUUID()), beat]);
      onDone();
    } catch (error_) {
      setPicked(undefined);
      setSendError(String(error_));
    } finally {
      setSending(false);
    }
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!interactive || event.metaKey || event.ctrlKey || event.altKey || editing()) {
      return;
    }

    const action = brief.actions[OPTION_KEYS.indexOf(event.key)];

    if (action !== undefined) {
      event.preventDefault();
      void sendReply(action.reply ?? action.label, action.label);

      return;
    }

    if (event.key === "r") {
      event.preventDefault();
      setReplyOpen(true);
      requestAnimationFrame(() => replyRef.current?.focus());
    }

    if (event.key === "o") {
      event.preventDefault();
      void navigate({
        to: "/s/$sessionId",
        params: { sessionId: brief.session },
        search: { call: callOf(brief) },
      });
    }
  });

  useEffect(() => {
    if (!interactive) {
      return;
    }

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [interactive]);

  return (
    <article className="desk-brief" data-tone={brief.tone} data-fresh={fresh || undefined}>
      <div className="desk-brief-main" data-scroll>
        <div className="desk-brief-head">
          <span className="desk-brief-tone">
            {fresh ? <span className="sr-only">New: </span> : null}
            {brief.tone === "progress" ? "Update" : brief.tone}
          </span>
          <Link
            to="/s/$sessionId"
            params={{ sessionId: brief.session }}
            search={{ call: callOf(brief) }}
            className="desk-brief-from"
          >
            {nameOf(rows, brief.session)}
          </Link>
          <span className="desk-spacer" />
          <span className="desk-ago">{ago(brief.at, now)}</span>
        </div>
        <h3 className="desk-brief-heading" aria-live="polite">
          {brief.title}
        </h3>
        <div className="desk-brief-body">
          <Markdown text={brief.body} />
        </div>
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
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();

                    setOpened({
                      src,
                      from: {
                        left: rect.left,
                        top: rect.top,
                        width: rect.width,
                        height: rect.height,
                      },
                    });
                  }}
                >
                  <img src={src} alt="" loading="lazy" />
                </button>
              );
            })}
          </div>
        )}
        {brief.html === null ? null : (
          <DeskHtml session={brief.session} rev={brief.html} title={brief.title} />
        )}
        {brief.visual === null ? null : <Visual session={brief.session} rev={brief.visual} />}
        {brief.actions.length === 0 ? null : (
          <div className="desk-options" data-picked={picked === undefined ? undefined : "true"}>
            {brief.actions.map((action, index) => {
              const chosen = picked === action.label;

              return (
                <button
                  key={action.label}
                  type="button"
                  className="desk-option pressable"
                  data-picked={chosen ? "true" : undefined}
                  disabled={saving || sending}
                  onClick={() => void sendReply(action.reply ?? action.label, action.label)}
                >
                  <span className="desk-option-text">
                    <span>{action.label}</span>
                    {action.detail === undefined ? null : <small>{action.detail}</small>}
                  </span>
                  {chosen ? (
                    <span className="desk-option-check" aria-hidden="true">
                      <Icon name="check" size={12} />
                    </span>
                  ) : index < OPTION_KEYS.length ? (
                    <kbd>{OPTION_KEYS[index]}</kbd>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
        <Reveal open={replyOpen}>
          <form
            className="desk-reply brief-reply"
            onSubmit={(event) => {
              event.preventDefault();
              void sendReply(replyText);
            }}
          >
            <textarea
              ref={replyRef}
              value={replyText}
              rows={2}
              placeholder={`Reply to ${nameOf(rows, brief.session)}…`}
              aria-label="Reply to brief"
              onChange={(event) => setReplyText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void sendReply(replyText);
                }

                if (event.key === "Escape") {
                  setReplyOpen(false);
                }
              }}
            />
            <div className="desk-actions">
              <button
                type="submit"
                className="button pressable"
                data-primary
                disabled={sending || saving || replyText.trim() === ""}
              >
                {sending ? <Spinner /> : null}
                Send to {nameOf(rows, brief.session)}
              </button>
              <button
                type="button"
                className="button pressable"
                onClick={() => setReplyOpen(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Reveal>
        {sendError === undefined ? null : (
          <div className="notice" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{sendError}</span>
          </div>
        )}
      </div>
      <div className="brief-footer">
        <div className="brief-feedback" data-open={feedbackOpen ? "true" : undefined}>
          <button
            type="button"
            className="brief-feedback-toggle pressable"
            aria-expanded={feedbackOpen}
            onClick={() => setFeedbackOpen((open) => !open)}
          >
            <Icon name="chevronRight" size={12} />
            <span>Feedback</span>
          </button>
          <Reveal open={feedbackOpen}>
            <Rate
              session={brief.session}
              call={brief.id.slice(brief.session.length + 1)}
              rows={rows}
              what="brief"
            />
          </Reveal>
        </div>
        <div className="brief-footer-actions">
          <button
            type="button"
            className="button pressable"
            aria-pressed={replyOpen}
            disabled={saving || sending}
            onClick={() => {
              setReplyOpen((open) => {
                const next = !open;

                if (next) {
                  requestAnimationFrame(() => replyRef.current?.focus());
                }

                return next;
              });
            }}
          >
            Reply
          </button>
          {canSkip ? (
            <button
              type="button"
              className="button pressable"
              disabled={saving || sending}
              onClick={onLater}
            >
              <Icon name="chevronLeft" size={13} />
              Later
            </button>
          ) : null}
          <Link
            to="/s/$sessionId"
            params={{ sessionId: brief.session }}
            search={{ call: callOf(brief) }}
            className="button pressable"
          >
            Open
            <Icon name="arrowRight" size={13} />
          </Link>
          <button
            type="button"
            className="button pressable"
            data-primary="true"
            disabled={saving || sending}
            onClick={onDone}
          >
            <Icon name="check" size={14} /> Done
          </button>
        </div>
        {failed ? (
          <span className="desk-rate-error" role="alert">
            Couldn’t save. Try Done again.
          </span>
        ) : null}
      </div>
      {opened === undefined ? null : (
        <Lightbox src={opened.src} from={opened.from} onClose={() => setOpened(undefined)} />
      )}
    </article>
  );
};

const progressKey = (progress: Progress) =>
  progress.kind === "track" ? progress.track.id : `row:${progress.row.id}`;

const ProgressRow = ({ progress, rows, now }: { progress: Progress; rows: Rows; now: number }) => {
  if (progress.kind === "row") {
    const { row } = progress;

    return (
      <Link to="/s/$sessionId" params={{ sessionId: row.id }} className="desk-working pressable">
        <StatusMark mark="working" />
        <span className="desk-working-name">{displayName(row)}</span>
        <span className="desk-tier">{tierOf(row)}</span>
        <span className="desk-working-sub">{row.summary ?? ""}</span>
        <span className="desk-ago">{ago(row.updated, now)}</span>
      </Link>
    );
  }

  return <TrackCard track={progress.track} shown={progress.shown} rows={rows} now={now} />;
};

const STEP_MARK = { done: "check", now: undefined, todo: undefined, skipped: "x" } as const;

const TrackCard = ({
  track,
  shown,
  rows,
  now,
}: {
  track: Track;
  shown: Shown;
  rows: Rows;
  now: number;
}) => {
  const finished = track.status !== "working";

  const [open, setOpen] = useState(false);

  const [gone, setGone] = useState(false);

  if (gone) {
    return null;
  }

  const done = track.steps.filter((step) => step.state === "done").length;

  return (
    <article className="desk-track" data-shown={shown.kind}>
      <div className="desk-track-head">
        <button
          type="button"
          className="desk-track-toggle pressable"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
        >
          <span className="desk-track-dot" aria-hidden="true" />
          <span className="desk-track-title">{track.title}</span>
          <Icon name={open ? "chevronUp" : "chevronDown"} size={12} />
        </button>
        <span className="desk-track-status">{shown.label}</span>
        {track.steps.length === 0 ? null : (
          <span className="desk-track-count">
            {done}/{track.steps.length}
          </span>
        )}
        <span className="desk-spacer" />
        <span className="desk-ago">{ago(track.at, now)}</span>
        {finished ? (
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => {
              setGone(true);
              void dismissBrief(origin(), track.id).catch(() => setGone(false));
            }}
          >
            <Icon name="x" size={13} />
          </button>
        ) : null}
      </div>
      <Link to="/s/$sessionId" params={{ sessionId: track.session }} className="desk-brief-from">
        {nameOf(rows, track.session)}
        <Icon name="arrowRight" size={11} />
      </Link>
      {track.steps.length === 0 ? null : (
        <span className="desk-track-bar" aria-hidden="true">
          {track.steps.map((step, index) => (
            <i key={`${index}:${step.label}`} data-state={step.state} />
          ))}
        </span>
      )}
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
      <p className="desk-away">
        <span className="desk-away-label">Desk history</span>
        <span>
          How the Desk is doing, from its append-only log. Marking something as noise teaches crews
          in that repo.
        </span>
      </p>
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
      <section className="desk-section" aria-label="Marked as noise">
        <div className="desk-section-head">
          <h2>Marked as noise</h2>
          <span className="desk-hint">crews read the latest of these each turn</span>
        </div>
        {report.noisy.length === 0 ? (
          <p className="desk-empty">Nothing marked yet.</p>
        ) : (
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
        )}
      </section>
      <section className="desk-section" aria-label="Log">
        <div className="desk-section-head">
          <h2>Log</h2>
          <span className="desk-hint">newest first</span>
        </div>
        {events.length === 0 ? (
          <p className="desk-empty">The log is empty.</p>
        ) : (
          <div className="desk-list desk-log">
            {events.slice(0, 80).map((event) => (
              <div key={event.seq} className="desk-event" data-kind={event.kind}>
                <span className="desk-event-kind">{KIND[event.kind]}</span>
                <Link
                  to="/s/$sessionId"
                  params={{ sessionId: event.session }}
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
    </div>
  );
};
