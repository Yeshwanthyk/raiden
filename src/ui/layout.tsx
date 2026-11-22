import { Link, Outlet, useLocation, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { Row } from "../protocol/home.ts";
import { firstLine, groups, orphaned } from "../protocol/list.ts";
import type { Group } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import { seenRev, SessionsProvider, useSessions } from "./sessions.tsx";
import { signedIn, useModels } from "./settings.tsx";

const SHOWN = 5;

const TICK = 30_000;

const useNow = () => {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK);

    return () => clearInterval(timer);
  }, []);

  return now;
};

type Mark = "working" | "failed" | "unseen" | "quiet";

const FAILURES = {
  clone: "Clone failed",
  sign_in: "Sign in again",
  blocked: "Blocked",
  run: "Turn failed",
  ship: "Ship failed",
} as const;

export const ago = (at: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - at) / 1000));

  if (seconds < 45) {
    return "now";
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return `${hours}h`;
  }

  const days = Math.round(hours / 24);

  return days < 7
    ? `${days}d`
    : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const markOf = (row: Row, current: boolean, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? ("failed" as const) : ("working" as const)),
    cloning: () => "working" as const,
    ready: () => "quiet" as const,
    running_turn: () => "working" as const,
    running_command: () => "working" as const,
    settled: () =>
      !current && row.rev > seenRev(row.id) ? ("unseen" as const) : ("quiet" as const),
    shipping: () => "working" as const,
    pr_open: () => "quiet" as const,
    pulled: () => "quiet" as const,
    resuming: () => "working" as const,
    error: () => "failed" as const,
    deleted: () => "quiet" as const,
  });

const slotOf = (row: Row, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? "Not started" : ago(row.updated, now)),
    cloning: () => "Cloning",
    ready: () => ago(row.updated, now),
    running_turn: () => ago(row.updated, now),
    running_command: (running) => running.command,
    settled: () => ago(row.updated, now),
    shipping: () => "Shipping",
    pr_open: (open) => `#${open.number}`,
    pulled: (pulled) => `↓ ${pulled.machine}`,
    resuming: () => "Resuming",
    error: (error) => FAILURES[error.cause],
    deleted: () => "Deleted",
  });

const StatusMark = ({ mark }: { mark: Mark }) => (
  <span className="status-mark" data-mark={mark} aria-label={mark} role="img">
    {mark === "working" ? <span className="spinner" /> : null}
    {mark === "failed" || mark === "unseen" ? <span className="dot" /> : null}
  </span>
);

const SessionRow = ({ row, current, now }: { row: Row; current: boolean; now: number }) => (
  <Link
    to="/s/$sessionId"
    params={{ sessionId: row.id }}
    className="session-row"
    data-mark={markOf(row, current, now)}
    data-session={row.id}
    data-rev={row.rev}
    data-fresh={row.rev === 0 || undefined}
  >
    <StatusMark mark={markOf(row, current, now)} />
    <span
      className="title"
      data-untitled={row.title === null || undefined}
      title={row.title ?? row.prompt}
    >
      {row.title ?? firstLine(row.prompt)}
    </span>
    <span className="slot">{slotOf(row, now)}</span>
  </Link>
);

const Fold = ({
  group,
  current,
  now,
}: {
  group: Group;
  current: string | undefined;
  now: number;
}) => {
  const [all, setAll] = useState(false);

  const shown = all ? group.rows : group.rows.slice(0, SHOWN);

  return (
    <details className="fold-group" open data-repo={group.repo}>
      <summary className="fold-toggle">
        <span className="fold-name">{group.repo}</span>
        <span className="fold-count">{group.rows.length}</span>
        <Link
          to="/new"
          search={{ repo: group.repo }}
          className="fold-new"
          aria-label={`New session in ${group.repo}`}
        >
          +
        </Link>
      </summary>
      <div className="fold-rows">
        {shown.map((row) => (
          <SessionRow key={row.id} row={row} current={row.id === current} now={now} />
        ))}
        {group.rows.length > SHOWN && !all ? (
          <button className="show-more" type="button" onClick={() => setAll(true)}>
            Show more
          </button>
        ) : null}
      </div>
    </details>
  );
};

const Sidebar = ({ current }: { current: string | undefined }) => {
  const sessions = useSessions();

  const now = useNow();

  const folds = groups(sessions.rows, sessions.projects);

  const { pathname } = useLocation();

  const models = useModels(pathname !== "/settings");

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <span className="brand">raiden</span>
        <span className="list-connection" data-state={sessions.connection}>
          {sessions.connection === "open" ? "" : sessions.connection}
        </span>
        <Link
          to="/new"
          search={{ repo: undefined }}
          className="sidebar-new"
          aria-label="New session"
        >
          +
        </Link>
      </div>
      <nav className="session-groups" aria-label="Sessions">
        {folds.map((group) => (
          <Fold key={group.repo} group={group} current={current} now={now} />
        ))}
        {sessions.loaded && folds.length === 0 ? (
          <div className="sidebar-empty quiet">No sessions yet.</div>
        ) : null}
      </nav>
      <Link
        to="/settings"
        className="sidebar-foot"
        data-route-active={pathname === "/settings" || undefined}
      >
        <span>Settings</span>
        <span className="quiet sidebar-models">{signedIn(models.status).join(" · ")}</span>
      </Link>
    </aside>
  );
};

const Shell = () => {
  const { sessionId } = useParams({ strict: false });

  const { pathname } = useLocation();

  const route =
    sessionId === undefined
      ? pathname === "/new"
        ? "new"
        : pathname === "/settings"
          ? "settings"
          : "list"
      : "chat";

  return (
    <div className="app" data-route={route}>
      <Sidebar current={sessionId} />
      <div className="main">
        <Outlet />
      </div>
    </div>
  );
};

export const Layout = () => (
  <SessionsProvider>
    <Shell />
  </SessionsProvider>
);
