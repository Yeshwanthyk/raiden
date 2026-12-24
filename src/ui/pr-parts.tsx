import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { prFiles } from "../protocol/client.ts";
import type { Endpoint } from "../protocol/client.ts";
import type {
  PrCheck,
  PrFiles,
  PrComment,
  PrCommit,
  PrPerson,
  PrReviewer,
  PrStatus,
  PrThread,
} from "../protocol/session.ts";

import { PrDiff } from "./diff.tsx";
import { Icon } from "./icon.tsx";
import type { IconName } from "./icon.tsx";
import { ago } from "./layout.tsx";
import { Markdown } from "./markdown.tsx";
import { prText } from "./pr-text.ts";

export const ROLLUP: Record<PrStatus["checksRollup"], string> = {
  success: "Checks passed",
  pending: "Checks running",
  failure: "Checks failed",
  none: "No checks",
};

const VERDICT: Record<PrReviewer["verdict"], string> = {
  requested: "Review requested",
  pending: "Reviewing",
  commented: "Commented",
  approved: "Approved",
  changes_requested: "Changes requested",
  dismissed: "Dismissed",
};

export const sinceOf = (at: string, now: number) => {
  const time = Date.parse(at);

  if (Number.isNaN(time)) {
    return "";
  }

  const text = ago(time, now);

  return text === "now" ? "just now" : `${text} ago`;
};

export const ChecksDot = ({ rollup }: { rollup: PrStatus["checksRollup"] }) =>
  rollup === "none" ? null : (
    <span className="checks-dot" data-rollup={rollup} role="img" aria-label={ROLLUP[rollup]} />
  );

const Face = ({ person, size }: { person: PrPerson; size: number }) =>
  person.avatar === null ? (
    <span className="pr-face" data-empty="true" style={{ width: size, height: size }}>
      {person.login.slice(0, 1).toUpperCase()}
    </span>
  ) : (
    <img
      className="pr-face"
      src={person.avatar}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  );

export const Person = ({ person, size = 16 }: { person: PrPerson; size?: number }) => (
  <span className="pr-person">
    <Face person={person} size={size} />
    <span>{person.login}</span>
  </span>
);

export const toneOf = (check: PrCheck) =>
  check.status !== "completed"
    ? "pending"
    : check.conclusion === "success" ||
        check.conclusion === "neutral" ||
        check.conclusion === "skipped"
      ? "success"
      : "failure";

export const checksLine = (pr: PrStatus) => {
  const passed = pr.checks.filter((check) => toneOf(check) === "success").length;

  return pr.checks.length === 0 ? ROLLUP[pr.checksRollup] : `${passed}/${pr.checks.length} checks`;
};

