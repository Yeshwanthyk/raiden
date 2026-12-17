import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { changes } from "../protocol/client.ts";
import type { Row } from "../protocol/home.ts";
import { CrewLink, doingOf } from "./crew.tsx";
import { Icon } from "./icon.tsx";
import { markOf, StatusMark } from "./layout.tsx";
import { patchSummary } from "./review.ts";
import type { PatchSummary } from "./review.ts";

const Diff = lazy(async () => import("./diff.tsx"));

type LoadedChanges =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "loaded"; readonly diff: string };

type Held = { readonly loaded: LoadedChanges; readonly summary: PatchSummary | undefined };

export type CrewChange = Held & { readonly row: Row };

const LOADING: Held = { loaded: { state: "loading" }, summary: undefined };

const NONE: ReadonlyMap<string, Held> = new Map();

const heldFor = (held: ReadonlyMap<string, Held>, ids: ReadonlySet<string>) =>
  [...held.keys()].every((id) => ids.has(id))
    ? held
    : new Map([...held].filter(([id]) => ids.has(id)));

export const useDiff = (endpoint: Endpoint, rev: number | "pr" | undefined) => {
  const [loaded, setLoaded] = useState<LoadedChanges>({ state: "loading" });

  useEffect(() => {
    if (rev === undefined) {
      return;
    }

    let current = true;

    void (async () => {
      try {
        const answer = await changes(endpoint, rev === "pr" ? "pr" : "session");

        if (current) {
          setLoaded({ state: "loaded", diff: answer.diff });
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
  }, [endpoint, rev]);

  return loaded;
};

export const useChanges = (endpoint: Endpoint, rev: number | undefined) => {
  const loaded = useDiff(endpoint, rev);

  const summary = useMemo(
    () => (loaded.state === "loaded" && loaded.diff !== "" ? patchSummary(loaded.diff) : undefined),
    [loaded],
  );

  return { loaded, summary };
};

export const useCrewChanges = (
  base: Endpoint["base"],
  headers: Endpoint["headers"],
  children: ReadonlyArray<Row>,
  open: boolean,
) => {
  const [held, setHeld] = useState(NONE);

  const ids = useMemo(() => new Set(children.map((child) => child.id)), [children]);

  const kept = heldFor(held, ids);

  if (kept !== held) {
    setHeld(kept);
  }

  const asked = useRef(new Map<string, number>());

  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    for (const id of asked.current.keys()) {
      if (!ids.has(id)) {
        asked.current.delete(id);
      }
    }
  }, [ids]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const load = async ({ id, rev }: Row) => {
      const keep = (next: Held) => {
        if (alive.current && asked.current.get(id) === rev) {
          setHeld((all) => new Map(all).set(id, next));
        }
      };

      try {
        const { diff } = await changes({ base, headers, session: id });

        keep({
          loaded: { state: "loaded", diff },
          summary: diff === "" ? undefined : patchSummary(diff),
        });
      } catch (error) {
        keep({ loaded: { state: "failed", detail: String(error) }, summary: undefined });

        if (asked.current.get(id) === rev) {
          asked.current.delete(id);
        }
      }
    };

    for (const child of children) {
      if (asked.current.get(child.id) !== child.rev) {
        asked.current.set(child.id, child.rev);
        void load(child);
      }
    }
  }, [base, headers, children, open]);

  return useMemo(
    () => children.map((row) => ({ row, ...(kept.get(row.id) ?? LOADING) }) satisfies CrewChange),
    [children, kept],
  );
};

type SendFeedback = (session: string, message: string) => Promise<void>;

export const Patch = ({
  loaded,
  id,
  onSendFeedback,
  empty,
}: {
  loaded: LoadedChanges;
  id: string;
  onSendFeedback?: ((message: string) => Promise<void>) | undefined;
  empty?: string;
}) => {
  if (loaded.state === "failed") {
    return (
      <div className="notice" data-tone="error">
        {loaded.detail}
      </div>
    );
  }

  const loading = <div className="changes-empty quiet">Loading…</div>;

  if (loaded.state === "loading") {
    return empty === undefined ? null : loading;
  }

  if (loaded.diff === "") {
    return empty === undefined ? null : <div className="changes-empty quiet">{empty}</div>;
  }

  return (
    <Suspense fallback={loading}>
      <Diff patch={loaded.diff} id={id} onSendFeedback={onSendFeedback} />
    </Suspense>
  );
};

const CrewGroup = ({
  row,
  loaded,
  summary,
  now,
  onSendFeedback,
}: CrewChange & { now: number; onSendFeedback: SendFeedback }) => {
  const [open, setOpen] = useState(false);

  const mark = markOf(row, false, now);

  const doing = doingOf(row, now);

  return (
    <section className="changes-group" data-crew={row.id} data-open={open || undefined}>
      <header className="changes-group-head">
        <StatusMark mark={mark} />
        <CrewLink row={row} />
        <span className="crew-row-slot tabular" title={doing.full}>
          {doing.brief}
        </span>
        {summary === undefined ? null : (
          <button
            type="button"
            className="changes-group-toggle pressable"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <span>
              {summary.files} {summary.files === 1 ? "file" : "files"}
            </span>
            <span className="diff-plus tabular">+{summary.additions}</span>
            <span className="diff-minus tabular">−{summary.deletions}</span>
            <Icon name="chevronRight" size={12} className="chevron" />
          </button>
        )}
      </header>
      {open || loaded.state === "failed" ? (
        <Patch
          loaded={loaded}
          id={row.id}
          onSendFeedback={async (message) => onSendFeedback(row.id, message)}
        />
      ) : null}
    </section>
  );
};

export const CaptainChanges = ({
  session,
  loaded,
  crew,
  now,
  onSendFeedback,
}: {
  session: string;
  loaded: LoadedChanges;
  crew: ReadonlyArray<CrewChange>;
  now: number;
  onSendFeedback: SendFeedback;
}) => {
  const shown = crew.filter((each) => each.loaded.state === "failed" || each.summary !== undefined);

  const loading =
    loaded.state === "loading" || crew.some((each) => each.loaded.state === "loading");

  const empty = !loading && loaded.state === "loaded" && loaded.diff === "" && shown.length === 0;

  return (
    <section className="changes" aria-label="Changes" data-state={loaded.state} data-crew="true">
      <Patch
        loaded={loaded}
        id={session}
        onSendFeedback={async (message) => onSendFeedback(session, message)}
      />
      {shown.length === 0 ? null : <h2 className="crew-heading">Threads</h2>}
      {shown.map((each) => (
        <CrewGroup key={each.row.id} {...each} now={now} onSendFeedback={onSendFeedback} />
      ))}
      {loading ? <div className="changes-empty quiet">Loading…</div> : null}
      {empty ? <div className="changes-empty quiet">No changes yet.</div> : null}
    </section>
  );
};

export const Changes = ({
  endpoint,
  loaded,
  onSendFeedback,
}: {
  endpoint: Endpoint;
  loaded: LoadedChanges;
  onSendFeedback?: ((message: string) => Promise<void>) | undefined;
}) => (
  <section className="changes" aria-label="Changes" data-state={loaded.state}>
    <Patch
      loaded={loaded}
      id={endpoint.session}
      empty="No changes yet."
      onSendFeedback={onSendFeedback}
    />
  </section>
);
