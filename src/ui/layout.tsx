import { McpRequests } from "./mcp.tsx";
import { Match } from "effect";
import { Link, Outlet, useMatches, useNavigate, useParams } from "@tanstack/react-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { answerAsk, deleteSession, settle } from "../protocol/client.ts";
import type { Row, Spend } from "../protocol/home.ts";
import {
  ago,
  sidebarBoxes,
  captainsOf,
  childrenOf,
  crewOf,
  crewSpend,
  displayName,
  groups,
  isRoot,
  orphaned,
  settledRoots,
  spentLabel,
} from "../protocol/list.ts";
import type { Boxes, Group, Rows } from "../protocol/list.ts";
import { blockersOf, chainOf, deskItemId, needsReview } from "../protocol/desk.ts";
import type { Blocker, Brief } from "../protocol/desk.ts";
import { slotOf, slotToneOf, subtitleOf } from "../protocol/sidebar.ts";
import { Ui } from "../session/state.ts";
import { CaptainAvatar, CaptainIdentityMenu } from "./captain.tsx";
import { CommandMenu } from "./command-menu.tsx";
import { DotGrid, Icon } from "./icon.tsx";
import { glide, usePresence, useStableOrder, useRevisions } from "./motion.tsx";
import { usePopover } from "./popover.ts";
import { useKnownPr } from "./pr.tsx";
import { ChecksDot } from "./pr-parts.tsx";
import {
  DeskContext,
  useDeskData,
  PAGE,
  resurfacedFirst,
  seenRev,
  SessionsProvider,
  useSessions,
} from "./sessions.tsx";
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
  "/automations": "settings",
} as const;

const usePage = () => useMatches({ select: (matches) => matches.at(-1)?.fullPath }) ?? "/";

type AttentionItem =
  | Blocker
  | { readonly kind: "brief"; readonly id: string; readonly brief: Brief };

const attentionCount = (blockers: ReadonlyArray<Blocker>, reviews: number | undefined) =>
  blockers.length + (reviews ?? 0);

type LayoutState = {
  readonly answer: typeof answerAsk;
  readonly answers: ReadonlyMap<string, "sending" | "sent">;
  readonly blockers: ReadonlyArray<Blocker>;
  readonly attention: number;
  readonly nextAttention: AttentionItem | undefined;
  readonly sidebar: boolean;
  readonly showSidebar: () => void;
  readonly toggleSidebar: () => void;
  readonly search: () => void;
  readonly openBoxes: () => void;
};

const LayoutContext = createContext<LayoutState>({
  blockers: [],
  attention: 0,
  nextAttention: undefined,
  answer: answerAsk,
  answers: new Map(),
  sidebar: true,
  showSidebar: () => undefined,
  toggleSidebar: () => undefined,
  search: () => undefined,
  openBoxes: () => undefined,
});

export const useLayout = () => useContext(LayoutContext);

export const useQuestionId = (row: Row | undefined) => {
  const { answers } = useLayout();

  if (row === undefined || !Ui.guards.waiting(row.ui)) {
    return;
  }

  const id = deskItemId(row.id, row.ui.call ?? row.rev);

  return answers.get(id) === "sent" ? undefined : id;
};

export const useAnswer = (session: string, call: string | undefined) => {
  const { answer, answers } = useLayout();

  return {
    answer,
    busy: call !== undefined && answers.get(deskItemId(session, call)) === "sending",
  };
};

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

export { ago, slotOf };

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

