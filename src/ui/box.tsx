import { Link, useNavigate } from "@tanstack/react-router";
import { Option } from "effect";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { BoxAppLink, BoxRow } from "../protocol/box.ts";
import { decodeBoxLiveNotice } from "../protocol/box-live.ts";
import { boxAppLink, boxLiveUrl, deleteBox } from "../protocol/client.ts";
import { boxesFor } from "../protocol/list.ts";
import {
  CommandsPanel,
  DataPanel,
  Failure,
  FollowersPanel,
  PANELS,
  reposOf,
  SANDBOX,
  SettingsPanel,
} from "./box-panels.tsx";
import type { BoxEdits, BoxPanel } from "./box-panels.tsx";
import { useBoxSnapshots } from "./box-snapshot.ts";
import { Icon, Spinner } from "./icon.tsx";
import { shortRepo, SidebarButton } from "./layout.tsx";
import { keepOpen } from "./live.ts";
import { usePopover } from "./popover.ts";
import { PAGE, useSessions } from "./sessions.tsx";

export const NEW_BOX_PROMPT =
  "Create a Box for this project with a SQLite schema and a browser app in /workspace/app/index.html that reads and writes via /_box/sql. Give it calls in /workspace/api.js for what agents do with it, and have the page use them via /_box/call. Have the page reread its data on the box-change event of window. ";

export const appPrompt = (name: string) =>
  `Build an app for the Box "${name}": create /workspace/app/index.html in it, with SQLite tables the page reads and writes via /_box/sql. Put what agents also do with it in calls in /workspace/api.js, and have the page use them via /_box/call. Have the page reread its data on the box-change event of window. `;

export const BoxesPanel = ({ repo }: { repo: string }) => {
  const sessions = useSessions();

  const boxes = boxesFor(sessions.boxes, repo);

  return (
    <div className="project-panel project-compact">
      <div className="quiet">
        Boxes every thread and Captain on <span className="mono">{repo}</span> can use.
      </div>
      <div className="board-list">
        {boxes.length === 0 ? (
          <div className="quiet board-empty">No Boxes yet for this project.</div>
        ) : (
          boxes.map((box) => (
            <Link
              key={box.id}
              to="/b/$boxId"
              params={{ boxId: box.id }}
              className="board-row pressable"
            >
              <div className="board-row-top">
                <Icon name="box" size={12} />
                <span className="board-row-title mono">{box.name}</span>
              </div>
              {box.description === "" ? null : (
                <div className="board-row-meta quiet">{box.description}</div>
              )}
            </Link>
          ))
        )}
      </div>
      <Link to="/b/new" search={{ repo }} className="button pressable box-new">
        <Icon name="plus" size={12} />
        <span>New Box</span>
      </Link>
    </div>
  );
};

const MENU = ["data", "commands", "followers", "settings"] as const;

export const BoxMenu = ({
  onPanel,
  onDelete,
}: {
  onPanel: (panel: BoxPanel) => void;
  onDelete: () => void;
}) => (
  <>
    {MENU.map((panel) => (
      <button
        key={panel}
        type="button"
        role="menuitem"
        className="popover-item"
        onClick={() => onPanel(panel)}
      >
        <Icon name={PANELS[panel].icon} size={15} />
        <span>{PANELS[panel].label}</span>
      </button>
    ))}
    <button
      type="button"
      role="menuitem"
      className="popover-item"
      data-danger="true"
      onClick={onDelete}
    >
      <Icon name="x" size={15} />
      <span>Delete Box</span>
    </button>
  </>
);

