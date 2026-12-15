import { Link, Outlet, useMatches, useNavigate, useParams } from "@tanstack/react-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { deleteSession, settle } from "../protocol/client.ts";
import type { Row } from "../protocol/home.ts";
import {
  captainSubtitle,
  captainsOf,
  childrenOf,
  crewOf,
  displayName,
  groups,
  isRoot,
  orphaned,
  settledRoots,
} from "../protocol/list.ts";
import type { Boxes, Group, Rows } from "../protocol/list.ts";
import { subtitleText } from "../protocol/subtitle.ts";
import { blockersOf } from "../protocol/desk.ts";
import { Ui } from "../session/state.ts";
import { CaptainAvatar, CaptainIdentityMenu } from "./captain.tsx";
import { CommandMenu } from "./command-menu.tsx";
import { DotGrid, Icon } from "./icon.tsx";
import { glide, usePresence, useReorder, useRevisions } from "./motion.tsx";
import { usePopover } from "./popover.ts";
import { useKnownPr } from "./pr.tsx";
import { ChecksDot } from "./pr-parts.tsx";
import { PAGE, seenRev, SessionsProvider, useSessions } from "./sessions.tsx";
import { useTheme } from "./theme.ts";

const SHOWN = 5;

const TICK = 30_000;

const SIDEBAR_KEY = "raiden:sidebar";

const ROUTES = {
  "/": "list",
  "/new": "new",
  "/s/$sessionId": "chat",
  "/b/new": "new",
  "/b/$boxId": "chat",
  "/settings": "settings",
  "/desk": "settings",
} as const;

const usePage = () => useMatches({ select: (matches) => matches.at(-1)?.fullPath }) ?? "/";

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

export type Mark = "working" | "failed" | "unseen" | "waiting" | "quiet";

const FAILURES = {
  clone: "Clone failed",
  sign_in: "Sign in again",
  blocked: "Blocked",
  run: "Turn failed",
  ship: "Hand-off failed",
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

  return days < 7 ? `${days}d` : `${Math.round(days / 7)}w`;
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
    waiting: () => "waiting" as const,
    shipping: () => "working" as const,
    pr_open: () => "quiet" as const,
    pulled: () => "quiet" as const,
    resuming: () => "working" as const,
    error: () => "failed" as const,
    deleted: () => "quiet" as const,
  });

const STUCK = ["sign_in", "blocked"] as const;

export const needsOwner = (
  row: Row,
  crew: ReadonlyArray<Row>,
  current: string | undefined,
  now: number,
) => {
  const unread = row.id !== current && row.rev > seenRev(row.id);

  const root = isRoot(row);

  return Ui.match(row.ui, {
    new: () => false,
    cloning: () => false,
    ready: () => false,
    running_turn: () => false,
    running_command: () => false,
    settled: () => root && unread && crew.every((each) => markOf(each, false, now) !== "working"),
    waiting: () => true,
    shipping: () => false,
    pr_open: () => false,
    pulled: () => false,
    resuming: () => false,
    error: ({ cause }) => unread && (root || STUCK.some((each) => each === cause)),
    deleted: () => false,
  });
};

const slotToneOf = (row: Row, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? ("failed" as const) : ("quiet" as const)),
    cloning: () => "working" as const,
    ready: () => "quiet" as const,
    running_turn: () => "quiet" as const,
    running_command: () => "working" as const,
    settled: () => "quiet" as const,
    waiting: () => "waiting" as const,
    shipping: () => "working" as const,
    pr_open: ({ merged }) => (merged === true ? ("merged" as const) : ("done" as const)),
    pulled: () => "quiet" as const,
    resuming: () => "working" as const,
    error: () => "failed" as const,
    deleted: () => "quiet" as const,
  });