export const CaptainDetails = ({
  row,
  crew,
  now,
  spend = null,
}: {
  row: Row;
  crew: ReadonlyArray<Row>;
  now: number;
  spend?: Spend | null;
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
        <span className="captain-age tabular">
          {spend === null || spend.dollars === 0 ? null : (
            <span title="Spent by this Captain and its crew">{spentLabel(spend)} · </span>
          )}
          {ago(row.updated, now)}
        </span>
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
        data-waiting={Ui.guards.waiting(row.ui) || undefined}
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
  spend,
  current,
  now,
  travels,
  onPick,
}: {
  row: Row;
  crew: ReadonlyArray<Row>;
  spend: Spend | null;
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
          <CaptainDetails row={row} crew={crew} now={now} spend={spend} />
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

  const children = useStableOrder(childrenOf(rows, parent), (row) => row.id);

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

  const ordered = useStableOrder(group.rows, (row) => row.id);
  const active = current === undefined ? undefined : rows.get(current);
  const root = active && chainOf(rows, active)[0]?.id;

  const shown =
    all || ordered.slice(SHOWN).some((row) => row.id === root) ? ordered : ordered.slice(0, SHOWN);

  return (
    <details className="fold-group" open data-repo={group.repo}>
      <summary className="fold-toggle" title={group.repo ?? "No project"}>
        <Icon name="chevronRight" size={12} className="fold-chevron" />
        <span className="fold-name">
          {group.repo === null ? "No project" : shortRepo(group.repo)}
        </span>
        <Link
          to="/new"
          search={{ repo: group.repo ?? "" }}
          className="fold-new pressable"
          aria-label={
            group.repo === null ? "New session without a project" : `New session in ${group.repo}`
          }
          title={
            group.repo === null ? "New session without a project" : `New session in ${group.repo}`
          }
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
        {shown.length < group.rows.length ? (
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

export const BoxesPicker = ({ boxes, onClose }: { boxes: Boxes; onClose: () => void }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  const shown = sidebarBoxes(boxes).filter((box) =>
    [box.name, box.description, box.repo, ...box.projects].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );

  useLayoutEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("input")?.focus({ preventScroll: true });
  }, []);

  return (
    <dialog
      ref={dialog}
      className="visual-viewer boxes-picker"
      aria-label="Boxes"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          dialog.current?.close();
        }
      }}
    >
      <div className="visual-viewer-head">
        <h2>Boxes</h2>
        <span className="desk-spacer" />
        <Link
          to="/b/new"
          search={{ repo: undefined }}
          onClick={onClose}
          className="button pressable"
          aria-label="New Box"
          title="New Box"
        >
          <Icon name="plus" size={13} /> New Box
        </Link>
        <button
          type="button"
          className="icon-button"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="x" />
        </button>
      </div>
      <input
        type="search"
        aria-label="Find a Box or project"
        placeholder="Find a Box or project…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            dialog.current?.querySelector<HTMLAnchorElement>(".box-row")?.click();
          }
        }}
      />
      <div className="visual-viewer-body">
        {shown.length === 0 ? (
          <p className="quiet">{needle ? "No matching Boxes" : "No Boxes yet"}</p>
        ) : null}
        {shown.map((box) => (
          <Link
            key={box.id}
            to="/b/$boxId"
            params={{ boxId: box.id }}
            onClick={onClose}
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
      </div>
    </dialog>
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

const MobileTabs = ({ asking }: { asking: number }) => (
  <nav className="mobile-tabs mobile-only" aria-label="Views">
    <Link to="/" activeOptions={{ exact: true }} viewTransition={false}>
      <Icon name="home" size={24} />
      Home
    </Link>
    <Link
      to="/desk"
      aria-label={asking > 0 ? `Desk, ${asking} waiting` : "Desk"}
      viewTransition={false}
    >
      <span className="mobile-desk-icon">
        <Icon name="inbox" size={24} />
        {asking > 0 ? (
          <span className="sidebar-tab-count">{asking > 99 ? "99+" : asking}</span>
        ) : null}
      </span>
      Desk
    </Link>
    <Link to="/settings" viewTransition={false}>
      <Icon name="settings" size={24} />
      Settings
    </Link>
  </nav>
);

const ViewSwitch = ({ asking }: { asking: number }) => {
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
  blockers,
  current,
  now,
  onSearch,
  onCollapse,
}: {
  blockers: ReadonlyArray<Blocker>;
  current: string | undefined;
  now: number;
  onSearch: () => void;
  onCollapse: () => void;
}) => {
  const sessions = useSessions();

  const arriving = useArriving(sessions.loaded);

  const { nextAttention, openBoxes } = useLayout();
  const { boxId } = useParams({ strict: false });

  const [traveler, setTraveler] = useState(current);

  if (current !== undefined && current !== traveler) {
    setTraveler(current);
  }

  const captains = useStableOrder(captainsOf(sessions.rows), (row) => row.id);

  const folds = useStableOrder(
    groups(sessions.rows, sessions.projects).flatMap((group) => {
      const threads = group.rows.filter((row) => row.kind !== "captain");

      return threads.length === 0 ? [] : [{ ...group, rows: threads }];
    }),
    (group) => group.repo ?? "",
  );

  const settled = useStableOrder(settledRoots(sessions.rows), (row) => row.id);

  const asking = attentionCount(blockers, sessions.reviews);
  const next = nextAttention ?? blockers[0];
  const source = next?.kind === "brief" ? sessions.rows.get(next.brief.session) : next?.row;

  const waitingTitle = Match.value(next).pipe(
    Match.when({ kind: "ask" }, ({ question }) => question),
    Match.when({ kind: "brief" }, ({ brief }) => brief.title),
    Match.when({ kind: "failure" }, () => "Recovery needed"),
    Match.orElse(() => "Review ready"),
  );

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
        <button
          type="button"
          className="icon-button pressable mobile-only"
          aria-label="Search"
          onClick={onSearch}
        >
          <Icon name="search" size={19} />
        </button>
        <SidebarMenu onCollapse={onCollapse} />
      </div>

      <nav
        className="session-groups"
        data-scroll
        data-arriving={arriving || undefined}
        aria-label="Session list"
      >
        {sessions.loaded ? null : <Waking lost={sessions.connection === "reconnecting"} />}
        {asking === 0 ? null : (
          <Link
            to="/desk"
            search={{ item: next?.id }}
            className="sidebar-waiting mobile-only-block pressable"
          >
            <span className="sidebar-waiting-head">
              <span className="sidebar-tab-count">{asking}</span>
              <span>Waiting on you</span>
              <Icon name="chevronRight" size={14} />
            </span>
            <span className="sidebar-waiting-question">{waitingTitle}</span>
            {source === undefined ? null : (
              <span className="sidebar-waiting-from">{displayName(source)}</span>
            )}
          </Link>
        )}
        {captains.length === 0 ? null : (
          <div className="captain-list">
            {captains.map((captain) => (
              <div key={captain.id} className="session-branch" data-tier="captain">
                <CaptainRow
                  row={captain}
                  crew={crewOf(sessions.rows, captain.id)}
                  spend={crewSpend(sessions.rows, captain.id)}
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
          <Fold
            key={group.repo ?? ""}
            group={group}
            rows={sessions.rows}
            current={current}
            now={now}
          />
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
                        spend={crewSpend(sessions.rows, row.id)}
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
      </nav>
      <button
        type="button"
        className="boxes-launch pressable"
        onClick={openBoxes}
        aria-haspopup="dialog"
        data-active={boxId !== undefined || undefined}
      >
        <Icon name="box" size={16} className="box-row-icon" />
        Boxes
        <span className="fold-count">{sessions.boxes.size}</span>
        <Icon name="chevronRight" size={13} />
      </button>
      <div className="sidebar-foot desktop-only">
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
  useLayoutEffect(() => {
    const viewport = window.visualViewport;

    if (!viewport) {
      return;
    }

    const resize = () => {
      const style = document.documentElement.style;

      if (viewport.scale === 1 && viewport.height < window.innerHeight - 1) {
        style.setProperty("--visible-height", viewport.height + "px");
      } else {
        style.removeProperty("--visible-height");
      }
    };

    resize();
    viewport.addEventListener("resize", resize);

    return () => {
      viewport.removeEventListener("resize", resize);
      document.documentElement.style.removeProperty("--visible-height");
    };
  }, []);

  const { sessionId } = useParams({ strict: false });

  const navigate = useNavigate();

  const page = usePage();

  const { rows, reviews, boxes, desk, loaded, connection } = useSessions();

  const pending = useMemo(() => blockersOf(rows), [rows]);
  const [answers, setAnswers] = useState<ReadonlyMap<string, "sending" | "sent">>(new Map());

  const answer: typeof answerAsk = async (endpoint, ask, key) => {
    const id = deskItemId(endpoint.session, ask.call);

    setAnswers((previous) => {
      const open = new Set(pending.map((item) => item.id));

      return new Map(
        [...previous].filter(([item, state]) => state === "sending" || open.has(item)),
      ).set(id, "sending");
    });

    let sent = false;

    try {
      const result = await answerAsk(endpoint, ask, key);
      sent = result.sent;

      return result;
    } finally {
      setAnswers((previous) => {
        const next = new Map(previous);

        if (sent) {
          next.set(id, "sent");
        } else {
          next.delete(id);
        }

        return next;
      });
    }
  };

  const blockers = useMemo(
    () => pending.filter(({ id }) => answers.get(id) !== "sent"),
    [pending, answers],
  );

  const now = useNow();

  const [sidebar, setSidebar] = useState(storedSidebar);

  const [menu, setMenu] = useState(false);

  const settling = useRef(false);

  const palette = usePresence(menu);
  const [pickingBox, setPickingBox] = useState(false);
  const data = useDeskData(loaded || connection === "reconnecting" ? desk : undefined);

  const available = resurfacedFirst(
    blockers.filter(({ id }) => !data.snoozed.has(id)),
    data.view.resurfaced,
  );

  const attention = attentionCount(available, reviews);

  const [nextAttention] = resurfacedFirst<AttentionItem>(
    [
      ...available.filter(({ kind }) => kind === "ask"),
      ...available.filter(({ kind }) => kind === "failure"),
      ...data.view.briefs
        .filter((brief) => !brief.dismissed && needsReview(brief) && !data.snoozed.has(brief.id))
        .toSorted((a, b) => a.at - b.at)
        .map((brief) => ({ kind: "brief", id: brief.id, brief }) as const),
    ],
    data.view.resurfaced,
  );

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
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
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
    <DeskContext value={data}>
      <LayoutContext
        value={{
          blockers,
          attention,
          nextAttention,
          answer,
          answers,
          sidebar,
          showSidebar,
          toggleSidebar,
          search: openSearch,
          openBoxes: () => setPickingBox(true),
        }}
      >
        <div className="app" data-route={route} data-sidebar={sidebar ? "open" : "closed"}>
          <Sidebar
            blockers={available}
            current={sessionId}
            now={now}
            onSearch={openSearch}
            onCollapse={() => setSidebar(false)}
          />
          <div className="main">
            <Outlet />
          </div>
          {route === "list" || route === "settings" ? <MobileTabs asking={attention} /> : null}
        </div>
        {pickingBox ? <BoxesPicker boxes={boxes} onClose={() => setPickingBox(false)} /> : null}
        {palette.mounted ? (
          <CommandMenu
            blockers={available}
            state={palette.state}
            sidebar={sidebar}
            onToggleSidebar={toggleSidebar}
            onClose={closeMenu}
            renderMark={renderMark}
            formatAgo={formatAgo}
          />
        ) : null}
      </LayoutContext>
    </DeskContext>
  );
};

export const Layout = () => (
  <SessionsProvider>
    <Shell />
    <McpRequests />
  </SessionsProvider>
);
