import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Origin } from "../protocol/client.ts";
import { answerAsk, deskView, dismissBrief, sendFeedback, submit } from "../protocol/client.ts";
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
import { Icon, Spinner } from "./icon.tsx";
import { ago, markOf, SidebarButton, ViewSwitch, StatusMark, useNow } from "./layout.tsx";
import { Markdown } from "./markdown.tsx";
import { PAGE, useSessions } from "./sessions.tsx";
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

const TABS = { desk: "Briefs", activity: "Activity" } as const;

type Tab = keyof typeof TABS;

export const Desk = () => {
  const sessions = useSessions();

  const now = useNow();

  const { view, error, reviewed } = useDeskView(sessions.desk);

  const [tab, setTab] = useState<Tab>("desk");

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
        <div className="segmented desk-tabs" role="tablist" aria-label="Desk view">
          {(["desk", "activity"] as const).map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              aria-selected={tab === each}
              className="segmented-option pressable"
              onClick={() => setTab(each)}
            >
              {TABS[each]}
            </button>
          ))}
        </div>
      </header>
      <main className="desk" data-scroll>
        {error === undefined ? null : (
          <div className="notice" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
        <DeskBoard
          activity={tab === "activity"}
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

const DeskBoard = ({
  activity,
  loading,
  onReviewed,
  rows,
  view,
  visit,
  now,
}: {
  activity: boolean;
  loading: boolean;
  onReviewed: (id: string) => void;
  rows: Rows;
  view: DeskView;
  visit: number;
  now: number;
}) => {
  const { asks, queue, defer, done } = useQueue(rows);

  const [history, setHistory] = useState(false);

  const [reviewedOne, setReviewedOne] = useState(false);

  const { briefs } = view;
  const [brief] = briefs;

  const progress = progressOf(view.tracks, rows);

  if (activity) {
    return (
      <div className="desk-board">
        {progress.length > 0 ? (
          <section className="desk-section">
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
        ) : (
          <p className="desk-empty">No work in progress.</p>
        )}
        <CaptainStrip rows={rows} asks={asks} now={now} />
        <button
          type="button"
          className="button pressable"
          style={{ alignSelf: "start" }}
          aria-expanded={history}
          onClick={() => setHistory((open) => !open)}
        >
          {history ? "Hide history" : "View history"}
        </button>
        {history && <AuditBoard rows={rows} events={view.events} now={now} />}
      </div>
    );
  }

  return (
    <div className="desk-board">
      {(brief !== undefined || loading || reviewedOne || queue.length === 0) && (
        <section className="desk-section brief-review" aria-label="Briefs">
          {brief !== undefined && (
            <div className="desk-section-head">
              <h2>Briefs to review</h2>
              <span className="desk-hint">{briefs.length} left</span>
            </div>
          )}
          {brief === undefined ? (
            <p
              className="desk-empty"
              data-reserved={reviewedOne || loading || undefined}
              role="status"
            >
              {loading ? "Loading briefs…" : "No briefs to review."}
            </p>
          ) : (
            <div className="brief-stack" data-depth={Math.min(PEEK, briefs.length - 1)}>
              {briefs.slice(0, PEEK + 1).map((item, depth) => (
                <div
                  className="brief-sheet"
                  key={item.id}
                  data-depth={depth}
                  aria-hidden={depth > 0 || undefined}
                >
                  {depth === 0 ? (
                    <BriefCard
                      brief={item}
                      rows={rows}
                      fresh={item.at > visit}
                      now={now}
                      onReviewed={(id) => {
                        setReviewedOne(true);
                        onReviewed(id);
                      }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {queue.length > 0 && (
        <section className="desk-section" aria-label="Questions to answer">
          <div className="desk-section-head">
            <h2>Questions to answer</h2>
            {queue.length > 0 ? <span className="desk-count">{queue.length}</span> : null}
            <span className="desk-keys desktop-only">
              <kbd>1</kbd>–<kbd>4</kbd> pick · <kbd>r</kbd> reply · <kbd>l</kbd> later ·{" "}
              <kbd>o</kbd> open
            </span>
          </div>
          <Deck queue={queue} rows={rows} now={now} onLater={defer} onDone={done} />
        </section>
      )}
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

const Deck = ({
  queue,
  rows,
  now,
  onLater,
  onDone,
}: {
  queue: ReadonlyArray<Ask>;
  rows: Rows;
  now: number;
  onLater: (ask: Ask) => void;
  onDone: (ask: Ask) => void;
}) => {
  const [top] = queue;

  const behind = queue.slice(1, 1 + PEEK);

  return (
    <div className="desk-deck" data-depth={behind.length}>
      {behind.toReversed().map((ask, index) => (
        <div
          key={askKey(ask)}
          className="desk-card desk-card-behind"
          data-depth={behind.length - index}
          aria-hidden="true"
        >
          <Crumb ask={ask} now={now} />
          <p className="desk-question">{ask.question}</p>
        </div>
      ))}
      {top === undefined ? null : (
        <AskCard
          key={askKey(top)}
          ask={top}
          rows={rows}
          now={now}
          position={1}
          total={queue.length}
          place="desk"
          onLater={onLater}
          onDone={onDone}
        />
      )}
    </div>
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

  const [failed, setFailed] = useState<string>();

  const [moved, setMoved] = useState<Moved>();

  const reply = useRef<HTMLTextAreaElement>(null);

  const keys = useRef(new Map<string, string>());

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

  const send = async (said: string) => {
    if (busy || said.trim() === "") {
      return;
    }

    setBusy(true);
    setFailed(undefined);

    try {
      if (ask.call === undefined) {
        await submit(endpoint, said, keyFor(said));
        onDone(ask);

        return;
      }

      const result = await answerAsk(endpoint, { call: ask.call, text: said }, keyFor(said));

      if (result.sent) {
        onDone(ask);
      } else {
        setMoved({ key: askKey(ask), error: result.error, text: said });
      }
    } catch (error_) {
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
      void send(option.label);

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
        <div className="desk-options">
          {ask.options.map((option, index) => (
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
              {place === "desk" && index < OPTION_KEYS.length ? (
                <kbd>{OPTION_KEYS[index]}</kbd>
              ) : null}
            </button>
          ))}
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

const BriefCard = ({
  onReviewed,
  brief,
  rows,
  fresh,
  now,
}: {
  onReviewed: (id: string) => void;
  brief: Brief;
  rows: Rows;
  fresh: boolean;
  now: number;
}) => {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const finish = async () => {
    setSaving(true);
    setFailed(false);

    try {
      await dismissBrief(origin(), brief.id);
      onReviewed(brief.id);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="desk-brief" data-tone={brief.tone} data-fresh={fresh || undefined}>
      <div className="desk-brief-main">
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
        {brief.visual === null ? null : (
          <Visual session={brief.session} rev={brief.visual} compact />
        )}
      </div>
      <div className="brief-footer">
        <details className="brief-feedback">
          <summary>Feedback</summary>
          <Rate
            session={brief.session}
            call={brief.id.slice(brief.session.length + 1)}
            rows={rows}
            what="brief"
          />
        </details>
        <button
          type="button"
          className="button pressable"
          data-primary="true"
          disabled={saving}
          onClick={() => void finish()}
        >
          <Icon name="check" size={14} /> Done
        </button>
        {failed ? (
          <span className="desk-rate-error" role="alert">
            Couldn’t save. Try Done again.
          </span>
        ) : null}
      </div>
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
      {open ? (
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
      ) : null}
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