export const slotOf = (row: Row, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? "Not started" : ago(row.updated, now)),
    cloning: () => "Cloning",
    ready: () => ago(row.updated, now),
    running_turn: () => ago(row.updated, now),
    running_command: (running) => running.command,
    settled: () => ago(row.updated, now),
    waiting: () => "Waiting on you",
    shipping: () => "Handing off",
    pr_open: ({ number, merged }) => (merged === true ? "Merged" : `#${number}`),
    pulled: (pulled) => `↓ ${pulled.machine}`,
    resuming: () => "Resuming",
    error: (error) => FAILURES[error.cause],
    deleted: () => "Deleted",
  });

export const StatusMark = ({ mark }: { mark: Mark }) => {
  const changed = useRevisions(mark) > 0;

  return (
    <span
      className="status-mark"
      data-mark={mark}
      data-pop={changed || undefined}
      aria-label={mark === "waiting" ? "needs you" : mark}
      role="img"
    >
      {mark === "working" ? <DotGrid key="dots" size={12} tone="working" /> : null}
      {mark === "failed" || mark === "unseen" || mark === "waiting" ? (
        <span key={mark} className="dot" />
      ) : null}
    </span>
  );
};

export const shortRepo = (repo: string) => repo.split("/").at(-1) ?? repo;

const branched = (row: Row) => row.forkedFrom !== undefined && row.forkedFrom !== null;

const rowData = (row: Row, mark: Mark) =>
  ({
    "data-mark": mark,
    "data-session": row.id,
    "data-rev": row.rev,
    "data-fresh": row.rev === 0 || undefined,
    "data-pulled": Ui.guards.pulled(row.ui) || undefined,
    "data-captain": row.kind === "captain" || undefined,
    "data-forked": branched(row) || undefined,
    "data-tier": row.kind === "subagent" ? "subagent" : "thread",
  }) as const;

const sidebarMark = (
  row: Row,
  crew: ReadonlyArray<Row>,
  current: string | undefined,
  now: number,
) => {
  const mark = markOf(row, row.id === current, now);

  return mark === "unseen" && !needsOwner(row, crew, current, now) ? ("quiet" as const) : mark;
};

const useFlash = (mark: Mark) =>
  (useRevisions(mark === "failed") > 0 && mark === "failed") || undefined;

const SessionRow = ({
  row,
  crew,
  current,
  now,
  nested,
}: {
  row: Row;
  crew: ReadonlyArray<Row>;
  current: string | undefined;
  now: number;
  nested?: boolean;
}) => {
  const mark = sidebarMark(row, crew, current, now);

  const tone = slotToneOf(row, now);

  const known = useKnownPr(row.id);

  const pr = Ui.guards.pr_open(row.ui) || known !== undefined;

  const merged = Ui.guards.pr_open(row.ui) && row.ui.merged === true;

  const quiet = mark === "quiet";

  const flash = useFlash(mark);

  return (
    <Link
      to="/s/$sessionId"
      params={{ sessionId: row.id }}
      data-flash={flash}
      className={nested === true ? "session-row session-child pressable" : "session-row pressable"}
      {...rowData(row, mark)}
    >
      {quiet && nested === true ? (
        <span className="tier-mark" aria-hidden="true">
          <Icon name={row.kind === "subagent" ? "scout" : "thread"} size={13} />
        </span>
      ) : (
        <StatusMark mark={mark} />
      )}
      <span
        className="title"
        data-untitled={row.title === null || undefined}
        title={row.title ?? row.prompt}
      >
        {branched(row) ? <Icon name="fork" size={11} label="Fork" className="fork-icon" /> : null}
        {displayName(row)}
      </span>
      <span className="slot" data-tone={tone} data-pr={merged ? "merged" : known?.state}>
        {pr ? <Icon name={merged ? "check" : "branch"} size={11} /> : null}
        {slotOf(row, now)}
        {known === undefined || merged ? null : <ChecksDot rollup={known.checksRollup} />}
      </span>
    </Link>
  );
};