const BoxActions = ({
  triggerRef,
  onPanel,
  onDelete,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  onPanel: (panel: BoxPanel) => void;
  onDelete: () => void;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  useEffect(() => {
    if (!open) {
      return;
    }

    const close = () => setOpen(false);

    window.addEventListener("blur", close);

    return () => window.removeEventListener("blur", close);
  }, [open, setOpen]);

  const close = () => {
    triggerRef.current?.focus();
    setOpen(false);
  };

  return (
    <div className="popover" ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="icon-button pressable"
        aria-label="Box menu"
        title="Box menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      {mounted ? (
        <div className="popover-menu" data-align="end" role="menu" {...menu}>
          <BoxMenu
            onPanel={(panel) => {
              close();
              onPanel(panel);
            }}
            onDelete={() => {
              close();
              onDelete();
            }}
          />
        </div>
      ) : null}
    </div>
  );
};

export const DeleteBoxDialog = ({
  boxId,
  name,
  repos,
  onClose,
  onDeleted,
}: {
  boxId: string;
  name: string;
  repos: ReadonlyArray<string>;
  onClose: () => void;
  onDeleted: () => void;
}) => {
  const titleId = useId();

  const lossId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);

  const cancelRef = useRef<HTMLButtonElement>(null);

  const deleteRef = useRef<HTMLButtonElement>(null);

  const [deleting, setDeleting] = useState(false);

  const [failure, setFailure] = useState<string>();

  const [target] = useState({ name, repos });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;

    dialog?.showModal();
    cancelRef.current?.focus();

    return () => dialog?.close();
  }, []);

  useEffect(() => {
    if (deleting) {
      dialogRef.current?.focus();
    } else if (failure !== undefined) {
      deleteRef.current?.focus();
    }
  }, [deleting, failure]);

  const dismiss = () => {
    if (!deleting) {
      onClose();
    }
  };

  const remove = async () => {
    setDeleting(true);
    setFailure(undefined);

    try {
      await deleteBox(PAGE, boxId);
      onDeleted();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      setDeleting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="box-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={lossId}
      aria-busy={deleting}
      tabIndex={-1}
      onKeyDown={(event) => {
        event.stopPropagation();

        if (event.key === "Escape") {
          event.preventDefault();
          dismiss();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) {
          onClose();
        }
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          dismiss();
        }
      }}
    >
      <div className="box-confirm-body">
        <h2 id={titleId}>
          Delete <span className="mono">{target.name}</span>?
        </h2>
        <div id={lossId} className="box-confirm-loss">
          <p>
            All files in its workspace and all of its SQLite tables are permanently erased. This
            can’t be undone.
          </p>
          <p>
            Sessions on{" "}
            {target.repos.length === 0
              ? "its repo"
              : target.repos.map((repo, index) => (
                  <Fragment key={repo}>
                    {index === 0 ? "" : index === target.repos.length - 1 ? " and " : ", "}
                    <span className="mono">{repo}</span>
                  </Fragment>
                ))}{" "}
            will lose access to it.
          </p>
        </div>
        <Failure message={failure} />
        <div className="box-confirm-actions">
          <button
            type="button"
            ref={cancelRef}
            className="button pressable"
            disabled={deleting}
            onClick={dismiss}
          >
            Cancel
          </button>
          <button
            type="button"
            ref={deleteRef}
            className="button pressable"
            data-danger="true"
            disabled={deleting}
            onClick={() => void remove()}
          >
            {deleting ? <Spinner size={12} /> : null}
            <span>{deleting ? "Deleting…" : "Delete Box"}</span>
          </button>
        </div>
      </div>
    </dialog>
  );
};

export type BoxApp =
  | { readonly state: "loading" | "empty" }
  | { readonly state: "failed"; readonly message: string }
  | { readonly state: "ready"; readonly url: string; readonly frame: string };

export const heldApp = (held: BoxApp, link: BoxAppLink) =>
  link.ready
    ? ({
        state: "ready",
        url: link.url,
        frame: held.state === "ready" ? held.frame : link.url,
      } satisfies BoxApp)
    : ({ state: "empty" } satisfies BoxApp);

export const failedApp = (held: BoxApp, message: string) =>
  held.state === "ready" || held.state === "empty"
    ? held
    : ({ state: "failed", message } satisfies BoxApp);

