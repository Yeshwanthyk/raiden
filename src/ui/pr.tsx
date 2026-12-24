import { Link } from "@tanstack/react-router";
import { Predicate } from "effect";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent, ReactNode } from "react";
import type { Tile } from "../files/media.ts";
import type { Endpoint } from "../protocol/client.ts";
import { attachToPr, fileUrl, prAction, pullRequests } from "../protocol/client.ts";
import type { Row } from "../protocol/home.ts";
import { displayName } from "../protocol/list.ts";
import { PrEntry } from "../protocol/session.ts";
import type { PrAnswer, PrStatus } from "../protocol/session.ts";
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
import { matchesPull, pullIndex } from "./pr-index.ts";
import type { LoadedPrs, Pull, PullSelection } from "./pr-index.ts";
import { quoteThreads } from "./review-quote.ts";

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

const loadPulls = async (
  endpoint: Endpoint,
  current: () => boolean,
  publish: (loaded: LoadedPrs) => void,
) => {
  try {
    const list = await pullRequests(endpoint);

    if (current()) {
      const latest = list.entries.find(({ number }) => number === list.latest);
      remember(endpoint.session, PrEntry.guards.available(latest) ? latest.pr : null);
      publish({ state: "loaded", list });
    }
  } catch (error) {
    if (current()) {
      publish({ state: "failed", detail: String(error) });
    }
  }
};