const subtitleOf = (row: Row, crew: ReadonlyArray<Row>, now: number, latest: Row | undefined) => {
  const current =
    subtitleText(row.activity) ||
    (latest === undefined
      ? undefined
      : subtitleText(latest.activity) ||
        (latest.id === row.id ? undefined : subtitleText(displayName(latest))) ||
        "Working");

  const topic = current || captainSubtitle(row, crew) || "No messages yet";

  return Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? "Not started" : topic),
    cloning: () => "Cloning",
    ready: () => topic,
    running_turn: () => topic,
    running_command: () => topic,
    settled: () => topic,
    waiting: ({ question }) => `Waiting on you: ${question}`,
    shipping: () => "Handing off",
    pr_open: ({ number, merged }) =>
      current || (merged === true ? `Merged #${number}` : `Pull request #${number}`),
    pulled: (pulled) => `Pulled to ${pulled.machine}`,
    resuming: () => "Resuming",
    error: (error) => FAILURES[error.cause],
    deleted: () => topic,
  });
};

export const CaptainDetails = ({
  row,
  crew,
  now,
}: {
  row: Row;
  crew: ReadonlyArray<Row>;
  now: number;
}) => {
  const [latest] = [row, ...crew]
    .filter((each) => each.settled !== true && markOf(each, true, now) === "working")
    .toSorted((a, b) => b.updated - a.updated);

  const subtitle = subtitleOf(row, crew, now, latest);

  return (
    <>
      <span className="captain-text">
        <span className="captain-name">
          <span
            className="title"
            data-untitled={row.title === null || undefined}
            title={displayName(row)}
          >
            {displayName(row)}
          </span>
        </span>
      </span>
      <span className="captain-side">
        <span className="captain-age tabular">{ago(row.updated, now)}</span>
        <span className="captain-signals">
          {latest !== undefined ? (
            <span className="captain-working">
              <DotGrid size={10} tone="working" /> Working
            </span>
          ) : null}
        </span>
      </span>
      <span
        className="captain-sub"
        data-failed={markOf(row, true, now) === "failed" || undefined}
        title={subtitle}
      >
        {subtitle}
      </span>
    </>
  );
};

