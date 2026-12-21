import { Link } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { useEffect, useRef, useState } from "react";
import { feedOriginal, feedView, reviewFeed } from "../protocol/client.ts";
import { actionServer, objectArgs, payload } from "../protocol/feed.ts";
import type { FeedCard, FeedKind, FeedRequest, FeedView } from "../protocol/feed.ts";
import { FeedBlocks } from "./feed-blocks.tsx";
import { Icon } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { PAGE, SNOOZE_DURATIONS, useSessions } from "./sessions.tsx";
import { AppMark, appName, labelOf } from "./watch-summary.tsx";
import "./feed.css";

export const useFeed = () => {
  const { desk, connection } = useSessions();
  const [view, set] = useState<FeedView>();
  const [error, fail] = useState("");
  const [notice, announce] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, reload] = useState(0);
  const writing = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    let live = true;

    const load = async () => {
      try {
        const ticket = generation.current;
        const next = await feedView(PAGE);

        if (live && !writing.current && generation.current === ticket) {
          set(next);
        }
      } catch {
        if (live) {
          fail("Couldn’t load your feed. Check the connection and try again.");
        }
      }
    };

    const id = window.setTimeout(() => void load(), 80);

    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [desk, connection, refresh]);

  const retry = () => {
    fail("");
    reload((n) => n + 1);
  };

  const send = async (req: FeedRequest) => {
    if (writing.current) {
      return;
    }

    writing.current = true;
    setBusy(req.id);
    fail("");

    try {
      const result = await reviewFeed(PAGE, req);
      generation.current++;
      set(result);
      const card = result.cards.find((c) => c.id === req.id);
      announce(
        card?.result ||
          {
            done: "Moved to History.",
            later: "Snoozed.",
            save: "Draft saved.",
            restore: "Restored.",
            useful: "Feedback saved.",
            noise: "Feedback saved.",
            dismiss: "Suggestion dismissed.",
            apply: "Check History for the result.",
            resolve: "Delivery status recorded.",
          }[req.action],
      );
    } catch (error_) {
      fail(String(error_));
      reload((n) => n + 1);
    } finally {
      setBusy("");
      writing.current = false;
    }
  };

  return { view, error, notice, busy, send, retry };
};

type Data = ReturnType<typeof useFeed>;

type Suggestion = FeedView["suggestions"][number];

const KIND_ORDER: ReadonlyArray<FeedKind> = ["watch", "task", "check", "reminder"];

const KIND_LABEL: Record<FeedKind, string> = {
  watch: "Watches",
  task: "Tasks",
  check: "Checks",
  reminder: "Reminders",
};

const date = (at: number) =>
  new Date(at).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

const stamp = (at: number, now: number) => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));

  if (minutes < 1) {
    return "Just now";
  }

  if (minutes < 60) {
    return minutes + "m ago";
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return hours + "h ago";
  }

  const days = Math.floor(hours / 24);

  if (days < 7) {
    return days + "d ago";
  }

  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const stateLabel = (card: FeedCard) => {
  if (card.status === "open") {
    return "Snoozed until " + date(card.until);
  }

  return {
    stale: "Out of date",
    unknown: "Delivery unconfirmed",
    done: "Reviewed",
    applied: "Applied",
  }[card.status];
};

const Original = ({ id }: { id: string }) => {
  const [text, setText] = useState<string>();

  return (
    <details
      className="feed-original"
      onToggle={(event) => {
        if (event.currentTarget.open && text === undefined) {
          void feedOriginal(PAGE, id).then(setText, () =>
            setText("Couldn’t load the original. Refresh to try again."),
          );
        }
      }}
    >
      <summary>Original payload</summary>
      <pre>{text ?? "Loading…"}</pre>
    </details>
  );
};

