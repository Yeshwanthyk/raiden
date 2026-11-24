import { Link, Outlet, useLocation, useParams } from "@tanstack/react-router";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Row } from "../protocol/home.ts";
import {
  boxesFor,
  childrenOf,
  firstLine,
  groups,
  orphaned,
  settledRoots,
} from "../protocol/list.ts";
import type { Boxes, Group, Rows } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import { CommandMenu } from "./command-menu.tsx";
import { BrandMark, Icon, Spinner } from "./icon.tsx";
import { ChecksDot, useKnownPr } from "./pr.tsx";
import { seenRev, SessionsProvider, useSessions } from "./sessions.tsx";
import { signedIn, useModels } from "./settings.tsx";
import { useTheme } from "./theme.ts";

const SHOWN = 5;

const TICK = 30_000;

const SIDEBAR_KEY = "raiden:sidebar";

type LayoutState = {
  readonly sidebar: boolean;
  readonly showSidebar: () => void;
  readonly toggleSidebar: () => void;
  readonly search: () => void;
};

const LayoutContext = createContext<LayoutState>({
  sidebar: true,
  showSidebar: () => undefined,
  toggleSidebar: () => undefined,
  search: () => undefined,
});

export const useLayout = () => useContext(LayoutContext);

const storedSidebar = () => {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "closed";
  } catch {
    return true;
  }
};

export const SidebarButton = () => {
  const { sidebar, showSidebar } = useLayout();

  if (sidebar) {
    return null;
  }

  return (
    <button
      type="button"
      className="icon-button pressable desktop-only"
      aria-label="Show sidebar"
      title="Show sidebar (⌘\)"
      onClick={showSidebar}
    >
      <Icon name="sidebar" />
    </button>
  );
};

export const useNow = () => {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK);

    return () => clearInterval(timer);
  }, []);

  return now;
};

export type Mark = "working" | "failed" | "unseen" | "quiet";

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

export const markOf = (row: Row, current: boolean, now: number) =>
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

const slotToneOf = (row: Row, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? ("failed" as const) : ("quiet" as const)),
    cloning: () => "working" as const,
    ready: () => "quiet" as const,
    running_turn: () => "quiet" as const,
    running_command: () => "working" as const,
    settled: () => "quiet" as const,
    shipping: () => "working" as const,
    pr_open: () => "done" as const,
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

const useChanges = (value: Mark) => {
  const [last, setLast] = useState(value);

  const [count, setCount] = useState(0);

  if (last !== value) {
    setLast(value);
    setCount((changes) => changes + 1);
  }

  return count;
};

export const StatusMark = ({ mark }: { mark: Mark }) => {
  const changed = useChanges(mark) > 0;

  return (
    <span
      className="status-mark"
      data-mark={mark}
      data-pop={changed || undefined}
      aria-label={mark}
      role="img"
    >
      {mark === "working" ? <Spinner key="spin" size={13} /> : null}
      {mark === "failed" || mark === "unseen" ? <span key={mark} className="dot" /> : null}
    </span>
  );
};

const shortRepo = (repo: string) => repo.split("/").at(-1) ?? repo;

const SessionRow = ({
  row,
  current,
  now,
  nested,
}: {
  row: Row;
  current: boolean;
  now: number;
  nested?: boolean;
}) => {
  const mark = markOf(row, current, now);

  const tone = slotToneOf(row, now);

  const known = useKnownPr(row.id);

  const pr = Ui.guards.pr_open(row.ui) || known !== undefined;

  const captain = row.kind === "captain";

  const forked = row.forkedFrom !== undefined && row.forkedFrom !== null;

  return (
    <Link
      to="/s/$sessionId"
      params={{ sessionId: row.id }}
      className={nested === true ? "session-row session-child pressable" : "session-row pressable"}
      data-mark={mark}
      data-session={row.id}
      data-rev={row.rev}
      data-fresh={row.rev === 0 || undefined}
      data-pulled={Ui.guards.pulled(row.ui) || undefined}
      data-captain={captain || undefined}
      data-forked={forked || undefined}
    >
      <StatusMark mark={mark} />
      <span
        className="title"
        data-untitled={row.title === null || undefined}
        title={row.title ?? row.prompt}
      >
        {captain ? <Icon name="bolt" size={11} className="captain-icon" /> : null}
        {forked ? <Icon name="fork" size={11} label="Fork" className="fork-icon" /> : null}
        {row.title ?? firstLine(row.prompt)}
      </span>
      <span className="slot" data-tone={tone} data-pr={known?.state}>
        {pr ? <Icon name="branch" size={11} /> : null}
        {slotOf(row, now)}
        {known === undefined ? null : <ChecksDot rollup={known.checksRollup} />}
      </span>
    </Link>
  );
};

