import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { BoxSqlResult, BoxStatus } from "../protocol/box.ts";
import {
  boxExec,
  boxPreviewLink,
  boxServe,
  boxSql,
  boxStatus,
  boxStop,
  createBox,
  deleteBox,
  updateBox,
} from "../protocol/client.ts";
import { boxesFor } from "../protocol/list.ts";
import { Icon, Spinner } from "./icon.tsx";
import { SidebarButton } from "./layout.tsx";
import { usePopover } from "./popover.ts";
import { PAGE, useSessions } from "./sessions.tsx";

type Tab = "preview" | "sql" | "exec" | "config";

const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

export const BoxesPanel = ({ repo }: { repo: string }) => {
  const sessions = useSessions();

  const navigate = useNavigate();

  const boxes = boxesFor(sessions.boxes, repo);

  const [name, setName] = useState("");

  const [description, setDescription] = useState("");

  const [command, setCommand] = useState("");

  const [port, setPort] = useState("5173");

  const [busy, setBusy] = useState(false);

  const [failure, setFailure] = useState<string>();

  const submit = async () => {
    const slug = name.trim().toLowerCase();

    if (slug === "") {
      return;
    }

    const portNum = Number(port) || 5173;

    setBusy(true);
    setFailure(undefined);

    try {
      const created = await createBox(PAGE, {
        repo,
        name: slug,
        description: description.trim(),
        command: command.trim(),
        port: portNum,
      });

      setName("");
      setDescription("");
      setCommand("");
      await navigate({ to: "/b/$boxId", params: { boxId: created.id } });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="project-panel project-compact">
      <div className="quiet">
        Shared Boxes for <span className="mono">{repo}</span>. Every thread and Captain on this
        project can tap into these via <code>box_sql</code>, <code>box_exec</code>,{" "}
        <code>box_serve</code>, and <code>box_fetch</code>.
      </div>
      {failure === undefined ? null : (
        <div className="notice" data-tone="error">
          <Icon name="alert" size={14} />
          <span>{failure}</span>
        </div>
      )}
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
                <span className="board-badge tabular">:{box.port}</span>
              </div>
              {box.description === "" ? null : (
                <div className="board-row-meta quiet">{box.description}</div>
              )}
            </Link>
          ))
        )}
      </div>
      <form
        className="board-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="board-form-row box-new-row">
          <label className="box-field">
            <span className="quiet">Name</span>
            <input
              value={name}
              placeholder="board, staging, db"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="box-field">
            <span className="quiet">Port</span>
            <input
              className="tabular"
              inputMode="numeric"
              value={port}
              placeholder="5173"
              onChange={(event) => setPort(event.target.value.replaceAll(/\D/gu, ""))}
            />
          </label>
        </div>
        <label className="box-field">
          <span className="quiet">Description</span>
          <input
            value={description}
            placeholder="Optional"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label className="box-field">
          <span className="quiet">Start command</span>
          <input
            value={command}
            placeholder="pnpm dev --port 5173"
            onChange={(event) => setCommand(event.target.value)}
          />
        </label>
        <div className="board-form-actions">
          <button
            type="submit"
            className="button pressable"
            data-primary="true"
            disabled={busy || name.trim() === ""}
          >
            {busy ? <Spinner size={12} /> : <Icon name="plus" size={12} />}
            <span>Create Box</span>
          </button>
        </div>
      </form>
    </div>
  );
};

export const NewBoxPage = ({ repo }: { repo: string | undefined }) => {
  const sessions = useSessions();

  const target = repo ?? sessions.projects[0] ?? "";

  return (
    <main className="project-page">
      <header className="header box-header">
        <Link to="/" className="back icon-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <SidebarButton />
        <div className="header-title">
          <h1>New Box</h1>
          {target === "" ? null : <div className="box-sub quiet">{target}</div>}
        </div>
      </header>
      <div className="project-page-body" data-scroll>
        {target === "" ? (
          <div className="quiet">Create a session for a repository first.</div>
        ) : (
          <BoxesPanel repo={target} />
        )}
      </div>
    </main>
  );
};

const BoxActions = ({ onDelete }: { onDelete: () => void }) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="popover" ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="icon-button pressable"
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
          <button
            type="button"
            role="menuitem"
            className="popover-item"
            data-danger="true"
            onClick={() => {
              triggerRef.current?.focus();
              setOpen(false);
              onDelete();
            }}
          >
            <Icon name="x" size={15} />
            <span>Delete Box</span>
          </button>
        </div>
      ) : null}
    </div>
  );
};

