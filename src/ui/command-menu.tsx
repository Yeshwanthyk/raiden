import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { FeedItem } from "../protocol/desk.ts";
import { feedOf } from "../protocol/desk.ts";
import { captainsOf, displayName } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import { Icon } from "./icon.tsx";
import { glide } from "./motion.tsx";
import { useDeskView, useSessions } from "./sessions.tsx";
import { toggleTheme, useTheme } from "./theme.ts";

type Command = {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly section: string;
  readonly run: () => void;
  readonly mark?: ReactNode;
};

const deskLabel = (item: FeedItem) => {
  if (item.kind === "ask") {
    return item.ask.question;
  }

  if (item.kind === "failure") {
    return item.detail;
  }

  if (item.kind === "brief") {
    return item.brief.title;
  }

  return item.kind === "track" ? item.track.title : item.row.summary || "Working";
};

const isWorking = (ui: Ui) =>
  Ui.match(ui, {
    new: () => true,
    cloning: () => true,
    ready: () => false,
    running_turn: () => true,
    running_command: () => true,
    settled: () => false,
    waiting: () => false,
    shipping: () => true,
    pr_open: () => false,
    pulled: () => false,
    resuming: () => true,
    error: () => false,
    deleted: () => false,
  });

export const CommandMenu = ({
  state,
  sidebar,
  onToggleSidebar,
  onClose,
  renderMark,
  formatAgo,
}: {
  state: "open" | "closing";
  sidebar: boolean;
  onToggleSidebar: () => void;
  onClose: () => void;
  renderMark: (id: string) => ReactNode;
  formatAgo: (at: number) => string;
}) => {
  const { rows, boxes, projects, desk } = useSessions();

  const { view } = useDeskView(desk);

  const navigate = useNavigate();

  const { resolved } = useTheme();

  const [query, setQuery] = useState("");

  const [active, setActive] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);

  const commands = useMemo(() => {
    const go = (run: () => Promise<void> | void) => () => {
      onClose();
      void run();
    };

    const needle = query.trim().toLowerCase();

    const matches = (command: Command) =>
      `${command.label} ${command.detail}`.toLowerCase().includes(needle);

    const destinations: Array<Command> = [
      {
        id: "desk",
        label: "Desk",
        detail: "Questions, reviews and updates",
        section: "Go to",
        mark: <Icon name="list" size={14} />,
        run: go(() => navigate({ to: "/desk" })),
      },
    ];

    const attention: Array<Command> =
      needle === ""
        ? []
        : feedOf(rows, view).map((item) => {
            const row = item.kind === "brief" ? rows.get(item.brief.session) : item.row;

            return {
              id: `desk:${item.id}`,
              label: deskLabel(item),
              detail: row === undefined ? "Desk" : displayName(row),
              section: "Desk items",
              mark: row === undefined ? <Icon name="list" size={14} /> : renderMark(row.id),
              run: go(() => navigate({ to: "/desk", search: { item: item.id } })),
            };
          });

    const actions: Array<Command> = [
      {
        id: "new",
        label: "New session",
        detail: "",
        section: "Actions",
        run: go(() => navigate({ to: "/new", search: { repo: undefined } })),
      },
      {
        id: "new-box",
        label: "New Box",
        detail: "",
        section: "Actions",
        mark: <Icon name="box" size={14} />,
        run: go(() => navigate({ to: "/b/new", search: { repo: undefined } })),
      },
      ...(window.matchMedia("(min-width: 768px)").matches
        ? [
            {
              id: "sidebar",
              label: sidebar ? "Hide sidebar" : "Show sidebar",
              detail: "⌘\\",
              section: "Actions",
              run: go(() => onToggleSidebar()),
            },
          ]
        : []),
      {
        id: "theme",
        label: resolved === "dark" ? "Switch to light mode" : "Switch to dark mode",
        detail: "",
        section: "Actions",
        run: go(() => glide("theme", toggleTheme)),
      },
      {
        id: "settings",
        label: "Settings",
        detail: "Models, skills and instructions",
        section: "Actions",
        run: go(() => navigate({ to: "/settings" })),
      },
    ];

    const all = [...rows.values()]
      .filter((row) => !Ui.guards.deleted(row.ui))
      .toSorted((a, b) => b.updated - a.updated);

    const openCaptains = new Set(captainsOf(rows).map((row) => row.id));

    const captains: Array<Command> = [];

    const matching: Array<Command> = [];

    const running: Array<Command> = [];

    for (const row of all) {
      const title = displayName(row);

      const haystack = `${title} ${row.repo ?? "No project"} ${row.prompt}`.toLowerCase();

      if (needle !== "" && !haystack.includes(needle)) {
        continue;
      }

      const item: Command = {
        id: row.id,
        label: title,
        detail: `${row.repo ?? "No project"} · ${formatAgo(row.updated)}`,
        section: openCaptains.has(row.id)
          ? "Open Captains"
          : isWorking(row.ui)
            ? "Running"
            : "Sessions",
        mark: renderMark(row.id),
        run: go(() => navigate({ to: "/s/$sessionId", params: { sessionId: row.id } })),
      };

      if (openCaptains.has(row.id)) {
        captains.push(item);
      } else if (isWorking(row.ui)) {
        running.push(item);
      } else {
        matching.push(item);
      }
    }

    const repos: Array<Command> = [];

    if (needle !== "") {
      for (const repo of projects) {
        if (repo.toLowerCase().includes(needle)) {
          repos.push({
            id: `repo-${repo}`,
            label: repo,
            detail: "New session",
            section: "Repositories",
            run: go(() => navigate({ to: "/new", search: { repo } })),
          });
        }
      }
    }

    const shared: Array<Command> = [];

    for (const box of [...boxes.values()].toSorted((a, b) => a.name.localeCompare(b.name))) {
      const detail = [box.repo, ...box.projects].join(", ");

      if (`${box.name} ${box.description} ${detail}`.toLowerCase().includes(needle)) {
        shared.push({
          id: box.id,
          label: box.name,
          detail,
          section: "Boxes",
          mark: <Icon name="box" size={14} />,
          run: go(() => navigate({ to: "/b/$boxId", params: { boxId: box.id } })),
        });
      }
    }

    return [
      ...destinations.filter(matches),
      ...attention.filter(matches),
      ...captains,
      ...actions.filter(matches),
      ...running,
      ...shared,
      ...repos,
      ...matching,
    ];
  }, [
    rows,
    boxes,
    projects,
    view,
    query,
    navigate,
    onClose,
    onToggleSidebar,
    sidebar,
    resolved,
    renderMark,
    formatAgo,
  ]);

  const clamped = commands.length === 0 ? 0 : Math.min(active, commands.length - 1);

  const ids = commands.map((command) => command.id).join("\n");

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${clamped}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [clamped]);

  const [highlight, setHighlight] = useState<{ readonly top: number; readonly height: number }>();

  useLayoutEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>(`[data-index="${clamped}"]`);

    setHighlight(item ? { top: item.offsetTop, height: item.offsetHeight } : undefined);
  }, [clamped, ids]);

  let section = "";

  return (
    <div
      className="overlay"
      data-state={state}
      inert={state === "closing"}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="command" role="dialog" aria-label="Command menu">
        <div className="command-input">
          <Icon name="search" size={15} />
          <input
            autoFocus
            value={query}
            placeholder="Search destinations, sessions and actions"
            aria-label="Search destinations, sessions and actions"
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => Math.min(commands.length - 1, index + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => Math.max(0, index - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                commands[clamped]?.run();
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="command-list" data-scroll ref={listRef} role="listbox">
          {highlight === undefined ? null : (
            <div
              className="command-highlight"
              aria-hidden="true"
              style={{ height: highlight.height, transform: `translateY(${highlight.top}px)` }}
            />
          )}
          {commands.length === 0 ? (
            <div className="command-empty">
              {query.trim() === "" ? "No sessions yet" : `Nothing matches “${query}”`}
            </div>
          ) : null}
          {commands.map((command, index) => {
            const heading = command.section !== section ? command.section : undefined;

            section = command.section;

            return (
              <div key={command.id}>
                {heading === undefined ? null : <div className="command-label">{heading}</div>}
                <button
                  type="button"
                  className="command-item"
                  role="option"
                  data-index={index}
                  aria-selected={index === clamped}
                  onMouseMove={() => setActive(index)}
                  onClick={command.run}
                >
                  {command.mark}
                  <span className="text">{command.label}</span>
                  <span className="detail">{command.detail}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