const CaptainRow = ({
  row,
  crew,
  current,
  now,
  travels,
  onPick,
}: {
  row: Row;
  crew: ReadonlyArray<Row>;
  current: string | undefined;
  now: number;
  travels: boolean;
  onPick: () => void;
}) => {
  const mark = sidebarMark(row, crew, current, now);

  const flash = useFlash(mark);

  const navigate = useNavigate();

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();

  const toggleSettled = async () => {
    setSaving(true);
    setError(undefined);

    try {
      await settle({ ...PAGE, session: row.id }, row.settled !== true);
    } catch (error_) {
      setError(String(error_));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setDeleting(true);
    setError(undefined);

    try {
      const result = await deleteSession({ ...PAGE, session: row.id });

      if (current !== undefined && result.removed.includes(current)) {
        await navigate({ to: "/" });
      }
    } catch (error_) {
      setError(String(error_));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <div className="captain-branch-head">
        <Link
          to="/s/$sessionId"
          params={{ sessionId: row.id }}
          className="session-row captain-row pressable"
          data-flash={flash}
          onClick={onPick}
          {...rowData(row, mark)}
        >
          <CaptainAvatar id={row.id} avatar={row.avatar} travels={travels} />
          <CaptainDetails row={row} crew={crew} now={now} />
        </Link>
        <div className="captain-branch-edit">
          <CaptainIdentityMenu
            row={row}
            onToggleSettled={() => void toggleSettled()}
            settling={saving}
            onDelete={() => void remove()}
            deleting={deleting}
          />
        </div>
      </div>
      {error === undefined ? null : (
        <div className="notice" role="alert" data-tone="error">
          {error}
        </div>
      )}
    </>
  );
};

const Children = ({
  rows,
  parent,
  current,
  now,
}: {
  rows: Rows;
  parent: string;
  current: string | undefined;
  now: number;
}) => {
  const [all, setAll] = useState(false);

  const children = childrenOf(rows, parent);

  const kids = children.filter((kid) => kid.settled !== true);

  const settled = children.filter((kid) => kid.settled === true);

  if (children.length === 0) {
    return null;
  }

  const containsCurrent = (kid: Row) =>
    kid.id === current || crewOf(rows, kid.id).some((member) => member.id === current);

  const open = all || kids.slice(SHOWN).some(containsCurrent);

  const branch = (kid: Row) => (
    <div key={kid.id} className="session-branch" data-tier={kid.kind}>
      <SessionRow row={kid} crew={crewOf(rows, kid.id)} current={current} now={now} nested />
      {containsCurrent(kid) ? (
        <Children rows={rows} parent={kid.id} current={current} now={now} />
      ) : null}
    </div>
  );

  return (
    <div className="session-children">
      {(open ? kids : kids.slice(0, SHOWN)).map(branch)}
      {open || kids.length <= SHOWN ? null : (
        <button className="show-more" type="button" onClick={() => setAll(true)}>
          Show {kids.length - SHOWN} more
        </button>
      )}
      {settled.length === 0 ? null : (
        <details className="fold-group crew-settled" open={settled.some(containsCurrent)}>
          <summary className="fold-toggle">
            <Icon name="chevronRight" size={12} className="fold-chevron" />
            <span className="fold-name">Settled</span>
            <span className="fold-count">{settled.length}</span>
          </summary>
          {settled.map(branch)}
        </details>
      )}
    </div>
  );
};

const Fold = ({
  group,
  rows,
  current,
  now,
}: {
  group: Group;
  rows: Rows;
  current: string | undefined;
  now: number;
}) => {
  const [all, setAll] = useState(false);

  const shown = all ? group.rows : group.rows.slice(0, SHOWN);

  return (
    <details className="fold-group" open data-repo={group.repo}>
      <summary className="fold-toggle" title={group.repo}>
        <Icon name="chevronRight" size={12} className="fold-chevron" />
        <span className="fold-name">{shortRepo(group.repo)}</span>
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
        <span className="fold-count">{group.rows.length}</span>
      </summary>
      <div className="fold-rows">
        {shown.map((row) => (
          <div key={row.id} className="session-branch">
            <SessionRow row={row} crew={crewOf(rows, row.id)} current={current} now={now} />
            <Children rows={rows} parent={row.id} current={current} now={now} />
          </div>
        ))}
        {group.rows.length > SHOWN && !all ? (
          <button className="show-more" type="button" onClick={() => setAll(true)}>
            Show {group.rows.length - SHOWN} more
          </button>
        ) : null}
      </div>
    </details>
  );
};

const SidebarMenu = ({ onCollapse }: { onCollapse: () => void }) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const { resolved, toggleTheme } = useTheme();

  const pick = (run: () => void) => () => {
    setOpen(false);
    run();
  };

  return (
    <div className="popover" ref={rootRef}>
      <button
        type="button"
        className="round-button pressable"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      {mounted ? (
        <div className="popover-menu" data-align="end" role="menu" {...menu}>
          <button
            type="button"
            role="menuitem"
            className="popover-item"
            onClick={pick(() => glide("theme", toggleTheme))}
          >
            <Icon name={resolved === "dark" ? "sun" : "moon"} size={15} />
            <span>{resolved === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
          <Link
            to="/b/new"
            search={{ repo: undefined }}
            role="menuitem"
            className="popover-item"
            onClick={() => setOpen(false)}
          >
            <Icon name="box" size={15} /> New Box
          </Link>
          <button
            type="button"
            role="menuitem"
            className="popover-item desktop-only"
            onClick={pick(onCollapse)}
          >
            <Icon name="sidebar" size={15} />
            <span>Hide sidebar</span>
            <kbd>⌘\</kbd>
          </button>
        </div>
      ) : null}
    </div>
  );
};

export const BoxesSection = ({ boxes }: { boxes: Boxes }) => {
  const shown = [...boxes.values()].toSorted(
    (a, b) => a.repo.localeCompare(b.repo) || a.name.localeCompare(b.name),
  );

  return (
    <section className="boxes-section" aria-labelledby="sidebar-boxes">
      <div className="sidebar-section boxes-head">
        <h3 id="sidebar-boxes">Boxes</h3>
        <Link
          to="/b/new"
          search={{ repo: undefined }}
          className="boxes-new pressable"
          aria-label="New Box"
          title="New Box"
        >
          <Icon name="plus" size={13} />
        </Link>
      </div>
      {shown.map((box) => (
        <Link
          key={box.id}
          to="/b/$boxId"
          params={{ boxId: box.id }}
          className="session-row box-row pressable"
        >
          <Icon name="box" size={13} className="box-row-icon" />
          <span className="title mono" title={box.description || box.name}>
            {box.name}
          </span>
          <span className="slot" title={[box.repo, ...box.projects].join(", ")}>
            <span className="box-row-repo">{shortRepo(box.repo)}</span>
            {box.projects.length === 0 ? null : (
              <span className="box-row-shared">{` +${box.projects.length}`}</span>
            )}
          </span>
        </Link>
      ))}
    </section>
  );
};

const WAKING = [0, 1, 2] as const;

const Waking = ({ lost }: { lost: boolean }) => (
  <div className="waking" data-lost={lost || undefined}>
    {WAKING.map((each) => (
      <div key={each} className="waking-row" aria-hidden="true">
        <span className="waking-avatar" />
        <span className="waking-lines">
          <span />
          <span />
        </span>
      </div>
    ))}
    {lost ? <p className="waking-note">Can’t reach raiden. Retrying…</p> : null}
  </div>
);

const useArriving = (loaded: boolean) => {
  const [arriving, setArriving] = useState(!loaded);

  useEffect(() => {
    if (!loaded) {
      return;
    }

    const timer = setTimeout(() => setArriving(false), 900);

    return () => clearTimeout(timer);
  }, [loaded]);

  return arriving;
};

export const ViewSwitch = ({ asking }: { asking: number }) => {
  const route = useMatches().at(-1)?.pathname ?? "/";

  const navRef = useRef<HTMLElement>(null);

  const thumbRef = useRef<HTMLSpanElement>(null);

  const placed = useRef(false);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const thumb = thumbRef.current;

    if (nav === null || thumb === null) {
      return;
    }

    const active = nav.querySelector<HTMLElement>('[aria-current="page"]');

    if (active === null) {
      thumb.style.opacity = "0";
      placed.current = false;

      return;
    }

    if (!placed.current) {
      thumb.style.transition = "none";
    }

    thumb.style.opacity = "1";
    thumb.style.width = `${active.offsetWidth}px`;
    thumb.style.transform = `translateX(${active.offsetLeft - 2}px)`;

    if (!placed.current) {
      void thumb.offsetWidth;
      thumb.style.transition = "";
      placed.current = true;
    }
  }, [route, asking]);

  return (
    <nav ref={navRef} className="segmented sidebar-tabs" aria-label="Views">
      <span ref={thumbRef} className="segmented-thumb" aria-hidden="true" />
      <Link
        to="/"
        className="segmented-option pressable"
        title="Home (gh)"
        activeOptions={{ exact: true }}
        activeProps={{ "aria-current": "page" }}
      >
        <Icon name="helm" size={15} /> Home
      </Link>
      <Link
        to="/desk"
        className="segmented-option pressable"
        aria-label={asking > 0 ? `Desk, ${asking} waiting` : "Desk"}
        title={asking > 0 ? `${asking} waiting on you (gd)` : "Desk (gd)"}
        activeProps={{ "aria-current": "page" }}
      >
        <Icon name="list" size={16} /> Desk
        {asking > 0 ? <span className="sidebar-tab-count">{asking}</span> : null}
      </Link>
    </nav>
  );
};

