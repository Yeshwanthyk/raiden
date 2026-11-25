import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { Row } from "../protocol/home.ts";
import type { PrStatus } from "../protocol/session.ts";
import type { Connection } from "./live.ts";
import { DotGrid, Icon, Spinner } from "./icon.tsx";
import { useLayout } from "./layout.tsx";
import { glide } from "./motion.tsx";
import { usePopover } from "./popover.ts";
import { ChecksDot } from "./pr-parts.tsx";
import { SANDBOX_LABEL } from "./sandbox.tsx";
import type { SandboxControls } from "./sandbox.tsx";
import { useTheme } from "./theme.ts";

export type Panel = "changes" | "preview" | "pr" | "boxes";

type Action = { readonly label: string; readonly run: () => void; readonly disabled: boolean };

export type RailActions = {
  readonly settle: (Action & { readonly settled: boolean }) | undefined;
  readonly fork: Action | undefined;
  readonly ship: Action | undefined;
};

const SANDBOX_ACTIONS = [
  { action: "restart", icon: "refresh", label: "Restart sandbox" },
  { action: "stop", icon: "stop", label: "Stop sandbox" },
] as const;

const SandboxSection = ({ state, changing, disabled, act }: SandboxControls) => {
  const label = `Sandbox · ${SANDBOX_LABEL[state]}`;

  return (
    <>
      <div className="popover-sep" role="separator" />
      <div className="popover-section" role="group" aria-label={label}>
        <div className="popover-status" data-sandbox={state} role="presentation">
          {state === "running" ? (
            <DotGrid size={12} tone="working" />
          ) : (
            <span className="sandbox-mark" aria-hidden="true" />
          )}
          <span>{label}</span>
        </div>
        {SANDBOX_ACTIONS.map((each) => (
          <button
            type="button"
            role="menuitem"
            key={each.action}
            className="popover-item"
            data-action={each.action}
            aria-busy={changing === each.action || undefined}
            disabled={disabled}
            onClick={() => act(each.action)}
          >
            {changing === each.action ? (
              <DotGrid size={12} tone="working" />
            ) : (
              <Icon name={each.icon} size={15} />
            )}
            <span>{each.label}</span>
          </button>
        ))}
      </div>
      <div className="popover-sep" role="separator" />
    </>
  );
};

const Actions = ({
  settle,
  fork,
  ship,
  sandbox,
}: RailActions & { readonly sandbox: SandboxControls }) => {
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
        aria-label="Actions"
        title="Actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      {mounted ? (
        <div className="popover-menu" data-align="end" role="menu" {...menu}>
          {ship === undefined ? null : (
            <button type="button" role="menuitem" className="popover-item" onClick={pick(ship.run)}>
              <Icon name="branch" size={15} />
              <span>{ship.label}</span>
            </button>
          )}
          {settle === undefined ? null : (
            <button
              type="button"
              role="menuitem"
              className="popover-item"
              data-settled={settle.settled || undefined}
              disabled={settle.disabled}
              onClick={pick(settle.run)}
            >
              <Icon name={settle.settled ? "refresh" : "check"} size={15} />
              <span>{settle.label}</span>
            </button>
          )}
          {fork === undefined ? null : (
            <button
              type="button"
              role="menuitem"
              className="popover-item"
              data-fork
              disabled={fork.disabled}
              onClick={pick(fork.run)}
            >
              <Icon name="fork" size={15} />
              <span>{fork.label}</span>
            </button>
          )}
          <SandboxSection {...sandbox} />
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
            to="/settings"
            role="menuitem"
            className="popover-item"
            onClick={() => setOpen(false)}
          >
            <Icon name="settings" size={15} />
            <span>Settings</span>
          </Link>
        </div>
      ) : null}
    </div>
  );
};

const CONNECTION = {
  connecting: "Connecting",
  open: "Live",
  reconnecting: "Reconnecting",
} satisfies Record<Connection, string>;