const Fold = ({
  group,
  rows,
  boxes,
  current,
  now,
}: {
  group: Group;
  rows: Rows;
  boxes: Boxes;
  current: string | undefined;
  now: number;
}) => {
  const [all, setAll] = useState(false);

  const shown = all ? group.rows : group.rows.slice(0, SHOWN);

  const projectBoxes = boxesFor(boxes, group.repo);

  return (
    <details className="fold-group" open data-repo={group.repo}>
      <summary className="fold-toggle" title={group.repo}>
        <Icon name="chevronRight" size={12} className="fold-chevron" />
        <span className="fold-name">{shortRepo(group.repo)}</span>
        <span className="fold-count">{group.rows.length}</span>
        <Link
          to="/b/new"
          search={{ repo: group.repo }}
          className="fold-new pressable"
          aria-label={`New Box in ${group.repo}`}
          title={`New shared Box in ${group.repo}`}
          onClick={(event) => event.stopPropagation()}
        >
          <Icon name="columns" size={12} />
        </Link>
        <Link
          to="/new"
          search={{ repo: group.repo }}
          className="fold-new pressable"
          aria-label={`New session in ${group.repo}`}
          title={`New session in ${group.repo}`}
          onClick={(event) => event.stopPropagation()}
        >
          <Icon name="plus" size={13} />
        </Link>
      </summary>
      <div className="fold-rows">
        {projectBoxes.map((box) => (
          <Link
            key={box.id}
            to="/b/$boxId"
            params={{ boxId: box.id }}
            className="session-row box-row pressable"
            title={box.description || `${box.name} (${box.id})`}
          >
            <Icon name="columns" size={12} className="box-row-icon" />
            <span className="title mono">{box.name}</span>
            <span className="slot quiet tabular">:{box.port}</span>
          </Link>
        ))}
        {shown.map((row) => {
          const kids = childrenOf(rows, row.id);

          return (
            <div key={row.id} className="session-branch">
              <SessionRow row={row} current={row.id === current} now={now} />
              {kids.length > 0 ? (
                <div className="session-children">
                  {kids.map((child) => (
                    <SessionRow
                      key={child.id}
                      row={child}
                      current={child.id === current}
                      now={now}
                      nested
                    />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        {group.rows.length > SHOWN && !all ? (
          <button className="show-more" type="button" onClick={() => setAll(true)}>
            Show {group.rows.length - SHOWN} more
          </button>
        ) : null}
      </div>
    </details>
  );
};

const Sidebar = ({
  current,
  now,
  onSearch,
  onCollapse,
}: {
  current: string | undefined;
  now: number;
  onSearch: () => void;
  onCollapse: () => void;
}) => {
  const sessions = useSessions();

  const folds = groups(sessions.rows, sessions.projects);

  const settled = settledRoots(sessions.rows);

  const { pathname } = useLocation();

  const models = useModels(pathname !== "/settings");

  const { resolved, toggleTheme } = useTheme();

  const working = [...sessions.rows.values()].some(
    (row) => markOf(row, row.id === current, now) === "working",
  );

  const activeModels = signedIn(models.status);

  return (
    <aside className="sidebar" aria-label="Sessions">
      <div className="sidebar-top">
        <Link to="/" className="brand">
          <BrandMark working={working} />
          <span>raiden</span>
        </Link>
        <span className="list-connection" data-state={sessions.connection} aria-live="polite">
          {sessions.connection === "open" ? "" : sessions.connection}
        </span>
        <Link
          to="/settings"
          className="icon-button pressable mobile-only"
          aria-label="Settings"
          title="Settings"
        >
          <Icon name="settings" />
        </Link>
        <button
          type="button"
          className="icon-button pressable desktop-only"
          aria-label="Hide sidebar"
          title="Hide sidebar (⌘\)"
          onClick={onCollapse}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      <nav className="sidebar-tools" aria-label="Session controls">
        <div className="sidebar-field">
          <button type="button" className="sidebar-search pressable" onClick={onSearch}>
            <Icon name="search" size={14} />
            <span>Search…</span>
            <kbd>⌘K</kbd>
          </button>
        </div>
        <Link
          to="/new"
          search={{ repo: undefined }}
          className="sidebar-new pressable"
          aria-label="New session"
          title="New session"
          activeProps={{ "aria-current": "page" }}
        >
          <Icon name="plus" size={15} />
        </Link>
      </nav>
      <nav className="session-groups" data-scroll aria-label="Session list">
        {folds.map((group) => (
          <Fold
            key={group.repo}
            group={group}
            rows={sessions.rows}
            boxes={sessions.boxes}
            current={current}
            now={now}
          />
        ))}
        {sessions.loaded && folds.length === 0 && settled.length === 0 ? (
          <p className="sidebar-empty">No sessions yet. Start one and it shows up here.</p>
        ) : null}
        {settled.length > 0 ? (
          <details className="fold-group settled-group">
            <summary className="fold-toggle">
              <Icon name="chevronRight" size={12} className="fold-chevron" />
              <span className="fold-name">Settled</span>
              <span className="fold-count">{settled.length}</span>
            </summary>
            <div className="fold-rows">
              {settled.map((row) => (
                <SessionRow key={row.id} row={row} current={row.id === current} now={now} />
              ))}
            </div>
          </details>
        ) : null}
      </nav>
      <div className="sidebar-foot">
        <Link
          to="/settings"
          className="icon-button pressable"
          aria-label="Settings"
          title="Settings"
          data-route-active={pathname === "/settings" || undefined}
          activeProps={{ "aria-current": "page" }}
        >
          <Icon name="settings" size={15} />
        </Link>
        <button
          type="button"
          className="icon-button pressable"
          aria-label={resolved === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          title={resolved === "dark" ? "Light mode" : "Dark mode"}
          onClick={toggleTheme}
        >
          <Icon name={resolved === "dark" ? "sun" : "moon"} size={15} />
        </button>
        {activeModels.length > 0 ? (
          <Link to="/settings" className="sidebar-models" title={activeModels.join(" · ")}>
            <span className="sidebar-models-dot" aria-hidden="true" />
            <span className="sidebar-models-text">{activeModels.join(" · ")}</span>
          </Link>
        ) : null}
      </div>
    </aside>
  );
};

const Shell = () => {
  const { sessionId } = useParams({ strict: false });

  const { pathname } = useLocation();

  const { rows } = useSessions();

  const now = useNow();

  const [sidebar, setSidebar] = useState(storedSidebar);

  const [menu, setMenu] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebar ? "open" : "closed");
    } catch {
      return;
    }
  }, [sidebar]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setMenu((open) => !open);
      }

      if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
        event.preventDefault();
        setSidebar((open) => !open);
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closeMenu = useCallback(() => setMenu(false), []);

  const toggleSidebar = useCallback(() => setSidebar((open) => !open), []);

  const showSidebar = useCallback(() => setSidebar(true), []);

  const openSearch = useCallback(() => setMenu(true), []);

  const renderMark = useCallback(
    (id: string) => {
      const row = rows.get(id);

      return row === undefined ? null : (
        <StatusMark mark={markOf(row, row.id === sessionId, now)} />
      );
    },
    [rows, sessionId, now],
  );

  const formatAgo = useCallback((at: number) => ago(at, now), [now]);

  const route =
    sessionId === undefined
      ? pathname === "/new"
        ? "new"
        : pathname === "/settings"
          ? "settings"
          : "list"
      : "chat";

  return (
    <LayoutContext value={{ sidebar, showSidebar, toggleSidebar, search: openSearch }}>
      <div className="app" data-route={route} data-sidebar={sidebar ? "open" : "closed"}>
        <Sidebar
          current={sessionId}
          now={now}
          onSearch={openSearch}
          onCollapse={() => setSidebar(false)}
        />
        <div className="main">
          <Outlet />
        </div>
      </div>
      {menu ? (
        <CommandMenu
          sidebar={sidebar}
          onToggleSidebar={toggleSidebar}
          onClose={closeMenu}
          renderMark={renderMark}
          formatAgo={formatAgo}
        />
      ) : null}
    </LayoutContext>
  );
};

export const Layout = () => (
  <SessionsProvider>
    <Shell />
  </SessionsProvider>
);
