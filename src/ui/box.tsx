import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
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
                <Icon name="columns" size={12} />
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
        <div className="board-form-row">
          <input
            className="board-title-input mono"
            value={name}
            aria-label="Box name"
            placeholder="new box name (e.g. staging, board, db)"
            onChange={(event) => setName(event.target.value)}
          />
          <input
            className="board-channel-input mono tabular"
            inputMode="numeric"
            value={port}
            aria-label="Port"
            placeholder="5173"
            onChange={(event) => setPort(event.target.value.replaceAll(/\D/gu, ""))}
          />
        </div>
        <input
          value={description}
          aria-label="Description"
          placeholder="What this Box runs or stores (optional)"
          onChange={(event) => setDescription(event.target.value)}
        />
        <input
          className="mono"
          value={command}
          aria-label="Start command"
          placeholder="Start command (optional, e.g. pnpm dev -- --host 0.0.0.0 --port 5173)"
          onChange={(event) => setCommand(event.target.value)}
        />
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
    <main className="chat project-page">
      <header className="header chat-header">
        <SidebarButton />
        <div className="header-title">
          <h1 className="chat-title">New Box</h1>
          {target === "" ? null : <div className="header-sub chat-repo">{target}</div>}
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

  const remove = async () => {
    setBusy(true);

    try {
      await deleteBox(PAGE, boxId);
      await navigate({ to: "/" });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };

  const activeServer =
    status?.servers.find((each) => each.state === "serving") ?? status?.servers[0];

  return (
    <main className="chat project-page">
      <header className="header chat-header">
        <SidebarButton />
        <div className="header-title">
          <h1 className="chat-title mono">{box?.name ?? boxId}</h1>
          <div className="header-sub chat-repo">
            {box === undefined ? boxId : `${box.repo} · ${box.id} · :${box.port}`}
          </div>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="header-button button pressable"
            data-primary="true"
            disabled={busy || command.trim() === ""}
            onClick={() => void start()}
          >
            {busy ? <Spinner size={12} /> : <Icon name="play" size={12} />}
            <span>{activeServer?.state === "serving" ? "Restart" : "Start"}</span>
          </button>
          {activeServer?.state === "serving" ? (
            <button
              type="button"
              className="header-button button pressable"
              disabled={busy}
              onClick={() => void stop()}
            >
              <Icon name="stop" size={12} />
              <span>Stop</span>
            </button>
          ) : null}
          {previewUrl === undefined ? null : (
            <a
              className="header-button button pressable"
              href={previewUrl}
              target="_blank"
              rel="noreferrer"
            >
              <Icon name="external" size={13} />
              <span>Open</span>
            </a>
          )}
        </div>
      </header>
      <div className="project-subtabs box-tabs" role="tablist">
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
          <div className="preview-bar">
            <span className="quiet mono">
              {activeServer === undefined
                ? `port ${port} (not running)`
                : `:${activeServer.port} · ${activeServer.command}`}
            </span>
            <div className="composer-spacer" />
            {activeServer !== undefined ? (
              <button
                type="button"
                className="icon-button pressable"
                aria-label="Toggle logs"
                aria-pressed={showLogs}
                onClick={() => setShowLogs((open) => !open)}
              >
                <Icon name="terminal" size={13} />
              </button>
            ) : null}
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
          {showLogs && activeServer !== undefined ? (
            <div className="preview-logs">
              <pre>
                {activeServer.tail.length === 0 ? "(no output yet)" : activeServer.tail.join("\n")}
              </pre>
            </div>
          ) : null}
          {previewUrl === undefined ? (
            <div className="preview-stopped">
              <div className="notice">
                {command.trim() === ""
                  ? "No start command configured yet. Set one in Config or ask any session to call box_serve."
                  : `Box server is stopped. Press Start to run: ${command}`}
              </div>
            </div>
          ) : (
            <div className="preview-stage">
              <iframe
                key={previewUrl}
                className="preview-frame"
                src={previewUrl}
                sandbox={SANDBOX}
                title="Box preview"
              />
            </div>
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
                  className="button pressable"
                  disabled={busy}
                  onClick={() => void remove()}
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
    </main>
  );
};
