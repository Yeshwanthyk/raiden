import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { chainOf } from "../protocol/desk.ts";
import type { FeedItem } from "../protocol/desk.ts";
import { ago, displayName } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { CaptainAvatar } from "./captain.tsx";
import { Icon } from "./icon.tsx";
import "./inbox.css";

export const BRIEF_LABEL = {
  progress: "Update",
  done: "Done",
  risk: "Risk",
  review: "Review",
} as const;

type Failure = Extract<FeedItem, { kind: "failure" }>;

export const failureLabel = (cause: Failure["cause"]) => {
  const labels = {
    clone: "Clone failed",
    sign_in: "Sign-in needed",
    run: "Run failed",
    ship: "Hand-off failed",
    blocked: "Work stopped",
  };

  return labels[cause];
};

export const grouped = (entries: ReadonlyArray<FeedItem>) => {
  const feed: Array<{ first: FeedItem; others: Array<Failure> }> = [];

  for (const entry of entries) {
    const last = feed.at(-1);

    if (
      entry.kind === "failure" &&
      last?.first.kind === "failure" &&
      last.first.cause === entry.cause &&
      last.first.row.repo !== null &&
      last.first.row.repo === entry.row.repo &&
      last.first.detail === entry.detail
    ) {
      last.others.push(entry);
    } else {
      feed.push({ first: entry, others: [] });
    }
  }

  return feed;
};

const summary = (item: FeedItem) => {
  switch (item.kind) {
    case "brief":
      return {
        session: item.brief.session,
        title: item.brief.title,
        status: BRIEF_LABEL[item.brief.tone],
        tone: item.brief.tone,
        at: item.at,
      };
    case "ask":
      return {
        session: item.row.id,
        title: item.question,
        status: "Question",
        tone: "ask",
        at: item.row.updated,
      };
    case "failure":
      return {
        session: item.row.id,
        title: item.detail || failureLabel(item.cause),
        status: failureLabel(item.cause),
        tone: "risk",
        at: item.row.updated,
      };
    case "track":
      return {
        session: item.track.session,
        title: item.track.title,
        status: item.shown.label,
        tone: item.shown.kind,
        at: item.at,
      };
    case "row":
      return {
        session: item.row.id,
        title: item.row.summary || item.row.activity || "Work in progress",
        status: "Working",
        tone: "working",
        at: item.at,
      };
  }
};

const move = (event: KeyboardEvent<HTMLElement>) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) {
    return;
  }

  const keys = ["ArrowDown", "ArrowUp", "j", "k", "Home", "End"];

  if (!keys.includes(event.key)) {
    return;
  }

  const items = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      event.key.startsWith("Arrow") ? "button" : "[data-row]",
    ),
  ];

  const current = items.findIndex((item) => item.matches(":focus"));
  const forward = event.key === "ArrowDown" || event.key === "j";
  let next = items[current + (forward ? 1 : -1)];

  if (event.key === "Home") {
    next = items[0];
  }

  if (event.key === "End") {
    next = items.at(-1);
  }

  if (next) {
    event.preventDefault();
    next.focus();
  }
};

type Groups = ReturnType<typeof grouped>;

const Band = ({
  label,
  groups,
  rows,
  now,
  active,
  select,
}: {
  label: string;
  groups: Groups;
  rows: Rows;
  now: number;
  active: string | undefined;
  select: (id: string) => void;
}) => {
  const [folded, fold] = useState(false);
  const [limit, more] = useState(15);
  const count = groups.reduce((sum, item) => sum + 1 + item.others.length, 0);
  const visible = groups.filter(({ first }, index) => index < limit || first.id === active);

  if (!count) {
    return null;
  }

  return (
    <section className="inbox-band">
      <h2>
        <button type="button" aria-expanded={!folded} onClick={() => fold(!folded)}>
          <Icon name={folded ? "chevronRight" : "chevronDown"} size={15} />
          {label}
          <span>{count}</span>
        </button>
      </h2>
      {folded
        ? null
        : visible.map(({ first, others }) => {
            const { session, title, at, status, tone } = summary(first);
            const row = rows.get(session);
            const captain = row && chainOf(rows, row)[0];

            return (
              <button
                type="button"
                key={first.id}
                className="inbox-row"
                data-row={first.id}
                data-status={tone}
                aria-current={first.id === active ? "true" : undefined}
                onClick={() => select(first.id)}
              >
                <CaptainAvatar id={captain?.id ?? session} avatar={captain?.avatar} size={30} />
                <span className="inbox-copy">
                  <span className="inbox-line">
                    <span className="inbox-from">{row ? displayName(row) : session}</span>
                    <time
                      title={new Date(at).toLocaleString()}
                      dateTime={new Date(at).toISOString()}
                    >
                      {ago(at, now)}
                    </time>
                  </span>
                  <strong>{title}</strong>
                  <span className="inbox-state">
                    {status}
                    {others.length ? " · " + (others.length + 1) + " threads" : null}
                  </span>
                </span>
              </button>
            );
          })}
      {!folded && groups.length > visible.length ? (
        <button className="inbox-more" type="button" onClick={() => more(limit + 15)}>
          Show {Math.min(15,groups.length - visible.length)} more
        </button>
      ) : null}
    </section>
  );
};

export const InboxList = ({
  groups,
  section,
  ...props
}: Omit<Parameters<typeof Band>[0], "label"> & { section: (item: FeedItem) => string }) => (
  <nav className="inbox-index" aria-label="Inbox items" onKeyDown={move}>
    {["Needs you", "Later", "Recent activity"].map((label) => (
      <Band
        key={label}
        label={label}
        groups={groups.filter(({ first }) => section(first) === label)}
        {...props}
      />
    ))}
  </nav>
);

export const InboxSlot = ({ shown, children }: { shown: boolean; children: ReactNode }) => {
  const [visited, visit] = useState(shown);

  if (shown && !visited) {
    visit(true);
  }

  return visited ? <div hidden={!shown}>{children}</div> : null;
};
