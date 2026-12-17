import { Link } from "@tanstack/react-router";
import { Predicate } from "effect";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import type { Tile } from "../files/media.ts";
import type { Endpoint } from "../protocol/client.ts";
import { attachToPr, fileUrl, prAction, pullRequests } from "../protocol/client.ts";
import type { Row } from "../protocol/home.ts";
import { displayName } from "../protocol/list.ts";
import { PrEntry } from "../protocol/session.ts";
import type { PrAnswer, PrList, PrStatus } from "../protocol/session.ts";
import { Icon } from "./icon.tsx";
import {
  Checks,
  ChecksDot,
  checksLine,
  Comments,
  Description,
  Files,
  People,
  Person,
  ROLLUP,
  Section,
  sinceOf,
  Threads,
  Timeline,
} from "./pr-parts.tsx";
import { quoteThreads } from "./review-quote.ts";

type LoadedPrs =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "loaded"; readonly list: PrList };

const known = new Map<string, PrStatus>();

const listeners = new Set<() => void>();

const remember = (session: string, pr: PrStatus | null) => {
  if (pr === null) {
    known.delete(session);
  } else {
    known.set(session, pr);
  }

  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const useKnownPr = (session: string) => {
  const read = () => known.get(session);

  return useSyncExternalStore(subscribe, read, read);
};

export const usePr = (endpoint: Endpoint, moment: string | undefined) => {
  const [loaded, setLoaded] = useState<LoadedPrs>({ state: "loading" });

  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (moment === undefined) {
      return;
    }

    let current = true;

    void (async () => {
      try {
        const list = await pullRequests(endpoint);

        if (current) {
          const latest = list.entries.find(({ number }) => number === list.latest);

          remember(endpoint.session, PrEntry.guards.available(latest) ? latest.pr : null);
          setLoaded({ state: "loaded", list });
        }
      } catch (error) {
        if (current) {
          setLoaded({ state: "failed", detail: String(error) });
        }
      }
    })();

    return () => {
      current = false;
    };
  }, [endpoint, moment, tick]);

  const list = loaded.state === "loaded" ? loaded.list : undefined;
  const latest = list?.entries.find(({ number }) => number === list.latest);
  const pr = PrEntry.guards.available(latest) ? latest.pr : undefined;

  return {
    loaded,
    pr,
    count: list?.entries.length ?? 0,
    refresh: () => setTick((value) => value + 1),
  };
};

const WORD: Record<PrStatus["state"], string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

type PrTab = "summary" | "timeline" | "files";

const TABS = [
  ["summary", "Summary"],
  ["timeline", "Timeline"],
  ["files", "Files"],
] as const;

const blockOf = (pr: PrStatus) => {
  if (pr.state === "merged" || pr.state === "closed") {
    return undefined;
  }

  if (pr.mergeable === "conflicting") {
    return "This branch has conflicts with the base branch.";
  }

  return pr.reviewDecision === "changes_requested" ? "A reviewer requested changes." : undefined;
};

const PrHead = ({
  pr,
  now,
  busy,
  onRefresh,
}: {
  pr: PrStatus;
  now: number;
  busy: boolean;
  onRefresh: () => void;
}) => (
  <header className="pr-header">
    <div className="pr-title-row">
      <span className="pr-badge" data-pr={pr.state}>
        <Icon name={pr.state === "merged" ? "check" : "branch"} size={11} />
        {WORD[pr.state]}
      </span>
      <span className="pr-number quiet tabular">#{pr.number}</span>
      <div className="pr-head-actions">
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Refresh"
          title="Refresh"
          onClick={onRefresh}
          disabled={busy}
        >
          <Icon name="refresh" size={14} />
        </button>
        <a
          className="icon-button pressable"
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          aria-label="Open on GitHub"
          title="Open on GitHub"
        >
          <Icon name="external" size={14} />
        </a>
      </div>
    </div>
    <h2 className="pr-title">{pr.title}</h2>
    <div className="pr-meta quiet">
      <Person person={pr.author} />
      <span aria-hidden="true">·</span>
      <span>updated {sinceOf(pr.updatedAt, now)}</span>
    </div>
    <div className="pr-meta quiet">
      <code className="pr-ref">{pr.base}</code>
      <span aria-label="from">←</span>
      <code className="pr-ref" title={`${pr.head} at ${pr.headSha}`}>
        {pr.head}
      </code>
      <span className="pr-size tabular">
        <span>
          {pr.files} {pr.files === 1 ? "file" : "files"}
        </span>
        <span className="stat-add">+{pr.additions}</span>
        <span className="stat-del">−{pr.deletions}</span>
      </span>
    </div>
  </header>
);

