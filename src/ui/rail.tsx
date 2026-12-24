import { Link } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Row, Spend } from "../protocol/home.ts";
import { spentLabel, tokensLabel } from "../protocol/list.ts";
import type { PrStatus } from "../protocol/session.ts";
import type { Connection } from "./live.ts";
import { Icon, Spinner } from "./icon.tsx";
import { useLayout } from "./layout.tsx";
import { glide } from "./motion.tsx";
import { usePopover } from "./popover.ts";
import { ChecksDot } from "./pr-parts.tsx";
import { SANDBOX_LABEL } from "./sandbox.tsx";
import type { SandboxState } from "./sandbox.tsx";
import { useTheme } from "./theme.ts";

export type Panel = "changes" | "preview" | "pr" | "boxes";

type Action = { readonly label: string; readonly run: () => void; readonly disabled: boolean };

export type RailSpend = {
  readonly label: string;
  readonly spend: Spend;
};

export type RailActions = {
  readonly settle: (Action & { readonly settled: boolean }) | undefined;
  readonly fork: Action | undefined;
  readonly remove: Action | undefined;
  readonly spend: RailSpend | undefined;
};

const Actions = ({
  settle,
  fork,
  remove,
  spend,
  target,
}: RailActions & { target: string | undefined }) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const [confirming, setConfirming] = useState(false);

  const { resolved, toggleTheme } = useTheme();

  const pick = (run: () => void) => () => {
    setConfirming(false);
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
        onClick={() => {
          setConfirming(false);
          setOpen((value) => !value);
        }}
      >
        <Icon name="more" />
      </button>
      {mounted ? (
        <div className="popover-menu" data-align="end" role="menu" {...menu}>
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
          {remove === undefined ? null : (
            <button
              type="button"
              role="menuitem"
              className="popover-item"
              data-danger
              disabled={remove.disabled}
              onClick={() => {
                if (!confirming) {
                  setConfirming(true);

                  return;
                }

                setConfirming(false);
                setOpen(false);
                remove.run();
              }}
            >
              <Icon name="trash" size={15} />
              <span>{confirming ? "Confirm delete?" : remove.label}</span>
            </button>
          )}
          <div className="popover-sep" role="separator" />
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
            to="/automations"
            search={{ target }}
            role="menuitem"
            className="popover-item"
            onClick={() => setOpen(false)}
          >
            <Icon name="bolt" size={15} />
            <span>Automations</span>
          </Link>
          <Link
            to="/settings"
            role="menuitem"
            className="popover-item"
            onClick={() => setOpen(false)}
          >
            <Icon name="settings" size={15} />
            <span>Settings</span>
          </Link>
          {spend === undefined ? null : (
            <>
              <div className="popover-sep" role="separator" />
              <div
                className="popover-spend"
                title={[
                  `$${spend.spend.dollars.toFixed(4)}`,
                  `${spend.spend.tokens.toLocaleString()} tokens`,
                  ...(spend.spend.estimated ? ["Estimated from list prices"] : []),
                ].join(" · ")}
              >
                <div className="popover-spend-row">
                  <span className="popover-spend-label">{spend.label}</span>
                  <span className="popover-spend-amount tabular">{spentLabel(spend.spend)}</span>
                </div>
                <div className="popover-spend-detail tabular">
                  {tokensLabel(spend.spend.tokens)} tokens
                  {spend.spend.estimated ? " · estimated" : ""}
                </div>
              </div>
            </>
          )}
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
  setup,
  children,
}: {
  row: Row | undefined;
  branch: string;
  connection: Connection;
  sandbox: SandboxState;
  setup: ReactNode;
  children: ReactNode;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  return (
    <div className="popover" ref={rootRef}>
      <button
        type="button"
        className="rail-button pressable"
        aria-label="Status"
        title={
          row?.repo === null
            ? CONNECTION[connection]
            : `${CONNECTION[connection]} · sandbox ${SANDBOX_LABEL[sandbox].toLowerCase()}`
        }
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className="connection"
          data-state={connection}
          data-awake={sandbox !== "off" || undefined}
        />
      </button>
      {mounted ? (
        <div className="popover-menu status-card" data-align="side" {...menu}>
          <div className="status-row">
            <span>Connection</span>
            <span>{CONNECTION[connection]}</span>
          </div>
          {row?.repo === null ? (
            <div className="status-row">
              <span>Workspace</span>
              <span>No project</span>
            </div>
          ) : (
            <>
              <div className="status-row">
                <span>Sandbox</span>
                <span>{SANDBOX_LABEL[sandbox]}</span>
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
              {setup}
            </>
          )}
          <div className="status-pills">{children}</div>
        </div>
      ) : null}
    </div>
  );
};

export const Rail = ({
  share,
  row,
  session,
  captain,
  crew,
  panel,
  onPanel,
  diffFiles,
  previewNotes = 0,
  serving,
  pr,
  hasPulls,
  shipping,
  actions,
  connection,
  sandbox,
  setup,
  status,
}: {
  row: Row | undefined;
  session: string;
  captain: Row | undefined;
  share: ReactNode;
  crew: ReactNode;
  panel: Panel | undefined;
  onPanel: (panel: Panel) => void;
  diffFiles: number;
  previewNotes?: number | undefined;
  serving: boolean;
  pr: PrStatus | undefined;
  hasPulls: boolean;
  shipping: boolean;
  actions: RailActions;
  connection: Connection;
  sandbox: SandboxState;
  setup: ReactNode;
  status: ReactNode;
}) => {
  const { search } = useLayout();

  const [open, setOpen] = useState(false);
  const sheet = useRef<HTMLDialogElement>(null);
  const start = useRef(0);

  useLayoutEffect(() => {
    const dialog = sheet.current;

    if (!open || dialog === null) {
      return;
    }

    const wide = window.matchMedia("(min-width: 768px)");
    const dismiss = () => setOpen(false);
    wide.addEventListener("change", dismiss);
    dialog.showModal();

    return () => {
      wide.removeEventListener("change", dismiss);
      dialog.close();
    };
  }, [open]);

  const showPanel = (value: Panel) => {
    setOpen(false);
    onPanel(value);
  };

  const tools = (
    <div className="rail-tools">
      <div className="rail-top">
        <Actions
          target={row?.kind === "subagent" ? undefined : session}
          settle={actions.settle}
          fork={actions.fork}
          remove={actions.remove}
          spend={actions.spend}
        />
        <Link
          to="/new"
          search={{ repo: row?.repo === null ? "" : row?.repo }}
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
        {crew}
        {row === undefined || row.repo === null ? null : (
          <>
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
              onClick={() => showPanel("changes")}
            >
              <Icon name="diff" size={18} />
              {diffFiles > 0 ? <span className="rail-count tabular">{diffFiles}</span> : null}
            </button>
            <button
              type="button"
              className="rail-button pressable"
              aria-label="PR"
              title={hasPulls ? "Pull requests" : "No pull request yet"}
              aria-pressed={panel === "pr"}
              disabled={!hasPulls}
              onClick={() => showPanel("pr")}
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
              title={
                previewNotes > 0
                  ? `Preview (${previewNotes} ${previewNotes === 1 ? "annotation" : "annotations"})`
                  : "Preview"
              }
              aria-pressed={panel === "preview"}
              onClick={() => showPanel("preview")}
            >
              <Icon name="globe" size={18} />
              {previewNotes > 0 ? (
                <span className="rail-count tabular">{previewNotes}</span>
              ) : serving ? (
                <span className="rail-dot preview-live-dot" aria-hidden="true" />
              ) : null}
            </button>
            {open ? (
              <button
                type="button"
                className="rail-button pressable"
                aria-label="Boxes"
                onClick={() => showPanel("boxes")}
              >
                <Icon name="box" size={18} />
              </button>
            ) : null}
          </>
        )}
        <Status
          row={row}
          branch={`raiden/${session.slice(0, 8)}`}
          connection={connection}
          sandbox={sandbox}
          setup={setup}
        >
          {status}
        </Status>
      </div>
      <button
        type="button"
        className="round-button rail-search pressable"
        aria-label="Search"
        title="Search (⌘K)"
        onClick={() => {
          setOpen(false);
          search();
        }}
      >
        <Icon name="search" size={17} />
      </button>
    </div>
  );

  return (
    <nav className="rail" aria-label="Quick access">
      <Link to="/" className="back round-button pressable mobile-only" aria-label="Sessions">
        <Icon name="chevronLeft" />
      </Link>

      <button
        type="button"
        className="round-button pressable mobile-only"
        aria-label="Chat tools"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="more" />
      </button>
      {open ? (
        <dialog
          ref={sheet}
          className="tools-sheet"
          aria-label="Chat tools"
          onCancel={() => setOpen(false)}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setOpen(false);
            }
          }}
        >
          <div>
            <div
              className="tools-heading"
              onPointerDown={(event) => {
                if (
                  !event.isPrimary ||
                  event.button !== 0 ||
                  event.target !== event.currentTarget
                ) {
                  return;
                }

                start.current = event.clientY;
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  sheet.current?.style.setProperty(
                    "translate",
                    "0 " + Math.max(0, event.clientY - start.current) + "px",
                  );
                }
              }}
              onPointerUp={(event) => {
                if (
                  event.currentTarget.hasPointerCapture(event.pointerId) &&
                  event.clientY - start.current > 64
                ) {
                  setOpen(false);
                }
              }}
              onLostPointerCapture={() => sheet.current?.style.removeProperty("translate")}
            >
              Chat tools
              <button
                type="button"
                className="icon-button pressable"
                aria-label="Close tools"
                onClick={() => setOpen(false)}
              >
                <Icon name="x" />
              </button>
            </div>
            {tools}
            <div className="sheet-copy">{share}</div>
          </div>
        </dialog>
      ) : (
        tools
      )}
    </nav>
  );
};
