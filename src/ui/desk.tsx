import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { Origin } from "../protocol/client.ts";
import {
  answerAsk,
  deskView,
  dismissBrief,
  fileUrl,
  sendFeedback,
  submit,
} from "../protocol/client.ts";
import { askKey, asksOf, audit, progressOf, queueOf } from "../protocol/desk.ts";
import type {
  Ask,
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
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(String(error_));
        }
      }
    };

    void load();

    return () => {
      current = false;
    };
  }, [seq, revision]);

  return { view, error, reviewed };
};

const nameOf = (rows: Rows, session: string) => {
  const row = rows.get(session);

  return row === undefined ? session.slice(0, 8) : displayName(row);
};

type Moved = { readonly key: string; readonly error: string; readonly text: string };

export const Desk = () => {
  const sessions = useSessions();

  const now = useNow();

  const { view, error, reviewed } = useDeskView(sessions.desk);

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
          loading={view === EMPTY_VIEW && error === undefined}
          onReviewed={reviewed}
          rows={sessions.rows}
          view={view}
          visit={visit}
          now={now}
        />
      </main>
      <footer className="desk-mobile-foot mobile-only">
        <ViewSwitch asking={asksOf(sessions.rows).length} />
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

const DeskBoard = ({
  history,
  loading,
  onReviewed,
  rows,
  view,
  visit,
  now,
}: {
  history: boolean;
  loading: boolean;
  onReviewed: (id: string) => void;
  rows: Rows;
  view: DeskView;
  visit: number;
  now: number;
}) => {
  const { asks, queue, done } = useQueue(rows);

  const [reviewedCount, setReviewedCount] = useState(0);

  const [laterBriefs, setLaterBriefs] = useState<ReadonlyArray<string>>([]);

  const [pendingDismiss, setPendingDismiss] = useState<Brief>();

  const [returnedId, setReturnedId] = useState<string>();

  const [dismissError, setDismissError] = useState<string>();

  const pendingRef = useRef<{
    readonly brief: Brief;
    readonly timer: ReturnType<typeof setTimeout>;
  }>(undefined);

  const commitDismiss = useCallback(
    (item: Brief) => {
      void dismissBrief(origin(), item.id).then(
        () => {
          onReviewed(item.id);
        },
        () => {
          setDismissError("Couldn’t dismiss brief. Try again.");
          setPendingDismiss((current) => (current?.id === item.id ? undefined : current));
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

  const queueDismiss = useCallback(
    (item: Brief) => {
      flushPending();
      setReviewedCount((count) => count + 1);
      setDismissError(undefined);
      setReturnedId(undefined);
      setLaterBriefs((ids) => ids.filter((each) => each !== item.id));
      setPendingDismiss(item);

      const timer = setTimeout(() => {
        if (pendingRef.current?.brief.id === item.id) {
          pendingRef.current = undefined;
          setPendingDismiss(undefined);
          commitDismiss(item);
        }
      }, UNDO_MS);

      pendingRef.current = { brief: item, timer };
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

  const deferredItems = new Set(laterBriefs);

  const visibleBriefs = view.briefs.filter((item) => item.id !== pendingDismiss?.id);

  const rawItems: ReadonlyArray<DeskItem> = [
    ...queue.map((ask) => ({ kind: "ask", id: `ask:${askKey(ask)}`, ask }) satisfies DeskItem),
    ...visibleBriefs.map(
      (item) => ({ kind: "brief", id: item.id, brief: item }) satisfies DeskItem,
    ),
  ];

  const items = [
    ...rawItems.filter((item) => !deferredItems.has(item.id)),
    ...laterBriefs.flatMap((id) => rawItems.filter((item) => item.id === id)),
  ];

  const [top] = items;

  const deferItem = useCallback((id: string) => {
    setReturnedId(undefined);
    setLaterBriefs((ids) => [...ids.filter((each) => each !== id), id]);
  }, []);

  const finishAsk = useCallback(
    (ask: Ask) => {
      setReviewedCount((count) => count + 1);
      setLaterBriefs((ids) => ids.filter((each) => each !== `ask:${askKey(ask)}`));
      done(ask);
    },
    [done],
  );

  const deckTotal = reviewedCount + items.length;

  const deckStep = Math.min(deckTotal, reviewedCount + 1);

  const progress = progressOf(view.tracks, rows);

  const hasActivity = progress.length > 0 || captainsOf(rows).length > 0;

  if (history) {
    return <AuditBoard rows={rows} events={view.events} now={now} />;
  }

  return (
    <div className="desk-board">
      <section className="desk-section brief-review" aria-label="Desk inbox">
        {top !== undefined && (
          <div className="desk-section-head">
            <h2>{top.kind === "ask" ? "Needs your answer" : "Desk inbox"}</h2>
            {queue.length > 0 ? <span className="desk-count">{queue.length}</span> : null}
            <span className="desk-keys desktop-only">
              {(top.kind === "ask" ? top.ask.options.length : top.brief.actions.length) > 0 ? (
                <>
                  <kbd>1</kbd>–
                  <kbd>
                    {top.kind === "ask" ? top.ask.options.length : top.brief.actions.length}
                  </kbd>{" "}
                  pick ·{" "}
                </>
              ) : null}
              <kbd>r</kbd> reply ·{" "}
              {items.length > 1 ? (
                <>
                  <kbd>←</kbd> later ·{" "}
                </>
              ) : null}
              {top.kind === "brief" ? (
                <>
                  <kbd>→</kbd> done ·{" "}
                </>
              ) : null}
              <kbd>o</kbd> open
            </span>
            <span className="desk-hint">
              {deckTotal > 1 ? (
                <>
                  <Tick value={deckStep} /> / {deckTotal}
                </>
              ) : (
                <>
                  <Tick value={items.length} /> left
                </>
              )}
            </span>
          </div>
        )}
        {top !== undefined && deckTotal > 1 ? (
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
        {top === undefined ? (
          loading ? (
            <p className="desk-empty" data-reserved="true" role="status">
              Loading Desk…
            </p>
          ) : (
            <CaughtUp reserved={reviewedCount > 0} />
          )
        ) : (
          <BriefDeck
            key={top.id}
            items={items}
            rows={rows}
            visit={visit}
            now={now}
            returned={top.id === returnedId}
            onLater={deferItem}
            onReviewed={queueDismiss}
            onAnswered={finishAsk}
          />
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
        </div>
      ) : null}
    </div>
  );
};

export const Waiting = ({ rows, now }: { rows: Rows; now: number }) => {
  const { queue, defer, done } = useQueue(rows);

  const [top] = queue;

  if (top === undefined) {
    return null;
  }

  return (
    <section className="waiting" aria-labelledby="waiting-label">
      <div className="waiting-head">
        <h2 id="waiting-label">Waiting on you</h2>
        <span className="desk-count">{queue.length}</span>
        <Link to="/desk" className="waiting-all pressable">
          Open Desk
          <Icon name="arrowRight" size={12} />
        </Link>
      </div>
      <AskCard
        key={askKey(top)}
        ask={top}
        rows={rows}
        now={now}
        position={1}
        total={queue.length}
        place="home"
        onLater={defer}
        onDone={done}
      />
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
  position?: number;
  total?: number;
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
  onLater,
  onDone,
}: {
  ask: Ask;
  rows: Rows;
  now: number;
  position: number;
  total: number;
  place: "desk" | "home";
  onLater: (ask: Ask) => void;
  onDone: (ask: Ask) => void;
}) => {
  const navigate = useNavigate();

  const [text, setText] = useState("");

  const [busy, setBusy] = useState(false);

  const [picked, setPicked] = useState<string>();

  const [failed, setFailed] = useState<string>();

  const [moved, setMoved] = useState<Moved>();

  const reply = useRef<HTMLTextAreaElement>(null);

  const keys = useRef(new Map<string, string>());

  const confirmTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(confirmTimer.current);
    },
    [],
  );

  const endpoint = { ...origin(), session: ask.row.id };

  const keyFor = (said: string) => {
    const known = keys.current.get(said);

    if (known !== undefined) {
      return known;
    }

    const made = crypto.randomUUID();

    keys.current.set(said, made);

    return made;
  };

  const send = async (said: string, chosen?: string) => {
    if (busy || said.trim() === "") {
      return;
    }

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
      if (ask.call === undefined) {
        await Promise.all([submit(endpoint, said, keyFor(said)), beat]);
        onDone(ask);

        return;
      }

      const [result] = await Promise.all([
        answerAsk(endpoint, { call: ask.call, text: said }, keyFor(said)),
        beat,
      ]);

      if (result.sent) {
        onDone(ask);
      } else {
        setPicked(undefined);
        setMoved({ key: askKey(ask), error: result.error, text: said });
      }
    } catch (error_) {
      setPicked(undefined);
      setFailed(String(error_));
    } finally {
      setBusy(false);
    }
  };

  const sendAsMessage = async () => {
    if (moved === undefined) {
      return;
    }

    setBusy(true);

    try {
      await submit(endpoint, moved.text, keyFor(`message:${moved.text}`));
      onDone(ask);
    } catch (error_) {
      setFailed(String(error_));
    } finally {
      setBusy(false);
    }
  };

  const open = () => void navigate({ to: "/s/$sessionId", params: { sessionId: ask.row.id } });

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (place === "home" || event.metaKey || event.ctrlKey || event.altKey || editing()) {
      return;
    }

    const option = ask.options[OPTION_KEYS.indexOf(event.key)];

    if (option !== undefined) {
      event.preventDefault();
      void send(option.label, option.label);

      return;
    }

    if (event.key === "r") {
      event.preventDefault();
      reply.current?.focus();
    }

    if (event.key === "l") {
      event.preventDefault();
      onLater(ask);
    }

    if (event.key === "o") {
      event.preventDefault();
      open();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <article className="desk-card" data-busy={busy || undefined} aria-label={ask.question}>
      <Crumb ask={ask} now={now} position={position} total={total} />
      <p className="desk-question">{ask.question}</p>
      {ask.why === undefined ? null : <p className="desk-why">{ask.why}</p>}
      {ask.html === undefined ? null : (
        <DeskHtml session={ask.row.id} rev={ask.html} title={ask.question} />
      )}
      {ask.visual === undefined ? null : (
        <Visual
          session={ask.row.id}
          rev={ask.visual}
          actions={ask.options.map((option) => (
            <button
              key={option.label}
              type="button"
              className="desk-option pressable"
              disabled={busy}
              onClick={() => void send(option.label)}
            >
              <span className="desk-option-text">
                <span>{option.label}</span>
                {option.detail === undefined ? null : <small>{option.detail}</small>}
              </span>
            </button>
          ))}
        />
      )}
      {ask.options.length === 0 ? null : (
        <div className="desk-options" data-picked={picked === undefined ? undefined : "true"}>
          {ask.options.map((option, index) => {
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
          })}
        </div>
      )}
      {moved === undefined ? null : (
        <div className="notice desk-moved">
          <Icon name="alert" size={14} />
          <span>{moved.error} Your answer was not sent.</span>
          <button
            type="button"
            className="button pressable"
            disabled={busy}
            onClick={() => void sendAsMessage()}
          >
            Send as a message
          </button>
        </div>
      )}
      {failed === undefined ? null : (
        <div className="notice" data-tone="error">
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
        <textarea
          ref={reply}
          value={text}
          rows={2}
          placeholder={`Reply to ${displayName(ask.row)}…`}
          aria-label="Reply"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send(text);
            }

            if (event.key === "Escape") {
              event.currentTarget.blur();
            }
          }}
        />
        <div className="desk-actions">
          <button
            type="submit"
            className="button pressable"
            data-primary
            disabled={busy || text.trim() === ""}
          >
            {busy ? <Spinner /> : null}
            Send to {displayName(ask.row)}
          </button>
          <button type="button" className="button pressable" onClick={() => onLater(ask)}>
            Later
          </button>
          <span className="desk-spacer" />
          <button type="button" className="button pressable" onClick={open}>
            Open chat
            <Icon name="arrowRight" size={13} />
          </button>
        </div>
      </form>
      {place === "home" ? null : (
        <Rate
          session={ask.row.id}
          call={ask.call ?? `rev:${ask.row.rev}`}
          rows={rows}
          what="question"
        />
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
      void navigate({ to: "/s/$sessionId", params: { sessionId: brief.session } });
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