export const Sidebar = ({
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

  const arriving = useArriving(sessions.loaded);

  const list = useReorder(sessions.rows);

  const [traveler, setTraveler] = useState(current);

  if (current !== undefined && current !== traveler) {
    setTraveler(current);
  }

  const captains = captainsOf(sessions.rows);

  const folds = groups(sessions.rows, sessions.projects).flatMap((group) => {
    const threads = group.rows.filter((row) => row.kind !== "captain");

    return threads.length === 0 ? [] : [{ ...group, rows: threads }];
  });

  const settled = settledRoots(sessions.rows);

  const blockers = blockersOf(sessions.rows);

  const asking = blockers.length;

  const [oldest] = blockers;

  return (
    <aside className="sidebar" aria-label="Sessions">
      <div className="sidebar-top">
        <Link
          to="/new"
          search={{ repo: undefined }}
          className="sidebar-new pressable"
          aria-label="New session"
          title="New session"
          activeProps={{ "aria-current": "page" }}
        >
          <Icon name="plus" size={16} /> New session
        </Link>
        <span
          className="list-connection"
          data-state={sessions.connection}
          title={sessions.connection === "open" ? undefined : "Reconnecting"}
          aria-live="polite"
        >
          <span className="sr-only">
            {sessions.connection === "open" ? "" : sessions.connection}
          </span>
        </span>
        <SidebarMenu onCollapse={onCollapse} />
      </div>

      <nav
        className="session-groups"
        data-scroll
        data-arriving={arriving || undefined}
        aria-label="Session list"
        ref={list}
      >
        {sessions.loaded ? null : <Waking lost={sessions.connection === "reconnecting"} />}
        {oldest === undefined ? null : (
          <Link
            to="/desk"
            search={{ item: oldest.id }}
            className="sidebar-waiting mobile-only-block pressable"
          >
            <span className="sidebar-waiting-head">
              <span className="sidebar-tab-count">{asking}</span>
              <span>Waiting on you</span>
              <Icon name="chevronRight" size={14} />
            </span>
            <span className="sidebar-waiting-question">
              {oldest.kind === "ask" ? oldest.ask.question : "Recovery needed"}
            </span>
            <span className="sidebar-waiting-from">{displayName(oldest.row)}</span>
          </Link>
        )}
        {captains.length === 0 ? null : (
          <div className="captain-list">
            {captains.map((captain) => (
              <div key={captain.id} className="session-branch" data-tier="captain">
                <CaptainRow
                  row={captain}
                  crew={crewOf(sessions.rows, captain.id)}
                  current={current}
                  now={now}
                  travels={captain.id === traveler}
                  onPick={() => setTraveler(captain.id)}
                />
                {current === captain.id ||
                crewOf(sessions.rows, captain.id).some((kid) => kid.id === current) ? (
                  <Children rows={sessions.rows} parent={captain.id} current={current} now={now} />
                ) : null}
              </div>
            ))}
          </div>
        )}
        {sessions.loaded && captains.length === 0 ? (
          <Link
            to="/new"
            search={{ repo: undefined, kind: "captain" }}
            className="captain-empty pressable"
          >
            <span className="captain-empty-mark">
              <Icon name="helm" size={18} />
            </span>
            <span className="captain-text">
              <span className="captain-name">Add a Captain</span>
              <span className="captain-sub">Runs a crew of threads for you</span>
            </span>
          </Link>
        ) : null}
        {folds.map((group) => (
          <Fold key={group.repo} group={group} rows={sessions.rows} current={current} now={now} />
        ))}
        {settled.length > 0 ? (
          <details className="fold-group settled-group">
            <summary className="fold-toggle">
              <Icon name="chevronRight" size={12} className="fold-chevron" />
              <span className="fold-name">Settled</span>
              <span className="fold-count">{settled.length}</span>
            </summary>
            <div className="fold-rows">
              {settled.map((row) => (
                <div key={row.id} className="session-branch">
                  {row.kind === "captain" ? (
                    <>
                      <CaptainRow
                        row={row}
                        crew={crewOf(sessions.rows, row.id)}
                        current={current}
                        now={now}
                        travels={row.id === traveler}
                        onPick={() => setTraveler(row.id)}
                      />
                      {current === row.id ||
                      crewOf(sessions.rows, row.id).some((kid) => kid.id === current) ? (
                        <Children
                          rows={sessions.rows}
                          parent={row.id}
                          current={current}
                          now={now}
                        />
                      ) : null}
                    </>
                  ) : (
                    <SessionRow
                      row={row}
                      crew={crewOf(sessions.rows, row.id)}
                      current={current}
                      now={now}
                    />
                  )}
                </div>
              ))}
            </div>
          </details>
        ) : null}
        {sessions.loaded && sessions.boxes.size > 0 ? (
          <BoxesSection boxes={sessions.boxes} />
        ) : null}
      </nav>
      <div className="sidebar-foot">
        <ViewSwitch asking={asking} />
        <div className="sidebar-foot-actions">
          <Link
            to="/settings"
            className="round-button pressable"
            aria-label="Settings"
            title="Settings"
          >
            <Icon name="settings" />
          </Link>
          <button
            type="button"
            className="round-button pressable"
            aria-label="Search"
            title="Search (⌘K)"
            onClick={onSearch}
          >
            <Icon name="search" />
          </button>
        </div>
      </div>
    </aside>
  );
};

const CHORD_MS = 700;

const editingNow = () =>
  document.activeElement?.matches("input, textarea, select, [contenteditable='true']") === true;

const Shell = () => {
  const { sessionId } = useParams({ strict: false });

  const navigate = useNavigate();

  const page = usePage();

  const { rows } = useSessions();

  const now = useNow();

  const [sidebar, setSidebar] = useState(storedSidebar);

  const [menu, setMenu] = useState(false);

  const settling = useRef(false);

  const palette = usePresence(menu);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebar ? "open" : "closed");
    } catch {
      return;
    }
  }, [sidebar]);

  useEffect(() => {
    let chordTimer: ReturnType<typeof setTimeout> | undefined;

    let waitingForSecond = false;

    const clearChord = () => {
      waitingForSecond = false;
      clearTimeout(chordTimer);
      chordTimer = undefined;
    };

    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        clearChord();
        event.preventDefault();
        setMenu((open) => !open);

        return;
      }

      if (event.key === "Escape") {
        clearChord();
        setMenu(false);

        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
        clearChord();
        event.preventDefault();
        setSidebar((open) => !open);

        return;
      }

      if (
        menu ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat ||
        editingNow() ||
        document.querySelector("dialog[open]") !== null
      ) {
        clearChord();

        return;
      }

      if (waitingForSecond) {
        clearChord();

        if (event.key === "d") {
          event.preventDefault();
          event.stopImmediatePropagation();
          void navigate({ to: "/desk" });
        } else if (event.key === "h") {
          event.preventDefault();
          event.stopImmediatePropagation();
          void navigate({ to: "/" });
        } else if (event.key === "s" && sessionId !== undefined) {
          const active = rows.get(sessionId);

          if (active !== undefined && active.kind !== "subagent" && !settling.current) {
            event.preventDefault();
            event.stopImmediatePropagation();
            settling.current = true;
            void settle({ ...PAGE, session: active.id }, active.settled !== true).finally(() => {
              settling.current = false;
            });
          }
        }

        return;
      }

      if (event.key === "g") {
        waitingForSecond = true;
        chordTimer = setTimeout(clearChord, CHORD_MS);
      }
    };

    window.addEventListener("keydown", onKey, true);

    return () => {
      clearChord();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu, navigate, rows, sessionId]);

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

  const route = ROUTES[page];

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
      {palette.mounted ? (
        <CommandMenu
          state={palette.state}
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