const useBoxApp = (boxId: string) => {
  const [app, setApp] = useState<BoxApp>({ state: "loading" });

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let latest = 0;

    const load = async () => {
      const turn = latest + 1;

      latest = turn;

      try {
        const link = await boxAppLink(PAGE, boxId);

        if (latest === turn) {
          setApp((held) => heldApp(held, link));
        }
      } catch (error) {
        if (latest === turn) {
          const message = error instanceof Error ? error.message : String(error);

          setApp((held) => failedApp(held, message));
        }
      }
    };

    const refresh = () => {
      if (document.visibilityState === "visible") {
        void load();
      }
    };

    let version: string | undefined;

    const follow = (event: MessageEvent) => {
      const notice = Option.getOrUndefined(decodeBoxLiveNotice(event.data));

      if (notice?.type === "app" && notice.version !== version) {
        version = notice.version;
        void load();
      }
    };

    const unfollow = keepOpen(
      boxLiveUrl(PAGE, boxId),
      (socket) => socket.addEventListener("message", follow),
      () => undefined,
    );

    void load();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);

    return () => {
      latest = -1;
      unfollow();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [boxId, attempt]);

  const retry = () => {
    setApp({ state: "loading" });
    setAttempt((count) => count + 1);
  };

  return { app, retry };
};

const online = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false);

export const appFailure = (reachable: boolean, message: string) =>
  reachable
    ? { title: "Couldn’t load this app", text: message }
    : {
        title: "You’re offline",
        text: "This Box app needs a connection to load. Connect to the network and try again.",
      };

const BoxMain = ({
  boxId,
  box,
  app,
  hidden,
  frameRef,
  onLoad,
  onPanel,
  onRetry,
}: {
  boxId: string;
  box: BoxRow | undefined;
  app: BoxApp;
  hidden: boolean;
  frameRef: RefObject<HTMLIFrameElement | null>;
  onLoad: () => void;
  onPanel: (panel: BoxPanel) => void;
  onRetry: () => void;
}) => {
  if (app.state === "ready") {
    return (
      <iframe
        ref={frameRef}
        className="box-app-frame"
        src={app.frame}
        sandbox={SANDBOX}
        title={box?.name ?? "Box app"}
        hidden={hidden}
        onLoad={onLoad}
      />
    );
  }

  if (hidden) {
    return null;
  }

  if (app.state === "loading") {
    return (
      <div className="box-empty" role="status" aria-label="Loading app">
        <Spinner size={16} />
      </div>
    );
  }

  if (app.state === "failed") {
    const failure = appFailure(online(), app.message);

    return (
      <div className="box-empty">
        <h2>{failure.title}</h2>
        <p role="alert">{failure.text}</p>
        <button type="button" className="button pressable" onClick={onRetry}>
          <Icon name="refresh" size={13} />
          <span>Try again</span>
        </button>
      </div>
    );
  }

  const server = box?.kind === "container" && box.command.trim() !== "";

  return (
    <div className="box-empty">
      <Icon name="box" size={24} />
      {server ? (
        <>
          <h2>{box.name}</h2>
          <p>Open the server on port {box.port} in a new tab. It starts automatically if asleep.</p>
          <form
            action={`/api/boxes/${encodeURIComponent(boxId)}/preview-link/${box.port}?open=1`}
            method="post"
            target="_blank"
            rel="noopener"
          >
            <button className="button pressable" data-primary="true" type="submit">
              <Icon name="external" size={13} />
              <span>Open server</span>
            </button>
          </form>
        </>
      ) : (
        <>
          <h2>This Box has no app yet</h2>
          <p>
            Ask an agent to create <code>/workspace/app/index.html</code>. The page keeps its data
            in this Box’s SQLite tables through <code>/_box/sql</code>.
          </p>
          <Link
            to="/new"
            search={{ repo: box?.repo, box: boxId }}
            className="button pressable"
            data-primary="true"
          >
            <Icon name="sparkles" size={13} />
            <span>Ask an agent to build an app</span>
          </Link>
        </>
      )}
      <div className="box-empty-more">
        <button type="button" className="button pressable" onClick={() => onPanel("settings")}>
          Settings
        </button>
        <button type="button" className="button pressable" onClick={() => onPanel("commands")}>
          Files and commands
        </button>
      </div>
    </div>
  );
};