const DeleteBoxDialog = ({
  boxId,
  name,
  repo,
  onClose,
  onDeleted,
}: {
  boxId: string;
  name: string;
  repo: string | undefined;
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

  const [target] = useState({ name, repo });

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
            {target.repo === undefined ? "its repo" : <span className="mono">{target.repo}</span>}{" "}
            will lose access to it.
          </p>
        </div>
        {failure === undefined ? null : (
          <div className="notice" data-tone="error" role="alert">
            <Icon name="alert" size={14} />
            <span>{failure}</span>
          </div>
        )}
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

export const BoxPage = ({ boxId }: { boxId: string }) => {
  const sessions = useSessions();

  const navigate = useNavigate();

  const box = sessions.boxes.get(boxId);

  const [tab, setTab] = useState<Tab>("preview");

  const [status, setStatus] = useState<BoxStatus>();

  const [previewUrl, setPreviewUrl] = useState<string>();

  const [device, setDevice] = useState<"desktop" | "phone">("desktop");

  const [showLogs, setShowLogs] = useState(false);

  const [sqlText, setSqlText] = useState("SELECT name FROM sqlite_master WHERE type = 'table'");

  const [sqlResult, setSqlResult] = useState<BoxSqlResult>();

  const [execCmd, setExecCmd] = useState("");

  const [execOut, setExecOut] = useState<string>();

  const [editedDesc, setEditedDesc] = useState<string>();

  const [editedSetup, setEditedSetup] = useState<string>();

  const [editedCmd, setEditedCmd] = useState<string>();

  const [editedPort, setEditedPort] = useState<string>();

  const [busy, setBusy] = useState(false);

  const [failure, setFailure] = useState<string>();

  const [note, setNote] = useState<string>();

  const [confirming, setConfirming] = useState(false);

  const held = useRef(false);

  useEffect(() => {
    if (box !== undefined) {
      held.current = true;
    } else if (held.current) {
      void navigate({ to: "/", replace: true });
    }
  }, [box, navigate]);

  const description = editedDesc ?? box?.description ?? "";

  const setup = editedSetup ?? box?.setup ?? "";

  const command = editedCmd ?? box?.command ?? "";

  const port = editedPort ?? (box === undefined ? "5173" : String(box.port));

  const refresh = async () => {
    try {
      const next = await boxStatus(PAGE, boxId);

      setStatus(next);

      const livePort = next.servers.find((each) => each.state === "serving")?.port;

      if (livePort !== undefined) {
        const link = await boxPreviewLink(PAGE, boxId, livePort);

        setPreviewUrl(link.url);
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const next = await boxStatus(PAGE, boxId);

        if (!active) {
          return;
        }

        setStatus(next);

        const livePort = next.servers.find((each) => each.state === "serving")?.port;

        if (livePort !== undefined) {
          const link = await boxPreviewLink(PAGE, boxId, livePort);

          if (active) {
            setPreviewUrl(link.url);
          }
        }
      } catch (error) {
        if (active) {
          setFailure(error instanceof Error ? error.message : String(error));
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [boxId]);

  const start = async () => {
    setBusy(true);
    setFailure(undefined);
    setNote(undefined);

    try {
      const res = await boxServe(PAGE, boxId, {
        command: command.trim() || undefined,
        setup: setup.trim() || "auto",
        port: Number(port) || 5173,
      });

      if (res.url !== undefined) {
        setPreviewUrl(res.url);
      }

      setNote(res.detail);
      await refresh();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);

    try {
      const next = await boxStop(PAGE, boxId, Number(port) || 5173);

      setStatus(next);
      setPreviewUrl(undefined);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const runSql = async () => {
    if (sqlText.trim() === "") {
      return;
    }

    setBusy(true);
    setFailure(undefined);

    try {
      setSqlResult(await boxSql(PAGE, boxId, sqlText));
      await refresh();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const runExec = async () => {
    if (execCmd.trim() === "") {
      return;
    }

    setBusy(true);
    setFailure(undefined);

    try {
      const res = await boxExec(PAGE, boxId, execCmd);

      setExecOut(`${res.output}\n[exit ${res.exit}]`);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const saveConfig = async () => {
    const portNum = Number(port);

    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65_535) {
      setFailure("Port must be between 1024 and 65535.");

      return;
    }

    setBusy(true);
    setFailure(undefined);
    setNote(undefined);

    try {
      await updateBox(PAGE, boxId, {
        description: description.trim(),
        setup: setup.trim(),
        command: command.trim(),
        port: portNum,
      });
      setNote("Saved Box settings.");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const activeServer =
    status?.servers.find((each) => each.state === "serving") ?? status?.servers[0];

  return (
    <main className="project-page">
      <header className="header box-header">
        <Link to="/" className="back icon-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <SidebarButton />
        <div className="header-title">
          <h1 className="mono" title={box?.name ?? boxId}>
            {box?.name ?? boxId}
          </h1>
          <div className="box-sub quiet">
            {box === undefined ? boxId : `${box.repo} · ${box.id} · :${box.port}`}
          </div>
        </div>
        <div className="header-actions">
          {activeServer?.state === "serving" ? (
            <>
              <button
                type="button"
                className="button pressable"
                data-primary="true"
                disabled={busy || command.trim() === ""}
                onClick={() => void start()}
              >
                {busy ? <Spinner size={12} /> : <Icon name="play" size={12} />}
                <span>Restart</span>
              </button>
              <button
                type="button"
                className="button pressable"
                disabled={busy}
                onClick={() => void stop()}
              >
                <Icon name="stop" size={12} />
                <span>Stop</span>
              </button>
            </>
          ) : null}
          {previewUrl === undefined ? null : (
            <a className="button pressable" href={previewUrl} target="_blank" rel="noreferrer">
              <Icon name="external" size={13} />
              <span>Open</span>
            </a>
          )}
          <BoxActions onDelete={() => setConfirming(true)} />
        </div>
      </header>
      <div className="panel-tabs box-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === "preview"}
          onClick={() => setTab("preview")}
        >
          <span>Preview</span>
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === "sql"}
          onClick={() => setTab("sql")}
        >
          <span>SQLite</span>
          {status === undefined ? null : (
            <span className="tab-count tabular">{status.tables.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === "exec"}
          onClick={() => setTab("exec")}
        >
          <span>Exec</span>
        </button>
        <button
          type="button"
          role="tab"
          className="tab"
          aria-selected={tab === "config"}
          onClick={() => setTab("config")}
        >
          <span>Config</span>
        </button>
      </div>
      {failure === undefined ? null : (
        <div className="notice box-banner" data-tone="error">
          <Icon name="alert" size={14} />
          <span>{failure}</span>
        </div>
      )}
      {note === undefined ? null : <div className="notice box-banner">{note}</div>}
      {tab === "preview" ? (
        <div className="changes preview" data-device={device}>
          {previewUrl === undefined || activeServer?.state !== "serving" ? (
            <div className="preview-stopped box-stopped">
              <Icon name="box" size={20} />
              <p className="box-stopped-title">
                {activeServer?.state === "serving"
                  ? "No preview link for the running server"
                  : "Box server is stopped"}
              </p>
              {command.trim() === "" ? (
                <>
                  <p className="quiet">
                    No start command yet. Set one in Config, or ask any session to call box_serve.
                  </p>
                  <button
                    type="button"
                    className="button pressable"
                    onClick={() => setTab("config")}
                  >
                    Open Config
                  </button>
                </>
              ) : (
                <>
                  <code className="quiet mono">{command}</code>
                  <button
                    type="button"
                    className="button pressable"
                    data-primary="true"
                    disabled={busy}
                    onClick={() => void start()}
                  >
                    {busy ? <Spinner size={12} /> : <Icon name="play" size={12} />}
                    <span>{activeServer?.state === "serving" ? "Restart" : "Start"}</span>
                  </button>
                </>
              )}
              {activeServer === undefined || activeServer.tail.length === 0 ? null : (
                <pre>{activeServer.tail.join("\n")}</pre>
              )}
            </div>
          ) : (
            <>
              <div className="preview-bar">
                <span className="quiet mono box-command" title={activeServer.command}>
                  {`:${activeServer.port} · ${activeServer.command}`}
                </span>
                <button
                  type="button"
                  className="icon-button pressable"
                  aria-label="Toggle logs"
                  aria-pressed={showLogs}
                  onClick={() => setShowLogs((open) => !open)}
                >
                  <Icon name="terminal" size={13} />
                </button>
                <div className="preview-device">
                  <button
                    type="button"
                    className="icon-button pressable"
                    aria-label="Desktop preview"
                    aria-pressed={device === "desktop"}
                    onClick={() => setDevice("desktop")}
                  >
                    <Icon name="monitor" size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-button pressable"
                    aria-label="Phone preview"
                    aria-pressed={device === "phone"}
                    onClick={() => setDevice("phone")}
                  >
                    <Icon name="phone" size={14} />
                  </button>
                </div>
              </div>
              {showLogs ? (
                <div className="preview-logs">
                  <pre>
                    {activeServer.tail.length === 0
                      ? "(no output yet)"
                      : activeServer.tail.join("\n")}
                  </pre>
                </div>
              ) : null}
              <div className="preview-stage">
                <iframe
                  key={previewUrl}
                  className="preview-frame"
                  src={previewUrl}
                  sandbox={SANDBOX}
                  title="Box preview"
                />
              </div>
            </>
          )}
        </div>
      ) : null}
      {tab === "sql" ? (
        <div className="project-page-body" data-scroll>
          <div className="project-section">
            {status !== undefined && status.tables.length > 0 ? (
              <div className="board-channels">
                {status.tables.map((table) => (
                  <button
                    key={table}
                    type="button"
                    className="preview-port-pill pressable mono"
                    onClick={() => setSqlText(`SELECT * FROM ${table} LIMIT 50`)}
                  >
                    {table}
                  </button>
                ))}
              </div>
            ) : null}
            <form
              className="board-form"
              onSubmit={(event) => {
                event.preventDefault();
                void runSql();
              }}
            >
              <textarea
                rows={4}
                className="mono"
                value={sqlText}
                aria-label="SQL query"
                onChange={(event) => setSqlText(event.target.value)}
              />
              <div className="board-form-actions">
                <button
                  type="submit"
                  className="button pressable"
                  data-primary="true"
                  disabled={busy}
                >
                  Run SQL
                </button>
              </div>
            </form>
            {sqlResult === undefined ? null : (
              <div className="kv-card">
                <div className="kv-card-head quiet tabular">
                  <span>
                    rowsRead: {sqlResult.rowsRead} · rowsWritten: {sqlResult.rowsWritten}
                  </span>
                </div>
                <pre className="kv-value">{JSON.stringify(sqlResult.rows, null, 2)}</pre>
              </div>
            )}
          </div>
        </div>
      ) : null}
      {tab === "exec" ? (
        <div className="project-page-body" data-scroll>
          <div className="project-section">
            <form
              className="board-form"
              onSubmit={(event) => {
                event.preventDefault();
                void runExec();
              }}
            >
              <input
                className="mono"
                value={execCmd}
                aria-label="Command"
                placeholder="Shell command inside this Box's container…"
                onChange={(event) => setExecCmd(event.target.value)}
              />
              <div className="board-form-actions">
                <button
                  type="submit"
                  className="button pressable"
                  data-primary="true"
                  disabled={busy || execCmd.trim() === ""}
                >
                  Run
                </button>
              </div>
            </form>
            {execOut === undefined ? null : <pre className="kv-value">{execOut}</pre>}
          </div>
        </div>
      ) : null}
      {tab === "config" ? (
        <div className="project-page-body" data-scroll>
          <div className="project-section">
            <form
              className="board-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveConfig();
              }}
            >
              <label className="box-field">
                <span className="quiet">Description</span>
                <input
                  value={description}
                  onChange={(event) => setEditedDesc(event.target.value)}
                />
              </label>
              <label className="box-field">
                <span className="quiet">Setup command (optional)</span>
                <input
                  className="mono"
                  value={setup}
                  placeholder="pnpm install"
                  onChange={(event) => setEditedSetup(event.target.value)}
                />
              </label>
              <label className="box-field">
                <span className="quiet">Start command</span>
                <input
                  className="mono"
                  value={command}
                  placeholder="npx vite --host 0.0.0.0 --port 5173 --strictPort"
                  onChange={(event) => setEditedCmd(event.target.value)}
                />
              </label>
              <label className="box-field">
                <span className="quiet">Primary port</span>
                <input
                  className="mono tabular"
                  inputMode="numeric"
                  value={port}
                  onChange={(event) => setEditedPort(event.target.value.replaceAll(/\D/gu, ""))}
                />
              </label>
              <div className="board-form-actions">
                <button
                  type="button"
                  className="button pressable box-delete"
                  data-danger="true"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  Delete Box
                </button>
                <button
                  type="submit"
                  className="button pressable"
                  data-primary="true"
                  disabled={busy}
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
      {confirming ? (
        <DeleteBoxDialog
          boxId={boxId}
          name={box?.name ?? boxId}
          repo={box?.repo}
          onClose={() => setConfirming(false)}
          onDeleted={() => void navigate({ to: "/", replace: true })}
        />
      ) : null}
    </main>
  );
};