export const PrPill = ({ pr, onOpen }: { pr: PrStatus; onOpen: () => void }) => (
  <a
    className="pill pressable pr-pill"
    data-pr={pr.state}
    href={pr.url}
    target="_blank"
    rel="noreferrer"
    title={`${pr.title} · ${ROLLUP[pr.checksRollup]} · ⌘-click opens GitHub`}
    onClick={(event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey) {
        return;
      }

      event.preventDefault();
      onOpen();
    }}
  >
    <Icon name="branch" size={11} />
    <span className="tabular">#{pr.number}</span>
    <span className="pr-word">{WORD[pr.state]}</span>
    <ChecksDot rollup={pr.checksRollup} />
  </a>
);

const recentOf = (media: ReadonlyArray<Tile>) => {
  const seen = new Map<string, Tile>();

  for (const tile of media) {
    seen.delete(tile.file);
    seen.set(tile.file, tile);
  }

  return [...seen.values()].slice(-8).toReversed();
};

const Attach = ({
  endpoint,
  media,
  busy,
  onAttach,
}: {
  endpoint: Endpoint;
  media: ReadonlyArray<Tile>;
  busy: boolean;
  onAttach: (files: ReadonlyArray<string>) => void;
}) => {
  const recent = recentOf(media);

  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  return (
    <Section title="Screenshots and videos">
      {recent.length === 0 ? (
        <div className="quiet pr-empty">No screenshots or videos in this session yet.</div>
      ) : (
        <>
          <div className="pr-media">
            {recent.map((tile) => (
              <button
                key={tile.file}
                type="button"
                className="pr-media-tile pressable"
                aria-pressed={picked.has(tile.file)}
                title={tile.name}
                onClick={() =>
                  setPicked((before) => {
                    const next = new Set(before);

                    if (!next.delete(tile.file)) {
                      next.add(tile.file);
                    }

                    return next;
                  })
                }
              >
                {tile.kind === "video" ? (
                  <span className="pr-media-video">
                    <Icon name="video" size={16} />
                  </span>
                ) : (
                  <img src={fileUrl(endpoint, tile.file)} alt={tile.name} loading="lazy" />
                )}
                {picked.has(tile.file) ? (
                  <span className="pr-media-check">
                    <Icon name="check" size={11} />
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="pr-row">
            <button
              type="button"
              className="button pressable"
              disabled={busy || picked.size === 0}
              onClick={() => {
                onAttach([...picked]);
                setPicked(new Set());
              }}
            >
              <Icon name="image" size={12} />
              <span>
                {picked.size === 0 ? "Pick media to attach" : `Attach ${picked.size} to PR comment`}
              </span>
            </button>
          </div>
        </>
      )}
    </Section>
  );
};

const EntryLabel = ({ entry }: { entry: PrEntry }) => (
  <>
    <span className="tabular">#{entry.number}</span>
    {PrEntry.guards.available(entry) ? (
      <>
        <span>{WORD[entry.pr.state]}</span>
        <ChecksDot rollup={entry.pr.checksRollup} />
      </>
    ) : (
      <span>Status unavailable</span>
    )}
  </>
);

const ChildPulls = ({ endpoint, row, tick }: { endpoint: Endpoint; row: Row; tick: number }) => {
  const source = useMemo(() => ({ ...endpoint, session: row.id }), [endpoint, row.id]);
  const { loaded } = usePr(source, `${row.rev}:${tick}`);

  if (loaded.state === "loaded" && loaded.list.entries.length === 0) {
    return null;
  }

  return (
    <div className="pr-workstream">
      <Link to="/s/$sessionId" params={{ sessionId: row.id }} className="pr-workstream-name">
        {displayName(row)}
      </Link>
      {loaded.state === "loading" ? <span className="quiet">Loading…</span> : null}
      {loaded.state === "failed" ? <span className="quiet">{loaded.detail}</span> : null}
      {loaded.state === "loaded"
        ? loaded.list.entries.map((entry) => (
            <a
              key={entry.number}
              className="pill pr-link-choice pressable"
              href={entry.url}
              target="_blank"
              rel="noreferrer"
              title={PrEntry.guards.available(entry) ? entry.pr.title : entry.detail}
            >
              <EntryLabel entry={entry} />
            </a>
          ))
        : null}
    </div>
  );
};

export const PrPanel = ({
  endpoint,
  loaded,
  media,
  now,
  crew,
  onRefresh,
  onSend,
}: {
  endpoint: Endpoint;
  loaded: LoadedPrs;
  media: ReadonlyArray<Tile>;
  now: number;
  crew: ReadonlyArray<Row>;
  onRefresh: () => void;
  onSend: (message: string) => Promise<void>;
}) => {
  const [selected, setSelected] = useState<number>();
  const [tick, setTick] = useState(0);
  const list = loaded.state === "loaded" ? loaded.list : undefined;
  const active = list?.entries.find(({ number }) => number === selected) ?? list?.entries[0];

  const refresh = () => {
    onRefresh();
    setTick((value) => value + 1);
  };

  const [removed, setRemoved] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [detail, setError] = useState<string>();
  const keys = useRef(new Map<string, string>());

  const change = async (action: "link" | "unlink", number: number) => {
    const name = `${action}:${number}`;
    const key = keys.current.get(name) ?? crypto.randomUUID();

    keys.current.set(name, key);
    setBusy(true);
    setError(undefined);

    try {
      await prAction(endpoint, { action, number }, key);
      keys.current.delete(name);
      setRemoved(action === "unlink" ? number : undefined);
      setSelected(action === "link" ? number : undefined);
      refresh();
    } catch (error) {
      if (Predicate.hasProperty(error, "status")) {
        keys.current.delete(name);
      }

      setError(String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pr-panel" aria-label="Pull requests">
      {crew.length > 0 || active !== undefined || loaded.state === "failed" ? (
        <div className="pr-workstreams" data-detail={PrEntry.guards.available(active) || undefined}>
          <div className="pr-workstream">
            <span className="pr-workstream-name">This session</span>
            <button type="button" className="button pressable" onClick={refresh}>
              <Icon name="refresh" size={12} /> Refresh
            </button>
            {list?.entries.map((entry) => (
              <button
                key={entry.number}
                type="button"
                className="pill pr-link-choice pressable"
                aria-pressed={entry.number === active?.number}
                title={PrEntry.guards.available(entry) ? entry.pr.title : entry.detail}
                onClick={() => setSelected(entry.number)}
              >
                <EntryLabel entry={entry} />
              </button>
            ))}
            {active === undefined ? null : (
              <button
                type="button"
                className="button pressable"
                disabled={busy}
                title="Remove this session’s link without changing the pull request on GitHub"
                onClick={() => void change("unlink", active.number)}
              >
                Unlink #{active.number}
              </button>
            )}
          </div>
          {crew.map((row) => (
            <ChildPulls key={row.id} endpoint={endpoint} row={row} tick={tick} />
          ))}
        </div>
      ) : null}
      {removed === undefined ? null : (
        <div className="notice pr-note" role="status">
          Unlinked #{removed} from this session.{" "}
          <button
            type="button"
            className="button pressable"
            disabled={busy}
            onClick={() => void change("link", removed)}
          >
            Undo
          </button>
        </div>
      )}
      {detail === undefined ? null : (
        <div className="notice pr-note" data-tone="error" role="alert">
          {detail}
        </div>
      )}
      {PrEntry.guards.available(active) ? (
        <PrDetail
          key={active.number}
          endpoint={endpoint}
          pr={active.pr}
          actionable={active.number === list?.latest}
          media={media}
          now={now}
          onRefresh={refresh}
          onSend={onSend}
        />
      ) : (
        <div className="changes-empty quiet">
          {active === undefined ? (
            loaded.state === "failed" ? (
              loaded.detail
            ) : loaded.state === "loading" ? (
              "Loading…"
            ) : (
              "No pull request linked in this session."
            )
          ) : (
            <>
              <a href={active.url} target="_blank" rel="noreferrer">
                #{active.number}
              </a>{" "}
              · {active.detail}{" "}
              <button type="button" className="button pressable" onClick={refresh}>
                Refresh
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
};

const PrDetail = ({
  endpoint,
  pr,
  actionable,
  media,
  now,
  onRefresh,
  onSend,
}: {
  endpoint: Endpoint;
  pr: PrStatus;
  actionable: boolean;
  media: ReadonlyArray<Tile>;
  now: number;
  onRefresh: () => void;
  onSend: (message: string) => Promise<void>;
}) => {
  const [busy, setBusy] = useState<string>();

  const [note, setNote] = useState<{ tone: "error" | "info"; text: string }>();

  const [tab, setTab] = useState<PrTab>("summary");

  const keys = useRef(new Map<string, string>());

  const run = (name: string, action: (key: string) => Promise<PrAnswer>) => {
    const key = keys.current.get(name) ?? crypto.randomUUID();

    keys.current.set(name, key);
    setBusy(name);
    setNote(undefined);
    void (async () => {
      try {
        const answer = await action(key);

        keys.current.delete(name);
        onRefresh();
        setNote(answer.note === undefined ? undefined : { tone: "info", text: answer.note });
      } catch (error) {
        if (Predicate.hasProperty(error, "status")) {
          keys.current.delete(name);
        }

        setNote({ tone: "error", text: String(error) });
      } finally {
        setBusy(undefined);
      }
    })();
  };

  const send = (name: string, message: string) => {
    setBusy(name);
    void onSend(message).finally(() => setBusy(undefined));
  };

  const blocked = blockOf(pr);

  return (
    <section className="pr-panel" aria-label="Pull request" data-pr={pr.state}>
      <div className="pr-scroll" data-scroll>
        <PrHead pr={pr} now={now} busy={busy !== undefined} onRefresh={onRefresh} />
        <div className="pr-tabs" role="tablist" aria-label="Pull request views">
          {TABS.map(([name, label]) =>
            !actionable && name === "files" ? null : (
              <button
                key={name}
                type="button"
                role="tab"
                className="tab"
                aria-selected={tab === name}
                onClick={() => setTab(name)}
              >
                <span>{label}</span>
                {name === "files" ? <span className="tab-count tabular">{pr.files}</span> : null}
              </button>
            ),
          )}
          <button
            type="button"
            className="pr-rollup"
            title={ROLLUP[pr.checksRollup]}
            onClick={() => setTab("summary")}
          >
            <ChecksDot rollup={pr.checksRollup} />
            <span className="tabular">{checksLine(pr)}</span>
          </button>
        </div>
        {note === undefined ? null : (
          <div className="notice pr-note" data-tone={note.tone}>
            {note.text}
          </div>
        )}
        {actionable && tab === "files" ? (
          <Files key={pr.headSha} endpoint={endpoint} onSend={onSend} />
        ) : null}
        {tab === "timeline" ? (
          <div className="pr-body">
            <Timeline pr={pr} now={now} />
          </div>
        ) : null}
        {tab === "summary" || (!actionable && tab === "files") ? (
          <div className="pr-body">
            {blocked === undefined ? null : (
              <div className="pr-blocked">
                <Icon name="alert" size={13} />
                <span>{blocked}</span>
              </div>
            )}
            <People pr={pr} />
            <Description pr={pr} />
            <Checks pr={pr} />
            <Threads
              pr={pr}
              busy={busy !== undefined}
              onSend={(threads) => send("threads", quoteThreads(pr, threads))}
            />
            <Comments pr={pr} now={now} />
            {actionable && (pr.state === "open" || pr.state === "draft") ? (
              <Attach
                endpoint={endpoint}
                media={media}
                busy={busy !== undefined}
                onAttach={(files) =>
                  run("attach", async (key) => attachToPr(endpoint, { files }, key))
                }
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
};
