import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { changes } from "../protocol/client.ts";
import { patchSummary } from "./review.ts";

const Diff = lazy(async () => import("./diff.tsx"));

export type LoadedChanges =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "loaded"; readonly diff: string };

export const useChanges = (endpoint: Endpoint, rev: number | undefined) => {
  const [loaded, setLoaded] = useState<LoadedChanges>({ state: "loading" });

  useEffect(() => {
    let current = true;

    void (async () => {
      try {
        const answer = await changes(endpoint);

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

  const summary = useMemo(
    () => (loaded.state === "loaded" && loaded.diff !== "" ? patchSummary(loaded.diff) : undefined),
    [loaded],
  );

  return { loaded, summary };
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
    {loaded.state === "loading" ? <div className="changes-empty quiet">Loading…</div> : null}
    {loaded.state === "failed" ? (
      <div className="notice" data-tone="error">
        {loaded.detail}
      </div>
    ) : null}
    {loaded.state === "loaded" && loaded.diff === "" ? (
      <div className="changes-empty quiet">No changes yet.</div>
    ) : null}
    {loaded.state === "loaded" && loaded.diff !== "" ? (
      <Suspense fallback={<div className="changes-empty quiet">Loading…</div>}>
        <Diff patch={loaded.diff} id={endpoint.session} onSendFeedback={onSendFeedback} />
      </Suspense>
    ) : null}
  </section>
);
