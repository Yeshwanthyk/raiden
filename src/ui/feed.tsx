import { Link } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { useEffect, useRef, useState } from "react";
import { feedOriginal, feedView, reviewFeed } from "../protocol/client.ts";
import { actionServer, payload, objectArgs } from "../protocol/feed.ts";
import type { FeedCard, FeedRequest, FeedView } from "../protocol/feed.ts";
import { PAGE, SNOOZE_DURATIONS, useSessions } from "./sessions.tsx";
import { Icon } from "./icon.tsx";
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

const date = (at: number) =>
  new Date(at).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

const Original = ({ id }: { id: string }) => {
  const [text, set] = useState<string>();

  return (
    <details
      className="pulse-source"
      onToggle={(e) => {
        if (e.currentTarget.open && !text) {
          void feedOriginal(PAGE, id).then(set, () =>
            set("Couldn’t load the original. Refresh to try again."),
          );
        }
      }}
    >
      <summary>Original</summary>
      <pre>{text ?? "Loading…"}</pre>
    </details>
  );
};

const Review = ({ card, data, now }: { card: FeedCard; data: Data; now: number }) => {
  const { id, version, source, status } = card;
  const [draft, change] = useState(card.draft);
  const [args, edit] = useState(card.args);
  const [confirm, preview] = useState(false);
  const [later, showLater] = useState(false);
  const pending = data.busy === id;
  const dirty = draft !== card.draft || args !== card.args;
  const action = source.action;
  const destination = actionServer(source);
  const disabled = !!data.busy;

  const send = (op: FeedRequest["action"]) =>
    void data.send({ action: op, id, version, ...(op === "apply" && { destination }) });

  const open = status === "open" && card.until <= now;
  const saved = payload(card);
  const snooze = (until: number) => void data.send({ action: "later", id, version, until });
  const parsed = objectArgs(args);
  const invalid = Option.isNone(parsed) || !draft.trim() || args.length > 16_000;
  const expired = card.at + 7 * 86_400_000 <= now;

  return (
    <article className="pulse-card" id={"feed-" + id} data-state={status}>
      <header>
        <AppMark server={source.server} />
        <strong>{card.title}</strong>
        {open ? (
          <div className="pulse-rate">
            {(["useful", "noise"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-label={v === "useful" ? "Useful" : "Noise"}
                title={v}
                aria-pressed={card.rating === v}
                disabled={disabled || dirty}
                onClick={() => send(v)}
              >
                <Icon name={v === "useful" ? "arrowUp" : "arrowDown"} size={14} />
              </button>
            ))}
          </div>
        ) : null}
      </header>
      <div className="pulse-meta">
        <span title={source.server + " · " + source.read}>
          {appName(source.server)} · {labelOf(source.read)}
        </span>
        <Link to="/automations" search={{ id: card.rule, run: card.run }}>
          Run {date(card.at)} ↗
        </Link>
      </div>
      <Original id={id} />
      {open ? (
        <div className="pulse-draft">
          {action ? (
            <>
              <strong title={action.tool}>
                {destination} · {labelOf(action.tool)}
              </strong>
              {Option.isSome(parsed)
                ? Object.entries(parsed.value).map(([key, value]) =>
                    Predicate.isString(value) && key !== action.field ? (
                      <label key={key} className="pulse-field">
                        {key}
                        <input
                          value={value}
                          onChange={(event) => {
                            edit(JSON.stringify({ ...parsed.value, [key]: event.target.value }));
                            preview(false);
                          }}
                        />
                      </label>
                    ) : null,
                  )
                : null}
              {expired ? (
                <p role="alert">
                  Approval expired. Open the run above and choose Run now to refresh this card.
                </p>
              ) : null}
            </>
          ) : null}
          <label>
            {action?.field ? "Draft" : "Review notes"}
            <textarea
              rows={Math.min(
                15,
                Math.max(5, Math.ceil(draft.length / 62) + draft.split("\n").length),
              )}
              aria-label={action?.field ? "Draft · " + action.field : "Review notes"}
              value={draft}
              maxLength={8000}
              onChange={(e) => {
                change(e.target.value);
                preview(false);
              }}
            />
          </label>
          {action ? (
            <details>
              <summary>MCP details</summary>
              <label>
                {action.field ? "Other arguments" : "Arguments to apply"}
                <textarea
                  aria-label="Action arguments"
                  rows={Math.min(7, Math.max(2, args.split("\n").length))}
                  spellCheck={false}
                  value={args}
                  maxLength={16_000}
                  onChange={(e) => {
                    edit(e.target.value);
                    preview(false);
                  }}
                />
              </label>
            </details>
          ) : null}
          {invalid ? <p role="alert">Provide a nonempty draft and valid JSON object.</p> : null}
          {confirm && action && !dirty ? (
            <div className="pulse-confirm">
              <strong>
                Confirm {destination} · {action.tool}
              </strong>
              <dl>
                {Object.entries(saved ?? {}).map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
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
                This sends the values above to the connected app. Raiden will check the original
                again first.
              </p>
              <button type="button" disabled={disabled} onClick={() => send("apply")}>
                {pending ? "Checking and applying…" : "Confirm and apply"}
              </button>
              <button type="button" disabled={disabled} onClick={() => preview(false)}>
                Back
              </button>
            </div>
          ) : null}
          <footer>
            {dirty ? (
              <>
                <button
                  type="button"
                  disabled={disabled || invalid}
                  onClick={() => void data.send({ id, version, action: "save", draft, args })}
                >
                  {pending ? "Saving…" : "Save draft"}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    change(card.draft);
                    edit(card.args);
                  }}
                >
                  Discard edits
                </button>
              </>
            ) : (
              <>
                {action && !confirm && !expired ? (
                  <button type="button" disabled={disabled} onClick={() => preview(true)}>
                    Review changes
                  </button>
                ) : null}
                {!confirm ? (
                  <>
                    <Link
                      to="/s/$sessionId"
                      params={{ sessionId: card.target }}
                      title="Open source chat"
                    >
                      <Icon name="chat" size={14} /> Chat
                    </Link>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => showLater(!later)}
                      aria-expanded={later}
                    >
                      Later
                    </button>
                    <button type="button" disabled={disabled} onClick={() => send("done")}>
                      <Icon name="check" size={14} /> Done
                    </button>
                  </>
                ) : null}
              </>
            )}
          </footer>
          {later && !dirty && !confirm ? (
            <footer>
              {SNOOZE_DURATIONS.map(({ hours, label }) => (
                <button
                  key={hours}
                  type="button"
                  disabled={disabled}
                  onClick={() => snooze(Date.now() + hours * 3_600_000)}
                >
                  {label}
                </button>
              ))}
            </footer>
          ) : null}
        </div>
      ) : (
        <div className="pulse-draft">
          <strong>
            {status === "open"
              ? "Snoozed until " + date(card.until)
              : {
                  stale: "Out of date",
                  unknown: "Delivery unconfirmed",
                  done: "Reviewed",
                  applied: "Applied",
                }[status]}
          </strong>
          <p>{card.result}</p>
          <details>
            <summary>Saved draft</summary>
            <pre>{card.draft}</pre>
            {action ? <pre>{JSON.stringify(saved, null, 2)}</pre> : null}
          </details>
          {status === "unknown" && action ? (
            <details>
              <summary>Record delivery status</summary>
              <p>
                Check {destination} · {action.tool} against the saved request. Recording the result
                unlocks future approvals and sends nothing.
              </p>
              <footer>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    void data.send({ action: "resolve", id, version, destination, delivered: true })
                  }
                >
                  I verified delivery
                </button>
                <button
                  type="button"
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
              </footer>
            </details>
          ) : null}
          {status === "open" || status === "done" ? (
            <button disabled={disabled} type="button" onClick={() => send("restore")}>
              Restore
            </button>
          ) : null}
        </div>
      )}
    </article>
  );
};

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
  const [section, setSection] = useState<"history" | "later" | "open">();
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
  const list = history ? past : snoozed ? later : current;
  const suggestions = history || snoozed ? [] : (view?.suggestions ?? []);

  const links = [
    ...list.map((c) => ({ id: c.id, title: c.title, app: c.source.server })),
    ...suggestions.map((s) => ({
      id: s.id,
      title: "You’ve asked for the same work " + s.times + " times",
      app: "Raiden",
    })),
  ];

  const first = links.find((row) => row.id === selected)?.id ?? links[0]?.id;

  const go = (id: string) => {
    select(id);
    document.getElementById("feed-" + id)?.scrollIntoView({ block: "start", behavior: "instant" });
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
  }, [view, count, snoozed, history]);
  const hour = new Date(now).getHours();

  return (
    <div className="pulse" ref={root}>
      <aside>
        <h2>Good {hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}</h2>
        <p>
          {view
            ? count === 0
              ? "No items are ready for review."
              : count === 1
                ? "One item is ready for review."
                : count + " items are ready for review."
            : "Loading your feed…"}
        </p>
        <nav aria-label="Feed items" data-expanded={all}>
          {links.slice(0, all ? links.length : 6).map((row) => (
            <button
              key={row.id}
              type="button"
              aria-current={first === row.id}
              onClick={() => go(row.id)}
            >
              <AppMark server={row.app} />
              {row.title}
            </button>
          ))}
        </nav>
        <footer>
          {links.length > 2 ? (
            <button
              type="button"
              className={links.length <= 6 ? "pulse-more-mobile" : undefined}
              onClick={() => expand(!all)}
            >
              {all ? "Show less" : "Show all " + links.length}
            </button>
          ) : null}
          {later.length || snoozed ? (
            <button
              type="button"
              onClick={() => {
                setSection(snoozed ? "open" : "later");
              }}
            >
              {snoozed ? "Back to feed" : later.length + " later"}
            </button>
          ) : null}
          {past.length || history ? (
            <button
              type="button"
              onClick={() => {
                setSection(history ? "open" : "history");
              }}
            >
              {history ? "Back to feed" : "History"}
            </button>
          ) : null}
          <Link to="/automations" search={{ suggestion: "watch" }}>
            <Icon name="plus" size={13} /> New watch
          </Link>
        </footer>
        {item && view && !target ? (
          <p role="alert">
            This item is no longer in the recent feed. Check its automation history.
          </p>
        ) : null}
        <p role="status">{data.notice}</p>
        {data.error ? (
          <p role="alert">
            {data.error}{" "}
            <button type="button" onClick={data.retry}>
              Retry
            </button>
          </p>
        ) : null}
      </aside>
      <div className="pulse-stream">
        {list.map((c) => (
          <Review key={c.id + "-" + c.version} card={c} data={data} now={now} />
        ))}
        {suggestions.map((s) => (
          <article className="pulse-card" key={s.id} id={"feed-" + s.id}>
            <header>
              <AppMark server="Raiden" />
              <strong>You’ve asked for the same work {s.times} times</strong>
            </header>
            <div className="pulse-draft">
              <p>{s.prompt}</p>
              <p>Review the schedule, model and gate before saving.</p>
              <footer>
                <Link to="/automations" search={{ suggestion: s.id, target: s.target }}>
                  Create automation
                </Link>
                <button
                  type="button"
                  disabled={!!data.busy}
                  onClick={() => void data.send({ id: s.id, version: 0, action: "dismiss" })}
                >
                  Dismiss
                </button>
              </footer>
            </div>
          </article>
        ))}
        {!links.length && view ? (
          <div className="pulse-empty">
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
            <Link to="/automations" search={{ suggestion: "watch" }}>
              Set up a watch →
            </Link>
          </div>
        ) : null}
      </div>
    </div>
  );
};