export const usePr = (endpoint: Endpoint, moment: string | undefined) => {
  const [loaded, setLoaded] = useState<LoadedPrs>({ state: "loading" });

  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (moment === undefined) {
      return;
    }

    let current = true;

    void loadPulls(endpoint, () => current, setLoaded);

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

const useCrewPulls = (endpoint: Endpoint, crew: ReadonlyArray<Row>, tick: number) => {
  const [results, setResults] = useState<ReadonlyMap<string, LoadedPrs>>(new Map());
  const requests = useRef(new Map<string, { rev: number; tick: number }>());

  useEffect(() => () => requests.current.clear(), []);

  useEffect(() => {
    const ids = new Set(crew.map((row) => row.id));

    for (const id of requests.current.keys()) {
      if (!ids.has(id)) {
        requests.current.delete(id);
      }
    }

    for (const { id, rev } of crew) {
      const previous = requests.current.get(id);

      if (previous?.rev === rev && previous.tick === tick) {
        continue;
      }

      const request = { rev, tick };
      requests.current.set(id, request);
      void loadPulls(
        { ...endpoint, session: id },
        () => requests.current.get(id) === request,
        (loaded) => setResults((before) => new Map(before).set(id, loaded)),
      );
    }
  }, [endpoint, crew, tick]);

  return results;
};

const Source = ({ row }: { row: Row }) => (
  <Link
    to="/s/$sessionId"
    params={{ sessionId: row.id }}
    className="pr-source"
    title={displayName(row)}
  >
    <Icon name="thread" size={12} />
    <span>{displayName(row)}</span>
  </Link>
);

const PullRow = ({
  pull,
  choose,
  unlink,
}: {
  pull: Pull;
  choose: () => void;
  unlink: ReactNode;
}) => {
  const { entry, local, sources } = pull;
  const pr = PrEntry.guards.available(entry) ? entry.pr : undefined;
  const finished = pr?.state === "merged" || pr?.state === "closed";

  const label = [local ? "This session" : "", ...sources.map(displayName)]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="pr-item">
      <button
        type="button"
        className="pr-pick"
        onClick={choose}
        title={finished ? `${pr.title} · ${label}` : undefined}
        aria-label={`#${entry.number} ${pr?.title ?? ""} · ${pr ? WORD[pr.state] : "Status unavailable"} · ${label}`}
      >
        <span className="pr-item-title">{pr?.title || "Pull request"}</span>
        <span className="pr-item-state" data-pr={pr?.state}>
          {pr && !finished ? <ChecksDot rollup={pr.checksRollup} /> : null}
          {pr ? WORD[pr.state] : "Unavailable"}
        </span>
      </button>
      <div className="pr-sources">
        <a
          className="tabular"
          href={entry.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open #${entry.number} on GitHub`}
        >
          #{entry.number} <Icon name="external" size={11} />
        </a>
        {!finished && local ? <span>This session</span> : null}
        {finished ? null : sources.map((row) => <Source key={row.id} row={row} />)}
        {local && !finished ? unlink : null}
      </div>
    </div>
  );
};

export const PrPanel = ({
  endpoint,
  loaded,
  media,
  now,
  crew,
  selected,
  onSelect,
  onRefresh,
  onSend,
}: {
  endpoint: Endpoint;
  loaded: LoadedPrs;
  media: ReadonlyArray<Tile>;
  now: number;
  crew: ReadonlyArray<Row>;
  selected: PullSelection | undefined;
  onSelect: (selection: PullSelection | undefined) => void;
  onRefresh: () => void;
  onSend: (session: string, message: string) => Promise<void>;
}) => {
  const [tick, setTick] = useState(0);

  const results = useCrewPulls(endpoint, crew, tick);
  const index = useMemo(() => pullIndex(loaded, crew, results), [loaded, crew, results]);
  const [removed, setRemoved] = useState<PrEntry>();

  const single =
    crew.length === 0 && index.count === 1 && index.history.length === 0 && removed === undefined;

  const session = selected?.session ?? endpoint.session;
  const local = session === endpoint.session;
  const source = local ? undefined : crew.find((row) => row.id === session);
  const owner = local ? loaded : source && results.get(session);
  const entries = owner?.state === "loaded" ? owner.list.entries : [];

  const active =
    single && local ? entries[0] : entries.find((entry) => entry.number === selected?.number);

  const target = useMemo(() => ({ ...endpoint, session }), [session, endpoint]);

  const refresh = () => {
    onRefresh();
    setTick((value) => value + 1);
  };

  const [busy, setBusy] = useState(false);
  const [detail, setError] = useState<string>();
  const keys = useRef(new Map<string, string>());

  const change = async (action: "link" | "unlink", entry: PrEntry) => {
    const { number } = entry;
    const name = `${action}:${number}`;
    const key = keys.current.get(name) ?? crypto.randomUUID();

    keys.current.set(name, key);
    setBusy(true);
    setError(undefined);

    try {
      await prAction(endpoint, { action, number }, key);
      keys.current.delete(name);
      setRemoved(action === "unlink" ? entry : undefined);
      onSelect(action === "link" ? { session: endpoint.session, number } : undefined);
      onRefresh();
    } catch (error) {
      if (Predicate.hasProperty(error, "status")) {
        keys.current.delete(name);
      }

      setError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const unlink = (entry: PrEntry) => (
    <button
      type="button"
      className="pr-unlink pressable"
      disabled={busy}
      title="Remove this session’s link without changing the pull request on GitHub"
      aria-label={`Unlink #${entry.number}`}
      onClick={() => void change("unlink", entry)}
    >
      Unlink{active ? ` #${entry.number}` : ""}
    </button>
  );

  return (
    <section className="pr-panel" aria-label="Pull requests">
      {removed === undefined ? null : (
        <div className="notice pr-note" role="status">
          Unlinked #{removed.number} from this session.{" "}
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
      <PullDirectory
        index={index}
        session={endpoint.session}
        onSelect={onSelect}
        unlink={unlink}
        refresh={refresh}
        hidden={!!active}
      />
      {active ? (
        <>
          <div className="pr-toolbar">
            {single ? null : (
              <button type="button" className="pr-back" onClick={() => onSelect(undefined)}>
                <Icon name="chevronLeft" size={14} /> All PRs
              </button>
            )}
            {source ? (
              <Source row={source} />
            ) : (
              <>
                <span className="quiet">This session</span>
                {unlink(active)}
              </>
            )}
          </div>
          {PrEntry.guards.available(active) ? (
            <PrDetail
              key={active.url}
              endpoint={target}
              pr={active.pr}
              actionable={owner?.state === "loaded" && active.number === owner.list.latest}
              media={source ? undefined : media}
              now={now}
              onRefresh={refresh}
              onSend={(message) => onSend(target.session, message)}
            />
          ) : (
            <div className="changes-empty quiet">
              <a href={active.url} target="_blank" rel="noreferrer">
                #{active.number}
              </a>
              {" · "}
              {active.detail}{" "}
              <button type="button" className="button pressable" onClick={refresh}>
                Refresh
              </button>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
};

const PullDirectory = ({
  index,
  session,
  onSelect,
  unlink,
  refresh,
  hidden,
}: {
  index: ReturnType<typeof pullIndex>;
  session: string;
  onSelect: (selection: PullSelection) => void;
  unlink: (entry: PrEntry) => ReactNode;
  refresh: () => void;
  hidden: boolean;
}) => {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");

  const searchable = expanded && index.history.length > 5;

  const matches = searchable
    ? index.history.filter((pull) => matchesPull(pull, query))
    : index.history;

  const renderRow = (pull: Pull) => (
    <PullRow
      key={pull.entry.url}
      pull={pull}
      unlink={unlink(pull.entry)}
      choose={() => onSelect({ session: pull.owner?.id ?? session, number: pull.entry.number })}
    />
  );

  return (
    <div className="pr-browser" hidden={hidden}>
      <div className="pr-toolbar">
        <strong>Active</strong>
        <span className="tab-count tabular">{index.active.length}</span>
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Refresh pull requests"
          title="Refresh pull requests"
          onClick={refresh}
        >
          <Icon name="refresh" size={15} />
        </button>
      </div>
      <div className="pr-directory" data-scroll>
        {index.active.map(renderRow)}
        {index.loading ? (
          <div className="changes-empty quiet" role="status">
            Loading pull requests…
          </div>
        ) : null}
        {!index.loading &&
        !index.active.length &&
        !index.unknown.length &&
        !index.failures.length ? (
          <div className="changes-empty quiet">
            {index.history.length ? "No open pull requests." : "No linked pull requests."}
          </div>
        ) : null}
        {index.unknown.map(renderRow)}
        {index.failures.map(({ row, detail: reason }) => (
          <div className="pr-item" key={row?.id ?? "session"}>
            {row ? <Source row={row} /> : <strong>This session</strong>}
            <div className="quiet">{reason}</div>
          </div>
        ))}
        {index.history.length ? (
          <details
            className="pr-history"
            open={expanded}
            onToggle={(event) => setExpanded(event.currentTarget.open)}
          >
            <summary>
              <Icon name="chevronRight" size={13} className="fold-chevron" />
              Merged &amp; closed <span className="tab-count tabular">{index.history.length}</span>
            </summary>
            {searchable ? (
              <input
                type="search"
                className="pr-search"
                placeholder="Find by number, title or thread"
                aria-label="Search merged and closed pull requests"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
            {expanded ? matches.map(renderRow) : null}
            {expanded && !matches.length ? (
              <div className="changes-empty quiet">No matching pull requests.</div>
            ) : null}
          </details>
        ) : null}
      </div>
    </div>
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
  media: ReadonlyArray<Tile> | undefined;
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
          <Files
            key={`${endpoint.session}:${pr.number}:${pr.headSha}`}
            pr={pr}
            endpoint={endpoint}
            onSend={onSend}
          />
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
            {media && actionable && (pr.state === "open" || pr.state === "draft") ? (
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