export const BoxScreen = ({
  boxId,
  app,
  panel,
  onPanel,
  onRetry,
}: {
  boxId: string;
  app: BoxApp;
  panel: BoxPanel | undefined;
  onPanel: (panel: BoxPanel | undefined) => void;
  onRetry: () => void;
}) => {
  const sessions = useSessions();

  const navigate = useNavigate();

  const box = sessions.boxes.get(boxId);

  const [edits, setEdits] = useState<BoxEdits>({});

  const [confirming, setConfirming] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);

  const frameRef = useRef<HTMLIFrameElement>(null);

  const onFrameLoad = useBoxSnapshots(boxId, app, frameRef);

  useEffect(() => {
    if (panel === undefined) {
      onFrameLoad();
    }
  }, [panel, onFrameLoad]);

  const held = useRef(false);

  useEffect(() => {
    if (box !== undefined) {
      held.current = true;
    } else if (held.current) {
      void navigate({ to: "/", replace: true });
    }
  }, [box, navigate]);

  const back = () => {
    onPanel(undefined);
    triggerRef.current?.focus();
  };

  const repos = box === undefined ? [] : reposOf(box);

  return (
    <main className="project-page">
      <header className="header box-header">
        <SidebarButton />
        <Link to="/" className="back icon-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <div className="header-title">
          <h1>{box?.name ?? boxId}</h1>
        </div>
        {repos.length === 0 ? null : (
          <ul className="box-chips" aria-label="Projects">
            {repos.map((repo) => (
              <li key={repo} className="pill" title={repo}>
                <span className="pill-text">{shortRepo(repo)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="header-actions">
          {app.state === "ready" ? (
            <a className="button pressable" href={app.url} target="_blank" rel="noreferrer">
              <Icon name="external" size={13} />
              <span>Open</span>
            </a>
          ) : null}
          <BoxActions
            triggerRef={triggerRef}
            onPanel={onPanel}
            onDelete={() => setConfirming(true)}
          />
        </div>
      </header>
      <BoxMain
        boxId={boxId}
        box={box}
        app={app}
        hidden={panel !== undefined}
        frameRef={frameRef}
        onLoad={onFrameLoad}
        onPanel={onPanel}
        onRetry={onRetry}
      />
      {panel === "data" ? <DataPanel boxId={boxId} onBack={back} /> : null}
      {panel === "commands" ? (
        <CommandsPanel
          boxId={boxId}
          box={box}
          onBack={back}
          onSettings={() => onPanel("settings")}
        />
      ) : null}
      {panel === "followers" ? <FollowersPanel boxId={boxId} onBack={back} /> : null}
      {panel === "settings" ? (
        <SettingsPanel boxId={boxId} box={box} edits={edits} onEdit={setEdits} onBack={back} />
      ) : null}
      {confirming ? (
        <DeleteBoxDialog
          boxId={boxId}
          name={box?.name ?? boxId}
          repos={repos}
          onClose={() => setConfirming(false)}
          onDeleted={() => void navigate({ to: "/", replace: true })}
        />
      ) : null}
    </main>
  );
};

export const BoxPage = ({ boxId }: { boxId: string }) => {
  const { app, retry } = useBoxApp(boxId);

  const [panel, setPanel] = useState<BoxPanel>();

  return <BoxScreen boxId={boxId} app={app} panel={panel} onPanel={setPanel} onRetry={retry} />;
};
