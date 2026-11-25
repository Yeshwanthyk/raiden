import { Predicate } from "effect";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import type { Tile } from "../files/media.ts";
import type { Endpoint } from "../protocol/client.ts";
import { attachToPr, fileUrl, prAction, prStatus } from "../protocol/client.ts";
import type { PrAction, PrAnswer, PrStatus } from "../protocol/session.ts";
import { Icon, Spinner } from "./icon.tsx";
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

export type LoadedPr =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "none" }
  | { readonly state: "loaded"; readonly pr: PrStatus };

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

export const usePr = (endpoint: Endpoint, moment: string) => {
  const [loaded, setLoaded] = useState<LoadedPr>({ state: "loading" });

  const [tick, setTick] = useState(0);

  useEffect(() => {
    let current = true;

    void (async () => {
      try {
        const answer = await prStatus(endpoint);

        if (current) {
          remember(endpoint.session, answer.pr);
          setLoaded(answer.pr === null ? { state: "none" } : { state: "loaded", pr: answer.pr });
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

  const accept = (answer: PrAnswer) => {
    remember(endpoint.session, answer.pr);
    setLoaded(answer.pr === null ? { state: "none" } : { state: "loaded", pr: answer.pr });
  };

  return { loaded, refresh: () => setTick((value) => value + 1), accept };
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

export const PrPanel = ({
  endpoint,
  loaded,
  media,
  now,
  onRefresh,
  onAnswer,
  onSend,
}: {
  endpoint: Endpoint;
  loaded: LoadedPr;
  media: ReadonlyArray<Tile>;
  now: number;
  onRefresh: () => void;
  onAnswer: (answer: PrAnswer) => void;
  onSend: (message: string) => Promise<void>;
}) => {
  const [busy, setBusy] = useState<string>();

  const [note, setNote] = useState<{ tone: "error" | "info"; text: string }>();

  const [confirming, setConfirming] = useState(false);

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
        onAnswer(answer);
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

  if (loaded.state === "loading") {
    return <div className="changes-empty quiet">Loading…</div>;
  }

  if (loaded.state === "failed") {
    return (
      <section className="pr-panel">
        <div className="notice" data-tone="error">
          {loaded.detail}
        </div>
        <div className="pr-row">
          <button type="button" className="button pressable" onClick={onRefresh}>
            <Icon name="refresh" size={12} />
            <span>Refresh</span>
          </button>
        </div>
      </section>
    );
  }

  if (loaded.state === "none") {
    return <div className="changes-empty quiet">No pull request yet. Ship to open one.</div>;
  }

  const { pr } = loaded;

  const blocked = blockOf(pr);

  const act = (action: PrAction) => (key: string) => prAction(endpoint, action, key);

  return (
    <section className="pr-panel" aria-label="Pull request" data-pr={pr.state}>
      <div className="pr-scroll" data-scroll>
        <PrHead pr={pr} now={now} busy={busy !== undefined} onRefresh={onRefresh} />
        <div className="pr-tabs" role="tablist" aria-label="Pull request views">
          {TABS.map(([name, label]) => (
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
          ))}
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
        {tab === "files" ? <Files key={pr.headSha} endpoint={endpoint} onSend={onSend} /> : null}
        {tab === "timeline" ? (
          <div className="pr-body">
            <Timeline pr={pr} now={now} />
          </div>
        ) : null}
        {tab === "summary" ? (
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
            {pr.state === "open" || pr.state === "draft" ? (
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
      {pr.state === "open" || pr.state === "draft" ? (
        <footer className="pr-footer">
          {busy === undefined ? null : <Spinner size={12} />}
          {pr.state === "draft" ? (
            <button
              type="button"
              className="button pressable"
              disabled={busy !== undefined}
              onClick={() => run("ready", act({ action: "ready" }))}
            >
              <Icon name="check" size={12} />
              <span>Mark ready</span>
            </button>
          ) : null}
          {confirming ? (
            <div className="pr-confirm" role="group" aria-label="Confirm merge">
              <span>
                Squash-merge #{pr.number} at <code>{pr.headSha.slice(0, 7)}</code>?
              </span>
              <button
                type="button"
                className="button pressable"
                data-danger="true"
                disabled={busy !== undefined}
                onClick={() => {
                  setConfirming(false);
                  run("merge", act({ action: "merge", confirm: true, head: pr.headSha }));
                }}
              >
                Confirm merge
              </button>
              <button
                type="button"
                className="button pressable"
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="button pressable"
              data-primary="true"
              disabled={busy !== undefined || pr.state !== "open" || pr.mergeable === "conflicting"}
              title={pr.state === "draft" ? "Mark the PR ready before merging" : undefined}
              onClick={() => setConfirming(true)}
            >
              <Icon name="branch" size={12} />
              <span>Merge</span>
            </button>
          )}
        </footer>
      ) : null}
    </section>
  );
};
