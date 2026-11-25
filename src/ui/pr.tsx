import { Predicate } from "effect";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import type { Tile } from "../files/media.ts";
import type { Endpoint } from "../protocol/client.ts";
import { attachToPr, fileUrl, prAction, prStatus } from "../protocol/client.ts";
import type { PrAction, PrAnswer, PrCheck, PrStatus } from "../protocol/session.ts";
import { Icon, Spinner } from "./icon.tsx";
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

const ROLLUP: Record<PrStatus["checksRollup"], string> = {
  success: "Checks passed",
  pending: "Checks running",
  failure: "Checks failed",
  none: "No checks",
};

const MERGEABLE: Record<PrStatus["mergeable"], string> = {
  mergeable: "No conflicts",
  conflicting: "Has conflicts",
  unknown: "Mergeability unknown",
};

export const ChecksDot = ({ rollup }: { rollup: PrStatus["checksRollup"] }) =>
  rollup === "none" ? null : (
    <span className="checks-dot" data-rollup={rollup} role="img" aria-label={ROLLUP[rollup]} />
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

const toneOf = (check: PrCheck) =>
  check.status !== "completed"
    ? "pending"
    : check.conclusion === "success" ||
        check.conclusion === "neutral" ||
        check.conclusion === "skipped"
      ? "success"
      : "failure";

const Checks = ({ checks }: { checks: ReadonlyArray<PrCheck> }) => (
  <section className="pr-section" aria-label="Checks">
    <h3 className="pr-heading">Checks</h3>
    {checks.length === 0 ? (
      <div className="quiet pr-empty">No checks reported for this commit.</div>
    ) : (
      <ul className="pr-checks">
        {checks.map((check) => (
          <li key={`${check.name}:${check.url ?? ""}`} className="pr-check">
            <span className="checks-dot" data-rollup={toneOf(check)} aria-hidden="true" />
            {check.url === null ? (
              <span className="pr-check-name">{check.name}</span>
            ) : (
              <a className="pr-check-name" href={check.url} target="_blank" rel="noreferrer">
                {check.name}
              </a>
            )}
            <span className="quiet">{check.conclusion ?? check.status.replace("_", " ")}</span>
          </li>
        ))}
      </ul>
    )}
  </section>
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
    <section className="pr-section" aria-label="Attach media">
      <h3 className="pr-heading">Screenshots and videos</h3>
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
    </section>
  );
};

export const PrPanel = ({
  endpoint,
  loaded,
  media,
  onRefresh,
  onAnswer,
  onSend,
}: {
  endpoint: Endpoint;
  loaded: LoadedPr;
  media: ReadonlyArray<Tile>;
  onRefresh: () => void;
  onAnswer: (answer: PrAnswer) => void;
  onSend: (message: string) => Promise<void>;
}) => {
  const [busy, setBusy] = useState<string>();

  const [note, setNote] = useState<{ tone: "error" | "info"; text: string }>();

  const [confirming, setConfirming] = useState(false);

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

  const act = (action: PrAction) => (key: string) => prAction(endpoint, action, key);

  return (
    <section className="pr-panel" aria-label="Pull request" data-pr={pr.state}>
      <header className="pr-header">
        <div className="pr-title-row">
          <span className="pr-badge" data-pr={pr.state}>
            {WORD[pr.state]}
          </span>
          <h2 className="pr-title" title={pr.title}>
            {pr.title}
          </h2>
        </div>
        <div className="pr-meta quiet">
          <span className="tabular">#{pr.number}</span>
          <span aria-hidden="true">·</span>
          <code title={pr.headSha}>{pr.headSha.slice(0, 7)}</code>
          <span aria-hidden="true">·</span>
          <span data-mergeable={pr.mergeable}>{MERGEABLE[pr.mergeable]}</span>
          <span aria-hidden="true">·</span>
          <span className="pr-rollup">
            <ChecksDot rollup={pr.checksRollup} />
            {ROLLUP[pr.checksRollup]}
          </span>
        </div>
        <div className="pr-row">
          <button
            type="button"
            className="button pressable"
            onClick={onRefresh}
            disabled={busy !== undefined}
          >
            <Icon name="refresh" size={12} />
            <span>Refresh</span>
          </button>
          <a className="button pressable" href={pr.url} target="_blank" rel="noreferrer">
            <Icon name="external" size={12} />
            <span>Open on GitHub</span>
          </a>
        </div>
      </header>
      {note === undefined ? null : (
        <div className="notice pr-note" data-tone={note.tone}>
          {note.text}
        </div>
      )}
      <div className="pr-body">
        <Checks checks={pr.checks} />
        <section className="pr-section" aria-label="Review threads">
          <h3 className="pr-heading">
            <span>Unresolved review threads</span>
            {pr.threads.length === 0 ? null : (
              <span className="tab-count tabular">{pr.threads.length}</span>
            )}
          </h3>
          {pr.threads.length === 0 ? (
            <div className="quiet pr-empty">Nothing unresolved.</div>
          ) : (
            <>
              <ul className="pr-threads">
                {pr.threads.map((thread) => (
                  <li key={thread.id} className="pr-thread">
                    <div className="pr-thread-where">
                      <a href={thread.url} target="_blank" rel="noreferrer">
                        {thread.path}
                        {thread.line === null ? "" : `:${thread.line}`}
                      </a>
                      <span className="quiet">@{thread.author}</span>
                    </div>
                    <p className="pr-thread-body">{thread.body}</p>
                    <button
                      type="button"
                      className="button pressable"
                      disabled={busy !== undefined}
                      onClick={() => send(`thread:${thread.id}`, quoteThreads(pr, [thread]))}
                    >
                      <Icon name="chat" size={12} />
                      <span>Send to raiden</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="pr-row">
                <button
                  type="button"
                  className="button pressable"
                  data-primary="true"
                  disabled={busy !== undefined}
                  onClick={() => send("threads", quoteThreads(pr, pr.threads))}
                >
                  <Icon name="sparkles" size={12} />
                  <span>Fix all review comments</span>
                </button>
              </div>
            </>
          )}
        </section>
        {pr.state === "open" || pr.state === "draft" ? (
          <Attach
            endpoint={endpoint}
            media={media}
            busy={busy !== undefined}
            onAttach={(files) => run("attach", async (key) => attachToPr(endpoint, { files }, key))}
          />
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