const Status = ({
  row,
  branch,
  connection,
  sandbox,
  children,
}: {
  row: Row | undefined;
  branch: string;
  connection: Connection;
  sandbox: SandboxControls;
  children: ReactNode;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  return (
    <div className="popover" ref={rootRef}>
      <button
        type="button"
        className="rail-button pressable"
        aria-label="Status"
        title={`${CONNECTION[connection]} · sandbox ${SANDBOX_LABEL[sandbox.state].toLowerCase()}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className="connection"
          data-state={connection}
          data-awake={sandbox.state !== "off" || undefined}
        />
      </button>
      {mounted ? (
        <div className="popover-menu status-card" data-align="side" {...menu}>
          <div className="status-row">
            <span>Connection</span>
            <span>{CONNECTION[connection]}</span>
          </div>
          <div className="status-row">
            <span>Sandbox</span>
            <span>{SANDBOX_LABEL[sandbox.state]}</span>
          </div>
          {row === undefined ? null : (
            <div className="status-row">
              <span>Project</span>
              <span className="mono">{row.repo}</span>
            </div>
          )}
          <div className="status-row">
            <span>Branch</span>
            <span className="mono">{branch}</span>
          </div>
          <div className="status-pills">{children}</div>
        </div>
      ) : null}
    </div>
  );
};

export const Rail = ({
  row,
  session,
  captain,
  panel,
  onPanel,
  diffFiles,
  serving,
  pr,
  shipping,
  actions,
  connection,
  sandbox,
  status,
}: {
  row: Row | undefined;
  session: string;
  captain: Row | undefined;
  panel: Panel | undefined;
  onPanel: (panel: Panel) => void;
  diffFiles: number;
  serving: boolean;
  pr: PrStatus | undefined;
  shipping: boolean;
  actions: RailActions;
  connection: Connection;
  sandbox: SandboxControls;
  status: ReactNode;
}) => {
  const { search } = useLayout();

  return (
    <nav className="rail" aria-label="Quick access">
      <div className="rail-top">
        <Link to="/" className="back round-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <Actions
          settle={actions.settle}
          fork={actions.fork}
          ship={actions.ship}
          sandbox={sandbox}
        />
        <Link
          to="/new"
          search={{ repo: row?.repo }}
          className="round-button pressable desktop-only"
          aria-label="New session"
          title="New session"
        >
          <Icon name="plus" />
        </Link>
      </div>
      <div className="rail-pill" data-panel={panel}>
        {captain === undefined || captain.id === session ? (
          <Link
            to="/"
            className="rail-button pressable"
            data-active={captain !== undefined || undefined}
            aria-label="Captains"
            title="Captains"
          >
            <Icon name="helm" size={18} />
          </Link>
        ) : (
          <Link
            to="/s/$sessionId"
            params={{ sessionId: captain.id }}
            className="rail-button pressable"
            aria-label="Captain"
            title="Back to the Captain"
          >
            <Icon name="helm" size={18} />
          </Link>
        )}
        <button
          type="button"
          className="rail-button pressable changes-button"
          aria-label="Changes"
          title={
            diffFiles > 0
              ? `Changes (${diffFiles} ${diffFiles === 1 ? "file" : "files"})`
              : "Changes"
          }
          aria-pressed={panel === "changes"}
          onClick={() => onPanel("changes")}
        >
          <Icon name="diff" size={18} />
          {diffFiles > 0 ? <span className="rail-count tabular">{diffFiles}</span> : null}
        </button>
        <button
          type="button"
          className="rail-button pressable"
          aria-label="PR"
          title={
            pr === undefined
              ? (actions.ship?.label ?? "No pull request yet")
              : `Pull request #${pr.number}`
          }
          aria-pressed={panel === "pr"}
          disabled={pr === undefined && actions.ship === undefined}
          onClick={() => {
            if (pr === undefined) {
              actions.ship?.run();
            } else {
              onPanel("pr");
            }
          }}
        >
          {shipping ? <Spinner size={16} /> : <Icon name="branch" size={18} />}
          {pr === undefined ? null : (
            <span className="rail-badge" data-pr={pr.state}>
              <ChecksDot rollup={pr.checksRollup} />
            </span>
          )}
        </button>
        <button
          type="button"
          className="rail-button pressable"
          aria-label="Preview"
          title="Preview"
          aria-pressed={panel === "preview"}
          onClick={() => onPanel("preview")}
        >
          <Icon name="globe" size={18} />
          {serving ? <span className="rail-dot preview-live-dot" aria-hidden="true" /> : null}
        </button>
        <Status
          row={row}
          branch={`raiden/${session.slice(0, 8)}`}
          connection={connection}
          sandbox={sandbox}
        >
          {status}
        </Status>
      </div>
      <button
        type="button"
        className="round-button rail-search pressable"
        aria-label="Search"
        title="Search (⌘K)"
        onClick={search}
      >
        <Icon name="search" size={17} />
      </button>
    </nav>
  );
};
