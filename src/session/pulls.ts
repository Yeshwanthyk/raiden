import type { PrStatus } from "../protocol/session.ts";

const MINUTE = 60_000;

export const SOON = 2 * MINUTE;

export const LATER = 10 * MINUTE;

const BODY_CHARS = 1000;

const FAILED = new Set(["failure", "error", "timed_out", "startup_failure", "action_required"]);

const QUIET = new Set(["approved", "dismissed", "pending", "requested"]);

export type News = { readonly key: string; readonly event: string; readonly data: string };

export const isOpen = ({ state }: Pick<PrStatus, "state">) => state === "open" || state === "draft";

export const nextLook = ({ checksRollup }: Pick<PrStatus, "checksRollup">) =>
  checksRollup === "pending" ? SOON : LATER;

export const newsOf = (pr: PrStatus, since: number) => {
  const broken = pr.checks.filter(({ conclusion }) => FAILED.has(conclusion ?? ""));

  const checks =
    pr.checksRollup === "failure"
      ? [
          {
            key: `${pr.number}:checks:${pr.headSha}`,
            event: "checks failed",
            data: JSON.stringify({
              commit: pr.headSha,
              failed: broken.map(({ name, url }) => ({ name, url })),
            }),
          },
        ]
      : [];

  const comments = pr.comments
    .filter(
      ({ author, at, body, verdict }) =>
        author.login !== pr.author.login &&
        Date.parse(at) >= since &&
        !(body === "" && QUIET.has(verdict ?? "")),
    )
    .map(({ id, author, body, url, verdict }) => ({
      key: `${pr.number}:comment:${id}`,
      event: verdict === null ? "comment" : `review ${verdict.replaceAll("_", " ")}`,
      data: JSON.stringify({
        commit: pr.headSha,
        from: author.login,
        body: body.slice(0, BODY_CHARS),
        url,
      }),
    }));

  return [...checks, ...comments] satisfies ReadonlyArray<News>;
};