export const Section = ({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) => (
  <section className="pr-section" aria-label={title}>
    <h3 className="pr-heading">
      <span>{title}</span>
      {count === undefined || count === 0 ? null : (
        <span className="tab-count tabular">{count}</span>
      )}
    </h3>
    {children}
  </section>
);

export const People = ({ pr }: { pr: PrStatus }) =>
  pr.reviewers.length === 0 && pr.labels.length === 0 ? null : (
    <div className="pr-people">
      {pr.reviewers.length === 0 ? null : (
        <div className="pr-facts">
          <span className="pr-fact-name">Reviewers</span>
          <ul className="pr-reviewers">
            {pr.reviewers.map((reviewer) => (
              <li key={reviewer.login}>
                <Person person={reviewer} size={18} />
                <span className="pr-verdict" data-verdict={reviewer.verdict}>
                  {VERDICT[reviewer.verdict]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pr.labels.length === 0 ? null : (
        <div className="pr-facts">
          <span className="pr-fact-name">Labels</span>
          <ul className="pr-labels">
            {pr.labels.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

export const Description = ({ pr }: { pr: PrStatus }) => {
  const text = prText(pr.body, pr.assets);

  return (
    <Section title="Description">
      {text === "" ? (
        <div className="quiet pr-empty">No description.</div>
      ) : (
        <div className="answer pr-description">
          <Markdown text={text} />
        </div>
      )}
    </Section>
  );
};

const CHECK_ICON: Record<ReturnType<typeof toneOf>, IconName> = {
  success: "check",
  failure: "x",
  pending: "refresh",
};

const CHECK_RANK: Record<ReturnType<typeof toneOf>, number> = {
  failure: 0,
  pending: 1,
  success: 2,
};

export const Checks = ({ pr }: { pr: PrStatus }) => (
  <Section title="Checks" count={pr.checks.length}>
    {pr.checks.length === 0 ? (
      <div className="quiet pr-empty">No checks reported for this commit.</div>
    ) : (
      <ul className="pr-list">
        {pr.checks
          .toSorted((left, right) => CHECK_RANK[toneOf(left)] - CHECK_RANK[toneOf(right)])
          .map((check) => {
            const tone = toneOf(check);

            const row = (
              <>
                <span className="pr-check-mark" data-tone={tone}>
                  <Icon name={CHECK_ICON[tone]} size={12} />
                </span>
                <span className="pr-check-name">{check.name}</span>
                <span className="quiet">{check.conclusion ?? check.status.replace("_", " ")}</span>
              </>
            );

            return (
              <li key={`${check.name}:${check.url ?? ""}`}>
                {check.url === null ? (
                  <div className="pr-check">{row}</div>
                ) : (
                  <a className="pr-check" href={check.url} target="_blank" rel="noreferrer">
                    {row}
                  </a>
                )}
              </li>
            );
          })}
      </ul>
    )}
  </Section>
);

const LONG = 900;

const CardBody = ({ text }: { text: string }) => {
  const [open, setOpen] = useState(false);

  const long = text.length > LONG;

  return (
    <>
      <div className="answer pr-card-body" data-clamped={long && !open ? "" : undefined}>
        <Markdown text={text} />
      </div>
      {long ? (
        <button
          type="button"
          className="button pressable"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </>
  );
};

export const Threads = ({
  pr,
  busy,
  onSend,
}: {
  pr: PrStatus;
  busy: boolean;
  onSend: (threads: ReadonlyArray<PrThread>) => void;
}) =>
  pr.threads.length === 0 ? null : (
    <Section title="Unresolved review threads" count={pr.threads.length}>
      <ul className="pr-cards">
        {pr.threads.map((thread) => (
          <li key={thread.id} className="pr-card">
            <div className="pr-card-head">
              <a className="pr-where" href={thread.url} target="_blank" rel="noreferrer">
                {thread.path}
                {thread.line === null ? "" : `:${thread.line}`}
              </a>
              <span className="quiet">{thread.author}</span>
            </div>
            <CardBody text={prText(thread.body, pr.assets)} />
            <button
              type="button"
              className="button pressable"
              disabled={busy}
              onClick={() => onSend([thread])}
            >
              <Icon name="chat" size={12} />
              <span>Send to raiden</span>
            </button>
          </li>
        ))}
      </ul>
      {pr.threads.length === 1 ? null : (
        <button
          type="button"
          className="button pressable pr-fix"
          disabled={busy}
          onClick={() => onSend(pr.threads)}
        >
          <Icon name="sparkles" size={12} />
          <span>Fix all {pr.threads.length} review threads</span>
        </button>
      )}
    </Section>
  );

const CommentCard = ({ comment, pr, now }: { comment: PrComment; pr: PrStatus; now: number }) => (
  <div className="pr-card">
    <div className="pr-card-head">
      <Person person={comment.author} size={18} />
      {comment.verdict === null ? null : (
        <span className="pr-verdict" data-verdict={comment.verdict}>
          {VERDICT[comment.verdict]}
        </span>
      )}
      <a className="quiet pr-when" href={comment.url} target="_blank" rel="noreferrer">
        {sinceOf(comment.at, now)}
      </a>
    </div>
    {comment.body === "" ? null : <CardBody text={prText(comment.body, pr.assets)} />}
  </div>
);

export const Comments = ({ pr, now }: { pr: PrStatus; now: number }) =>
  pr.comments.length === 0 ? null : (
    <Section title="Comments" count={pr.comments.length}>
      <ul className="pr-cards">
        {pr.comments.map((comment) => (
          <li key={comment.id}>
            <CommentCard comment={comment} pr={pr} now={now} />
          </li>
        ))}
      </ul>
    </Section>
  );

type Moment =
  | { readonly kind: "opened" | "closed"; readonly at: string; readonly text: string }
  | { readonly kind: "commit"; readonly at: string; readonly commit: PrCommit }
  | { readonly kind: "comment"; readonly at: string; readonly comment: PrComment };

export const momentsOf = (pr: PrStatus) => {
  const ended =
    pr.closedAt === null
      ? []
      : [
          {
            kind: "closed",
            at: pr.closedAt,
            text: pr.state === "merged" ? "Merged" : "Closed",
          } satisfies Moment,
        ];

  return [
    ...pr.commits.map((commit) => ({ kind: "commit", at: commit.at, commit }) satisfies Moment),
    { kind: "opened", at: pr.createdAt, text: `${pr.author.login} opened this` } satisfies Moment,
    ...pr.comments.map(
      (comment) => ({ kind: "comment", at: comment.at, comment }) satisfies Moment,
    ),
    ...ended,
  ].toSorted((left, right) => Date.parse(left.at) - Date.parse(right.at));
};

const MomentRow = ({ moment, pr, now }: { moment: Moment; pr: PrStatus; now: number }) => {
  if (moment.kind === "comment") {
    return <CommentCard comment={moment.comment} pr={pr} now={now} />;
  }

  if (moment.kind === "commit") {
    return (
      <a className="pr-moment" href={moment.commit.url} target="_blank" rel="noreferrer">
        <span className="pr-moment-title">{moment.commit.title}</span>
        <code>{moment.commit.sha.slice(0, 7)}</code>
        <span className="quiet">{sinceOf(moment.at, now)}</span>
      </a>
    );
  }

  return (
    <div className="pr-moment">
      <span className="pr-moment-title">{moment.text}</span>
      <span className="quiet">{sinceOf(moment.at, now)}</span>
    </div>
  );
};

const keyOf = (moment: Moment) => {
  if (moment.kind === "comment") {
    return moment.comment.id;
  }

  return moment.kind === "commit" ? moment.commit.sha : moment.kind;
};

export const Timeline = ({ pr, now }: { pr: PrStatus; now: number }) => (
  <>
    {pr.commitCount > pr.commits.length ? (
      <div className="quiet pr-empty">
        Showing the last {pr.commits.length} of {pr.commitCount} commits.
      </div>
    ) : null}
    <ol className="pr-timeline">
      {momentsOf(pr).map((moment) => (
        <li key={keyOf(moment)} data-kind={moment.kind} data-pr={pr.state}>
          <MomentRow moment={moment} pr={pr} now={now} />
        </li>
      ))}
    </ol>
  </>
);

export const Files = ({
  endpoint,
  pr,
  onSend,
}: {
  endpoint: Endpoint;
  pr: PrStatus;
  onSend: (message: string) => Promise<void>;
}) => {
  const [request, setRequest] = useState<{ page: number } | undefined>({ page: 1 });
  const [loaded, setLoaded] = useState<PrFiles>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (request === undefined) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      try {
        const answer = await prFiles(endpoint, pr.headSha, request.page, signal);

        if (!signal.aborted) {
          setLoaded((current) =>
            current === undefined
              ? answer
              : {
                  ...answer,
                  files: [...current.files, ...answer.files],
                },
          );
          setRequest(undefined);
        }
      } catch (error_) {
        if (!signal.aborted) {
          setError(error_ instanceof Error ? error_.message : String(error_));
        }
      }
    })();

    return () => controller.abort();
  }, [endpoint, pr.headSha, request]);

  const next = loaded?.next;
  const url = `${pr.url}/files`;

  return (
    <>
      {loaded !== undefined && loaded.files.length > 0 ? (
        <PrDiff listing={loaded} url={url} onSendFeedback={onSend} />
      ) : null}
      {loaded?.total === 0 ? <div className="changes-empty quiet">No files changed.</div> : null}
      {request !== undefined && error === undefined ? (
        <div className="changes-empty quiet" role="status">
          Loading files…
        </div>
      ) : null}
      {error !== undefined && request !== undefined ? (
        <div className="diff-hint" role="alert">
          {error}
          <button
            className="button pressable"
            type="button"
            onClick={() => {
              setError(undefined);
              setRequest({ page: request.page });
            }}
          >
            Retry
          </button>
        </div>
      ) : null}
      {loaded !== undefined && next !== undefined && next !== null && request === undefined ? (
        <div className="diff-hint">
          <button
            className="button pressable"
            type="button"
            onClick={() => setRequest({ page: next })}
          >
            Load more files ({loaded.files.length} of {loaded.total})
          </button>
        </div>
      ) : null}
      {loaded?.next === null && loaded.files.length < loaded.total ? (
        <div className="diff-hint">
          GitHub returned {loaded.files.length} of {loaded.total} files.
          <a href={url} target="_blank" rel="noreferrer">
            View on GitHub
          </a>
        </div>
      ) : null}
    </>
  );
};