const Review = ({ card, data, now }: { card: FeedCard; data: Data; now: number }) => {
  const { id, version, source, status } = card;
  const [draft, changeDraft] = useState(card.draft);
  const [args, editArgs] = useState(card.args);
  const [confirm, preview] = useState(false);

  const {
    open: snoozeOpen,
    setOpen: setSnooze,
    rootRef: snoozeRef,
    mounted: snoozeMounted,
    menu: snoozeMenu,
  } = usePopover();

  const pending = data.busy === id;
  const dirty = draft !== card.draft || args !== card.args;
  const action = source?.action;
  const destination = source === undefined ? card.app : actionServer(source);
  const disabled = !!data.busy;
  const open = status === "open" && card.until <= now;
  const expired = card.at + 7 * 86_400_000 <= now;
  const parsed = objectArgs(args);
  const invalid = Option.isNone(parsed) || !draft.trim() || args.length > 16_000;
  const saved = payload(card);
  const watch = card.kind === "watch";
  const thread = card.session ?? (card.kind === "task" ? card.target : undefined);

  const send = (op: FeedRequest["action"]) => {
    if (op === "apply") {
      void data.send({ id, version, action: op, destination });
    } else {
      void data.send({ id, version, action: op });
    }
  };

  const snooze = (until: number) => {
    setSnooze(false);
    void data.send({ action: "later", id, version, until });
  };

  return (
    <article
      className="feed-card"
      id={"feed-" + id}
      data-state={status}
      data-kind={card.kind}
      data-app={card.app}
    >
      <header className="feed-card-head">
        <AppMark server={card.app} />
        <h3 className="feed-card-title">{card.title}</h3>
        <div className="feed-card-meta">
          <time
            className="feed-time"
            dateTime={new Date(card.at).toISOString()}
            title={date(card.at)}
          >
            {stamp(card.at, now)}
          </time>
          <Link
            className="feed-run"
            to="/automations"
            search={{ id: card.rule, run: card.run }}
            title="Open run history"
          >
            Run ↗
          </Link>
        </div>
      </header>
      <div className="feed-card-body">
        <FeedBlocks
          blocks={card.blocks}
          draft={
            watch
              ? {
                  value: draft,
                  editable: open,
                  field: action?.field,
                  onChange: (text) => {
                    changeDraft(text);
                    preview(false);
                  },
                }
              : undefined
          }
        />
        {open && watch && expired ? (
          <p className="feed-alert" role="alert">
            Approval expired. Open the run above and choose Run now to refresh this card.
          </p>
        ) : null}
        {open && watch && invalid && !confirm ? (
          <p className="feed-alert" role="alert">
            Provide a nonempty draft and valid JSON object.
          </p>
        ) : null}
        {open && confirm && action && !dirty && !expired && saved !== undefined ? (
          <section className="feed-confirm" aria-label="Confirm changes">
            <strong>
              Confirm {destination} · {action.tool}
            </strong>
            <dl>
              {Object.entries(saved).map(([key, value]) => (
                <div key={key}>
                  <dt>{labelOf(key)}</dt>
                  <dd>
                    {Predicate.isString(value) && value.trim() ? value : JSON.stringify(value)}
                  </dd>
                </div>
              ))}
            </dl>
            <details>
              <summary>Exact request</summary>
              <pre>{JSON.stringify(saved, null, 2)}</pre>
            </details>
            <p>
              This sends the values above to the connected app. Raiden will check the original again
              first.
            </p>
            <div className="feed-confirm-actions">
              <button
                type="button"
                className="feed-button feed-primary"
                disabled={disabled || expired}
                onClick={() => send("apply")}
              >
                {pending ? "Checking and applying…" : "Confirm and apply"}
              </button>
              <button
                type="button"
                className="feed-button"
                disabled={disabled}
                onClick={() => preview(false)}
              >
                Back
              </button>
            </div>
          </section>
        ) : null}
        {!open ? (
          <section className="feed-state" data-state={status}>
            <div className="feed-state-head">
              <span className="feed-state-pill" data-state={status}>
                {stateLabel(card)}
              </span>
              {status === "open" || status === "done" ? (
                <button
                  type="button"
                  className="feed-button"
                  disabled={disabled}
                  onClick={() => send("restore")}
                >
                  Restore
                </button>
              ) : null}
            </div>
            {card.result.trim() === "" ? null : <p className="feed-state-result">{card.result}</p>}
            {status === "unknown" && action !== undefined && source !== undefined ? (
              <div className="feed-reconcile">
                <p>
                  Check {destination} · {action.tool} against the saved request. Recording the
                  result unlocks future approvals and sends nothing.
                </p>
                <div className="feed-confirm-actions">
                  <button
                    type="button"
                    className="feed-button feed-primary"
                    disabled={disabled}
                    onClick={() =>
                      void data.send({
                        action: "resolve",
                        id,
                        version,
                        destination,
                        delivered: true,
                      })
                    }
                  >
                    I verified delivery
                  </button>
                  <button
                    type="button"
                    className="feed-button"
                    disabled={disabled}
                    onClick={() =>
                      void data.send({
                        action: "resolve",
                        id,
                        version,
                        destination,
                        delivered: false,
                      })
                    }
                  >
                    I verified it wasn’t sent
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
      {watch ? (
        <details className="feed-details">
          <summary>Details</summary>
          <div className="feed-details-body">
            {source === undefined ? null : (
              <p className="feed-details-read">
                <AppMark server={source.server} />
                <span>
                  {appName(source.server)} · {labelOf(source.read)}
                </span>
                {action === undefined ? null : (
                  <>
                    <Icon name="arrowRight" size={12} />
                    <span>
                      {destination} · {labelOf(action.tool)}
                    </span>
                  </>
                )}
              </p>
            )}
            <Original id={id} />
            {action === undefined ? null : (
              <label className="feed-args">
                <span>Action arguments</span>
                {open ? (
                  <textarea
                    aria-label="Action arguments"
                    rows={Math.min(7, Math.max(2, args.split("\n").length))}
                    spellCheck={false}
                    value={args}
                    maxLength={16_000}
                    onChange={(event) => {
                      editArgs(event.target.value);
                      preview(false);
                    }}
                  />
                ) : (
                  <pre>{args}</pre>
                )}
              </label>
            )}
          </div>
        </details>
      ) : null}
      {open && !confirm ? (
        <footer className="feed-card-foot">
          <div className="feed-primary-wrap">
            {watch && dirty ? (
              <>
                <button
                  type="button"
                  className="feed-button feed-primary"
                  disabled={disabled || invalid}
                  onClick={() => void data.send({ id, version, action: "save", draft, args })}
                >
                  {pending ? "Saving…" : "Save draft"}
                </button>
                <button
                  type="button"
                  className="feed-button feed-ghost"
                  disabled={disabled}
                  onClick={() => {
                    changeDraft(card.draft);
                    editArgs(card.args);
                    preview(false);
                  }}
                >
                  Discard
                </button>
              </>
            ) : watch && action !== undefined ? (
              <button
                type="button"
                className="feed-button feed-primary"
                disabled={disabled || expired || invalid || saved === undefined}
                onClick={() => preview(true)}
              >
                {card.cta ?? "Apply changes"}
              </button>
            ) : card.kind === "task" && thread !== undefined ? (
              <Link
                className="feed-button feed-primary"
                to="/s/$sessionId"
                params={{ sessionId: thread }}
              >
                {card.cta ?? "Open Thread"}
              </Link>
            ) : (
              <button
                type="button"
                className="feed-button feed-primary"
                disabled={disabled}
                onClick={() => send("done")}
              >
                {card.cta ?? "Mark done"}
              </button>
            )}
          </div>
          <div className="feed-actions">
            <Link
              className="feed-icon-button pressable"
              to="/automations"
              search={{ id: card.rule, run: card.run }}
              aria-label="Open run"
              title="Open run"
            >
              <Icon name="bolt" size={14} />
            </Link>
            <Link
              className="feed-icon-button pressable"
              to="/s/$sessionId"
              params={{ sessionId: card.target }}
              aria-label="Open source chat"
              title="Open source chat"
            >
              <Icon name="chat" size={14} />
            </Link>
            <div className="feed-menu-wrap" ref={snoozeRef}>
              <button
                type="button"
                className="feed-icon-button pressable"
                aria-label="Snooze"
                title="Snooze"
                aria-haspopup="menu"
                aria-expanded={snoozeOpen}
                disabled={disabled}
                onClick={() => setSnooze(!snoozeOpen)}
              >
                <Icon name="defer" size={14} />
              </button>
              {snoozeMounted ? (
                <div className="feed-menu" role="menu" {...snoozeMenu}>
                  {SNOOZE_DURATIONS.map(({ hours, label }) => (
                    <button
                      key={hours}
                      type="button"
                      role="menuitem"
                      disabled={disabled}
                      onClick={() => snooze(Date.now() + hours * 3_600_000)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="feed-icon-button pressable"
              aria-label="Mark done"
              title="Mark done"
              disabled={disabled}
              onClick={() => send("done")}
            >
              <Icon name="check" size={14} />
            </button>
            <span className="feed-actions-sep" aria-hidden="true" />
            {(["useful", "noise"] as const).map((v) => (
              <button
                key={v}
                type="button"
                className="feed-icon-button pressable"
                aria-label={v === "useful" ? "Useful" : "Noise"}
                title={v === "useful" ? "Useful" : "Noise"}
                aria-pressed={card.rating === v}
                disabled={disabled || dirty}
                onClick={() => send(v)}
              >
                <Icon name={v === "useful" ? "arrowUp" : "arrowDown"} size={14} />
              </button>
            ))}
          </div>
        </footer>
      ) : null}
    </article>
  );
};

const SuggestionCard = ({ suggestion, data }: { suggestion: Suggestion; data: Data }) => (
  <article className="feed-card" id={"feed-" + suggestion.id} data-app="raiden" data-kind="watch">
    <header className="feed-card-head">
      <AppMark server="raiden" />
      <h3 className="feed-card-title">You’ve asked for the same work {suggestion.times} times</h3>
      <span className="feed-time">Suggestion</span>
    </header>
    <div className="feed-card-body">
      <p className="feed-suggestion-text">{suggestion.prompt}</p>
      <p className="feed-suggestion-note">Review the schedule, model and gate before saving.</p>
    </div>
    <footer className="feed-card-foot">
      <div className="feed-primary-wrap">
        <Link
          className="feed-button feed-primary"
          to="/automations"
          search={{ suggestion: suggestion.id, target: suggestion.target }}
        >
          Create automation
        </Link>
        <button
          type="button"
          className="feed-button feed-ghost"
          disabled={!!data.busy}
          onClick={() => void data.send({ id: suggestion.id, version: 0, action: "dismiss" })}
        >
          Dismiss
        </button>
      </div>
    </footer>
  </article>
);

export const ready = (v: FeedView | undefined, now: number) =>
  v?.cards.filter((c) => c.status === "open" && c.until <= now).length ?? 0;

export const ProactiveFeed = ({
  data,
  item,
  now,
}: {
  data: Data;
  item: string | undefined;
  now: number;
}) => {
  const { view } = data;
  const [selected, select] = useState(item);
  const [all, expand] = useState(false);
  const [section, setSection] = useState<"history" | "later" | "open" | undefined>();
  const [kind, setKind] = useState<FeedKind | "all">("all");
  const root = useRef<HTMLDivElement>(null);
  const count = ready(view, now);
  const cards = view?.cards ?? [];
  const later = cards.filter((c) => c.status === "open" && c.until > now);
  const past = cards.filter((c) => c.status !== "open");

  const current = cards
    .filter((c) => c.status === "open" && c.until <= now)
    .toSorted((a, b) => b.until - a.until);

  const target = cards.find((c) => c.id === item);
  const targetId = target?.id;
  const history = section ? section === "history" : !!target && target.status !== "open";
  const snoozed = section ? section === "later" : target?.status === "open" && target.until > now;
  const base = history ? past : snoozed ? later : current;
  const available = KIND_ORDER.filter((k) => base.some((c) => c.kind === k));
  const activeKind = kind !== "all" && available.includes(kind) ? kind : "all";
  const filtered = activeKind === "all" ? base : base.filter((c) => c.kind === activeKind);
  const suggestions = history || snoozed || activeKind !== "all" ? [] : (view?.suggestions ?? []);

  const links = [
    ...filtered.map((c) => ({ id: c.id, title: c.title, app: c.app })),
    ...suggestions.map((s) => ({
      id: s.id,
      title: "You’ve asked for the same work " + s.times + " times",
      app: "raiden",
    })),
  ];

  const first = links.find((row) => row.id === selected)?.id ?? links[0]?.id;

  const go = (id: string) => {
    select(id);
    document.getElementById("feed-" + id)?.scrollIntoView({ block: "start", behavior: "instant" });
  };

  const chooseSection = (next: "later" | "history" | "open") => {
    setSection(next);
    setKind("all");
  };

  useEffect(() => {
    if (!targetId) {
      return;
    }

    const frame = requestAnimationFrame(() => go(targetId));

    return () => cancelAnimationFrame(frame);
  }, [targetId]);

  useEffect(() => {
    const container = root.current;

    if (!container) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            select(entry.target.id.slice(5));
          }
        }
      },
      { root: container.closest(".desk"), rootMargin: "0px 0px -73% 0px" },
    );

    for (const el of container.querySelectorAll("article")) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [view, count, snoozed, history, activeKind]);

  const hour = new Date(now).getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const subtitle =
    view === undefined
      ? "Loading your feed…"
      : count === 0
        ? "All caught up."
        : count + (count === 1 ? " item" : " items") + " ready for your review.";

  const empty = view !== undefined && links.length === 0;

  return (
    <div className="feed" ref={root}>
      <aside className="feed-rail">
        <h2>{greeting}</h2>
        <p className="feed-subtitle">{subtitle}</p>
        {available.length > 1 ? (
          <div className="feed-filters" role="group" aria-label="Filter by kind">
            <button
              type="button"
              aria-pressed={activeKind === "all"}
              onClick={() => setKind("all")}
            >
              All
            </button>
            {available.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={activeKind === k}
                onClick={() => setKind(k)}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        ) : null}
        <nav className="feed-nav" aria-label="Feed items" data-expanded={all}>
          {links.slice(0, all ? links.length : 6).map((row) => (
            <button
              key={row.id}
              type="button"
              className="feed-nav-row pressable"
              aria-current={first === row.id}
              onClick={() => go(row.id)}
            >
              <AppMark server={row.app} />
              <span>{row.title}</span>
            </button>
          ))}
        </nav>
        <footer className="feed-rail-foot">
          {links.length > 2 ? (
            <button
              type="button"
              className={links.length <= 6 ? "feed-more feed-more-mobile" : "feed-more"}
              onClick={() => expand(!all)}
            >
              {all ? "Show less" : "Show all " + links.length}
            </button>
          ) : null}
          {later.length > 0 || snoozed ? (
            <button
              type="button"
              aria-pressed={snoozed}
              onClick={() => chooseSection(snoozed ? "open" : "later")}
            >
              Later
              <span className="feed-count">{later.length}</span>
            </button>
          ) : null}
          {past.length > 0 || history ? (
            <button
              type="button"
              aria-pressed={history}
              onClick={() => chooseSection(history ? "open" : "history")}
            >
              History
              <span className="feed-count">{past.length}</span>
            </button>
          ) : null}
          {empty ? null : (
            <Link className="feed-new-watch" to="/automations" search={{ suggestion: "watch" }}>
              <Icon name="plus" size={13} />
              New watch
            </Link>
          )}
        </footer>
        {item !== undefined && view !== undefined && target === undefined ? (
          <p role="alert" className="feed-rail-alert">
            This item is no longer in the recent feed. Check its automation history.
          </p>
        ) : null}
        <p role="status" className="feed-status-note">
          {data.notice}
        </p>
        {data.error ? (
          <p role="alert" className="feed-rail-alert">
            {data.error}{" "}
            <button type="button" className="feed-retry" onClick={data.retry}>
              Retry
            </button>
          </p>
        ) : null}
      </aside>
      <div className="feed-stream">
        {filtered.map((c) => (
          <Review key={c.id + "-" + c.version} card={c} data={data} now={now} />
        ))}
        {suggestions.map((s) => (
          <SuggestionCard key={s.id} suggestion={s} data={data} />
        ))}
        {empty ? (
          <div className="feed-empty">
            <Icon name="inbox" size={24} />
            <h3>
              {history
                ? "No past reviews"
                : snoozed
                  ? "Nothing snoozed"
                  : "Nothing waiting for review"}
            </h3>
            <p>
              Watch a connected app to prepare drafts when the source changes. You decide what to
              send.
            </p>
            <Link className="feed-empty-link" to="/automations" search={{ suggestion: "watch" }}>
              Set up a watch →
            </Link>
          </div>
        ) : null}
      </div>
    </div>
  );
};
