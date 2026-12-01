import { Link } from "@tanstack/react-router";
import { Option, Predicate, Result, Schema, Struct } from "effect";
import { useEffect, useId, useRef, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { BOX_GUIDE_CHARS } from "../protocol/box.ts";
import type {
  BoxFollower,
  BoxRow,
  BoxSqlResult,
  BoxStatus,
  UpdateBoxBody,
} from "../protocol/box.ts";
import {
  boxExec,
  boxFollowers,
  boxPreviewLink,
  boxServe,
  boxSql,
  boxStatus,
  boxStop,
  removeBoxFollower,
  updateBox,
} from "../protocol/client.ts";
import { displayName } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { Repo } from "../protocol/repo.ts";
import { Icon, Spinner } from "./icon.tsx";
import { fromLink } from "./repo-picker.tsx";
import { PAGE, useSessions } from "./sessions.tsx";

export const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

export const PANELS = {
  data: { label: "Data", icon: "columns" },
  commands: { label: "Files and commands", icon: "terminal" },
  followers: { label: "Followers", icon: "bolt" },
  settings: { label: "Settings", icon: "settings" },
} as const;

export type BoxPanel = keyof typeof PANELS;

export const reposOf = (box: BoxRow) => [box.repo, ...box.projects];

const useTask = () => {
  const [busy, setBusy] = useState(false);

  const [failure, setFailure] = useState<string>();

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailure(undefined);

    try {
      await work();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return { busy, failure, setFailure, run };
};

const useBoxStatus = (boxId: string) => {
  const [status, setStatus] = useState<BoxStatus>();

  const [failure, setFailure] = useState<string>();

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const next = await boxStatus(PAGE, boxId);

        if (active) {
          setStatus(next);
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

  return { status, setStatus, failure };
};

export const Failure = ({ message }: { message: string | undefined }) =>
  message === undefined ? null : (
    <div className="notice" data-tone="error" role="alert">
      <Icon name="alert" size={14} />
      <span>{message}</span>
    </div>
  );

export const PanelFrame = ({
  panel,
  onBack,
  children,
}: {
  panel: BoxPanel;
  onBack: () => void;
  children: ReactNode;
}) => (
  <section className="box-panel" aria-label={PANELS[panel].label} data-panel={panel}>
    <div className="box-panel-bar">
      <button type="button" autoFocus className="button pressable" onClick={onBack}>
        <Icon name="chevronLeft" size={13} />
        <span>Back to app</span>
      </button>
      <h2>{PANELS[panel].label}</h2>
    </div>
    <div className="project-page-body" data-scroll>
      <div className="project-section">{children}</div>
    </div>
  </section>
);

const FIRST_QUERY = "SELECT name FROM sqlite_master WHERE type = 'table'";

export const tableQuery = (table: string) =>
  `SELECT * FROM "${table.replaceAll('"', '""')}" LIMIT 50`;

export const TablePills = ({
  tables,
  onPick,
}: {
  tables: ReadonlyArray<string> | undefined;
  onPick: (query: string) => void;
}) => {
  if (tables === undefined) {
    return null;
  }

  return tables.length === 0 ? (
    <p className="quiet box-note">No tables yet.</p>
  ) : (
    <div className="board-channels" role="group" aria-label="Tables">
      {tables.map((table) => (
        <button
          key={table}
          type="button"
          className="preview-port-pill pressable mono"
          onClick={() => onPick(tableQuery(table))}
        >
          {table}
        </button>
      ))}
    </div>
  );
};

type Cell = BoxSqlResult["rows"][number][string] | undefined;

const cellText = (value: Cell) =>
  Predicate.isString(value) ? value : (JSON.stringify(value) ?? "");

export const SqlRows = ({ result }: { result: BoxSqlResult }) => {
  const columns = [...new Set(result.rows.flatMap((row) => Object.keys(row)))];

  return (
    <div className="kv-card">
      <div className="kv-card-head quiet tabular">
        <span>
          rowsRead: {result.rowsRead} · rowsWritten: {result.rowsWritten}
        </span>
      </div>
      {result.rows.length === 0 ? (
        <p className="quiet box-note">No rows.</p>
      ) : (
        <div className="box-rows" tabIndex={0} role="region" aria-label="Query results">
          <table>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, index) => (
                <tr key={index}>
                  {columns.map((column) => (
                    <td key={column} data-empty={Predicate.isNullish(row[column]) || undefined}>
                      {cellText(row[column])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export const DataPanel = ({ boxId, onBack }: { boxId: string; onBack: () => void }) => {
  const { status, setStatus, failure: statusFailure } = useBoxStatus(boxId);

  const [query, setQuery] = useState(FIRST_QUERY);

  const [result, setResult] = useState<BoxSqlResult>();

  const { busy, failure, run } = useTask();

  const submit = () =>
    run(async () => {
      setResult(await boxSql(PAGE, boxId, query));
      setStatus(await boxStatus(PAGE, boxId));
    });

  return (
    <PanelFrame panel="data" onBack={onBack}>
      <TablePills tables={status?.tables} onPick={setQuery} />
      <form
        className="board-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          rows={4}
          className="mono"
          value={query}
          aria-label="SQL query"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="board-form-actions">
          <button
            type="submit"
            className="button pressable"
            data-primary="true"
            disabled={busy || query.trim() === ""}
          >
            {busy ? <Spinner size={12} /> : null}
            <span>Run SQL</span>
          </button>
        </div>
      </form>
      <Failure message={failure ?? statusFailure} />
      {result === undefined ? null : <SqlRows result={result} />}
    </PanelFrame>
  );
};

export const ServerRow = ({
  server,
  busy,
  onStop,
  onPreview,
}: {
  server: BoxStatus["servers"][number];
  busy: boolean;
  onStop: () => void;
  onPreview: () => void;
}) => {
  const [logs, setLogs] = useState(false);

  const serving = server.state === "serving";

  return (
    <div className="kv-card">
      <div className="box-server">
        <span className="mono box-command" title={server.command}>
          :{server.port} · {server.command}
        </span>
        <span className="quiet">{serving ? "Serving" : "Stopped"}</span>
        <div className="box-server-actions">
          <button
            type="button"
            className="button pressable"
            aria-expanded={logs}
            onClick={() => setLogs((open) => !open)}
          >
            Logs
          </button>
          {serving ? (
            <>
              <button
                type="button"
                className="button pressable"
                disabled={busy}
                onClick={onPreview}
              >
                Preview
              </button>
              <button type="button" className="button pressable" disabled={busy} onClick={onStop}>
                <Icon name="stop" size={12} />
                <span>Stop</span>
              </button>
            </>
          ) : null}
        </div>
      </div>
      {logs ? (
        <pre className="kv-value">
          {server.tail.length === 0 ? "(no output yet)" : server.tail.join("\n")}
        </pre>
      ) : null}
    </div>
  );
};

export const FollowersList = ({
  followers,
  rows,
  busy,
  onRemove,
}: {
  followers: ReadonlyArray<BoxFollower>;
  rows: Rows;
  busy: boolean;
  onRemove: (session: string) => void;
}) =>
  followers.length === 0 ? (
    <p className="quiet box-note">
      No session follows this Box. Ask an agent to follow an event and it gets a turn when a call
      emits one.
    </p>
  ) : (
    <>
      <p className="quiet box-note">
        Each of these sessions gets a turn when a call emits an event it follows.
      </p>
      {followers.map(({ session, events }) => {
        const row = rows.get(session);

        const name = row === undefined ? session : displayName(row);

        return (
          <div key={session} className="kv-card box-follower">
            <div className="box-follower-text">
              <Link
                to="/s/$sessionId"
                params={{ sessionId: session }}
                className="box-follower-name"
              >
                {name}
              </Link>
              <span className="quiet mono">{events.join(", ")}</span>
            </div>
            <button
              type="button"
              className="button pressable"
              aria-label={`Remove ${name}`}
              disabled={busy}
              onClick={() => onRemove(session)}
            >
              Remove
            </button>
          </div>
        );
      })}
    </>
  );

export const FollowersPanel = ({ boxId, onBack }: { boxId: string; onBack: () => void }) => {
  const { rows } = useSessions();

  const [followers, setFollowers] = useState<ReadonlyArray<BoxFollower>>();

  const { busy, failure, setFailure, run } = useTask();

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const next = await boxFollowers(PAGE, boxId);

        if (active) {
          setFollowers(next);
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
  }, [boxId, setFailure]);

  return (
    <PanelFrame panel="followers" onBack={onBack}>
      <Failure message={failure} />
      {followers === undefined ? null : (
        <FollowersList
          followers={followers}
          rows={rows}
          busy={busy}
          onRemove={(session) =>
            void run(async () => setFollowers(await removeBoxFollower(PAGE, boxId, session)))
          }
        />
      )}
    </PanelFrame>
  );
};

export const ServerControls = ({
  box,
  status,
  busy,
  onStart,
  onSettings,
}: {
  box: BoxRow | undefined;
  status: BoxStatus | undefined;
  busy: boolean;
  onStart: () => void;
  onSettings: () => void;
}) =>
  box === undefined || box.command.trim() === "" ? (
    <div className="box-start">
      <p className="quiet box-note">No start command yet.</p>
      <button type="button" className="button pressable" onClick={onSettings}>
        Set one in Settings
      </button>
    </div>
  ) : (
    <div className="box-start">
      <code className="mono box-command" title={box.command}>
        {box.command}
      </code>
      <button type="button" className="button pressable" disabled={busy} onClick={onStart}>
        {busy ? <Spinner size={12} /> : <Icon name="play" size={12} />}
        <span>
          {status?.servers.some((each) => each.port === box.port && each.state === "serving") ===
          true
            ? "Restart"
            : "Start"}
        </span>
      </button>
    </div>
  );

export const UnsavedNotice = ({ status }: { status: BoxStatus | undefined }) =>
  status?.unsavedFilesLost === true ? (
    <div className="notice" data-tone="error" role="alert">
      Unsaved container files were lost on idle stop after pull retries failed.
    </div>
  ) : null;

const MAX_TERM_CHARS = 32_000;

const TERM_STATUS = {
  closed: "Interactive Alpine shell over WebSocket.",
  connecting: "Connecting…",
  open: "Connected to /api/boxes/…/tty",
} as const;

const ttyFrameOf = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.instanceOf(ArrayBuffer), Schema.instanceOf(Blob)]),
);

const isArrayBuffer = Schema.is(Schema.instanceOf(ArrayBuffer));

const stripAnsi = (input: string) => {
  let out = "";

  let index = 0;

  while (index < input.length) {
    if (input.charCodeAt(index) === 27 && input[index + 1] === "[") {
      index += 2;

      while (index < input.length) {
        const code = input.charCodeAt(index);

        index += 1;

        if (code >= 64 && code <= 126) {
          break;
        }
      }

      continue;
    }

    out += input[index] ?? "";
    index += 1;
  }

  return out;
};

const appendTerm = (held: string, chunk: string) => {
  const next = held + stripAnsi(chunk).replaceAll("\r\n", "\n");

  return next.length > MAX_TERM_CHARS ? next.slice(next.length - MAX_TERM_CHARS) : next;
};

export const LinuxTerminal = ({ boxId }: { boxId: string }) => {
  const [state, setState] = useState<"closed" | "connecting" | "open">("closed");

  const [transcript, setTranscript] = useState("");

  const [line, setLine] = useState("");

  const [failure, setFailure] = useState<string>();

  const socketRef = useRef<WebSocket | null>(null);

  const outputRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const pre = outputRef.current;

    if (pre !== null) {
      pre.scrollTop = pre.scrollHeight;
    }
  }, [transcript]);

  useEffect(
    () => () => {
      socketRef.current?.close();
      socketRef.current = null;
    },
    [boxId],
  );

  const disconnect = () => {
    socketRef.current?.close();
    socketRef.current = null;
    setState("closed");
  };

  const connect = () => {
    disconnect();
    setFailure(undefined);
    setState("connecting");

    const url = new URL(`/api/boxes/${boxId}/tty`, window.location.href);

    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

    const decoder = new TextDecoder();

    const socket = new WebSocket(url.toString());

    socket.binaryType = "arraybuffer";
    socketRef.current = socket;

    socket.addEventListener("open", () => {
      setState("open");
    });

    socket.addEventListener("message", (event) => {
      const frame = ttyFrameOf(event.data);

      if (Option.isNone(frame)) {
        return;
      }

      if (Predicate.isString(frame.value)) {
        const text = frame.value;

        setTranscript((held) => appendTerm(held, text));
      } else if (isArrayBuffer(frame.value)) {
        const text = decoder.decode(new Uint8Array(frame.value), { stream: true });

        setTranscript((held) => appendTerm(held, text));
      } else {
        void frame.value.arrayBuffer().then((buf) => {
          const text = decoder.decode(new Uint8Array(buf), { stream: true });

          setTranscript((held) => appendTerm(held, text));
        });
      }
    });

    socket.addEventListener("close", () => {
      if (socketRef.current === socket) {
        socketRef.current = null;
        setState("closed");
      }
    });

    socket.addEventListener("error", () => {
      setFailure("Terminal connection failed.");
    });
  };

  const sendLine = () => {
    const socket = socketRef.current;

    if (socket === null || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    socket.send(`${line}\n`);
    setLine("");
  };

  const sendInterrupt = () => {
    const socket = socketRef.current;

    if (socket !== null && socket.readyState === WebSocket.OPEN) {
      socket.send("\u0003");
    }
  };

  return (
    <div className="board-form">
      <div className="box-form-foot">
        <span className="quiet">{TERM_STATUS[state]}</span>
        {state === "closed" ? (
          <button type="button" className="button pressable" data-primary="true" onClick={connect}>
            <Icon name="terminal" size={12} />
            <span>Open terminal</span>
          </button>
        ) : (
          <div className="box-form-foot">
            <button type="button" className="button pressable" onClick={sendInterrupt}>
              <span>Ctrl-C</span>
            </button>
            <button type="button" className="button pressable" onClick={disconnect}>
              <span>Disconnect</span>
            </button>
          </div>
        )}
      </div>
      <Failure message={failure} />
      {transcript === "" && state === "closed" ? null : (
        <pre ref={outputRef} className="kv-value box-output">
          {transcript === "" ? "Waiting for shell…" : transcript}
        </pre>
      )}
      {state === "open" ? (
        <form
          className="board-form"
          onSubmit={(event) => {
            event.preventDefault();
            sendLine();
          }}
        >
          <input
            className="mono"
            value={line}
            aria-label="Terminal input"
            placeholder="Type a shell command and press Enter"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => setLine(event.target.value)}
          />
        </form>
      ) : null}
    </div>
  );
};

export const CommandsPanel = ({
  boxId,
  box,
  onBack,
  onSettings,
}: {
  boxId: string;
  box: BoxRow | undefined;
  onBack: () => void;
  onSettings: () => void;
}) => {
  const { status, setStatus, failure: statusFailure } = useBoxStatus(boxId);

  const [command, setCommand] = useState("");

  const [output, setOutput] = useState<string>();

  const [note, setNote] = useState<string>();

  const [preview, setPreview] = useState<{ readonly port: number; readonly url: string }>();

  const exec = useTask();

  const serve = useTask();

  const execute = () =>
    exec.run(async () => {
      const result = await boxExec(PAGE, boxId, command);

      setOutput(`${result.output}\n[exit ${result.exit}]`);
      setStatus(await boxStatus(PAGE, boxId));
    });

  const start = (target: BoxRow) =>
    serve.run(async () => {
      setNote(undefined);

      const result = await boxServe(PAGE, boxId, {
        command: target.command.trim(),
        setup: target.setup.trim() || "auto",
        port: target.port,
      });

      setNote(result.detail);

      if (result.url !== undefined) {
        setPreview({ port: target.port, url: result.url });
      }

      setStatus(await boxStatus(PAGE, boxId));
    });

  const stop = (port: number) =>
    serve.run(async () => {
      setNote(undefined);
      setStatus(await boxStop(PAGE, boxId, port));
      setPreview((held) => (held?.port === port ? undefined : held));
    });

  const show = (port: number) =>
    serve.run(async () => {
      const { url } = await boxPreviewLink(PAGE, boxId, port);

      setPreview({ port, url });
    });

  return (
    <PanelFrame panel="commands" onBack={onBack}>
      <UnsavedNotice status={status} />
      <h3 className="box-panel-heading">Run a command</h3>
      <form
        className="board-form"
        onSubmit={(event) => {
          event.preventDefault();
          void execute();
        }}
      >
        <input
          className="mono"
          value={command}
          aria-label="Command"
          placeholder="ls -la /workspace"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => setCommand(event.target.value)}
        />
        <div className="box-form-foot">
          <span className="quiet">
            {box?.kind === "linux"
              ? "Runs in this Box’s persistent Alpine Linux VM."
              : "Starts this Box’s container."}
          </span>
          <button
            type="submit"
            className="button pressable"
            data-primary="true"
            disabled={exec.busy || command.trim() === ""}
          >
            {exec.busy ? <Spinner size={12} /> : null}
            <span>Run</span>
          </button>
        </div>
      </form>
      <Failure message={exec.failure} />
      {output === undefined ? null : <pre className="kv-value box-output">{output}</pre>}
      {box?.kind === "linux" ? (
        <>
          <h3 className="box-panel-heading">Linux terminal</h3>
          <LinuxTerminal boxId={boxId} />
        </>
      ) : (
        <>
          <h3 className="box-panel-heading">Container server</h3>
          <ServerControls
            box={box}
            status={status}
            busy={serve.busy}
            onStart={() => {
              if (box !== undefined) {
                void start(box);
              }
            }}
            onSettings={onSettings}
          />
        </>
      )}
      <Failure message={serve.failure ?? statusFailure} />
      {note === undefined ? null : <div className="notice">{note}</div>}
      {status?.servers.map((server) => (
        <ServerRow
          key={server.port}
          server={server}
          busy={serve.busy}
          onStop={() => void stop(server.port)}
          onPreview={() => void show(server.port)}
        />
      ))}
      {preview !== undefined &&
      status?.servers.some((each) => each.port === preview.port && each.state === "serving") ===
        true ? (
        <div className="box-port">
          <div className="box-server">
            <span className="mono box-command">:{preview.port}</span>
            <a className="button pressable" href={preview.url} target="_blank" rel="noreferrer">
              <Icon name="external" size={13} />
              <span>Open</span>
            </a>
          </div>
          <iframe
            key={preview.url}
            className="box-port-frame"
            src={preview.url}
            sandbox={SANDBOX}
            title={`Port ${preview.port}`}
          />
        </div>
      ) : null}
    </PanelFrame>
  );
};

export type BoxEdits = {
  readonly description?: string;
  readonly guide?: string;
  readonly projects?: ReadonlyArray<string>;
  readonly adding?: string;
  readonly setup?: string;
  readonly command?: string;
  readonly port?: string;
};

export const draftOf = (box: BoxRow, edits: BoxEdits) => ({
  description: edits.description ?? box.description,
  guide: edits.guide ?? box.guide,
  projects: edits.projects ?? box.projects,
  adding: edits.adding ?? "",
  setup: edits.setup ?? box.setup,
  command: edits.command ?? box.command,
  port: edits.port ?? String(box.port),
});

const FIELDS = [
  "description",
  "guide",
  "adding",
  "setup",
  "command",
  "port",
] as const satisfies ReadonlyArray<keyof BoxEdits>;

const sameRepos = (one: BoxEdits["projects"], other: BoxEdits["projects"]) =>
  one === other ||
  (one !== undefined &&
    other !== undefined &&
    one.length === other.length &&
    one.every((repo) => other.includes(repo)));

export const remainingEdits = (current: BoxEdits, sent: BoxEdits) =>
  Struct.omit(current, [
    ...FIELDS.filter((field) => current[field] === sent[field]),
    ...(sameRepos(current.projects, sent.projects) ? (["projects"] as const) : []),
  ]) satisfies BoxEdits;

const repoOf = Schema.decodeUnknownOption(Repo);

export const typedRepo = (text: string) => repoOf(fromLink(text).trim());

export const withRepo = (box: BoxRow, chosen: ReadonlyArray<string>, repo: string) =>
  repo === box.repo || chosen.includes(repo) ? chosen : [...chosen, repo];

const BAD_REPO = "Enter a repository as owner/repo.";

const NOT_ADDED = "Click Add to include this project before saving, or clear the field.";

export const updateOf = (box: BoxRow, edits: BoxEdits) => {
  const draft = draftOf(box, edits);

  const port = Number(draft.port);

  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    return Result.fail("Port must be between 1024 and 65535.");
  }

  if (draft.adding.trim() !== "") {
    return Result.fail(NOT_ADDED);
  }

  return Result.succeed({
    description: draft.description.trim(),
    guide: draft.guide.trim(),
    projects: draft.projects,
    setup: draft.setup.trim(),
    command: draft.command.trim(),
    port,
  } satisfies UpdateBoxBody);
};

export const shareable = (
  box: BoxRow,
  known: ReadonlyArray<string>,
  chosen: ReadonlyArray<string>,
) => [...new Set([...known, ...box.projects, ...chosen])].filter((repo) => repo !== box.repo);

const ProjectsField = ({
  box,
  known,
  chosen,
  text,
  onText,
  onChange,
}: {
  box: BoxRow;
  known: ReadonlyArray<string>;
  chosen: ReadonlyArray<string>;
  text: string;
  onText: (text: string) => void;
  onChange: (projects: ReadonlyArray<string>, adding: string) => void;
}) => {
  const [invalid, setInvalid] = useState(false);

  const invalidId = useId();

  const add = () =>
    Option.match(typedRepo(text), {
      onNone: () => setInvalid(text.trim() !== ""),
      onSome: (repo) => {
        setInvalid(false);
        onChange(withRepo(box, chosen, repo), "");
      },
    });

  return (
    <fieldset className="box-projects">
      <legend>Projects</legend>
      <p className="quiet box-note">
        Every agent working on a checked project can use this Box and sees its guide above in its
        prompt.
      </p>
      <label className="box-project">
        <input type="checkbox" checked disabled readOnly />
        <span className="mono">{box.repo}</span>
        <span className="quiet">Home</span>
      </label>
      {shareable(box, known, chosen).map((repo) => (
        <label key={repo} className="box-project">
          <input
            type="checkbox"
            checked={chosen.includes(repo)}
            onChange={(event) =>
              onChange(
                event.target.checked ? [...chosen, repo] : chosen.filter((each) => each !== repo),
                text,
              )
            }
          />
          <span className="mono">{repo}</span>
        </label>
      ))}
      <div className="box-project-add">
        <input
          className="mono"
          value={text}
          placeholder="owner/repo"
          aria-label="Add another project"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? invalidId : undefined}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => {
            onText(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          className="button pressable"
          disabled={text.trim() === ""}
          onClick={add}
        >
          Add
        </button>
      </div>
      {invalid ? (
        <p id={invalidId} className="box-note box-invalid" role="alert">
          {BAD_REPO}
        </p>
      ) : null}
    </fieldset>
  );
};

export const SettingsForm = ({
  box,
  known,
  edits,
  saving,
  failure,
  note,
  onEdit,
  onSave,
}: {
  box: BoxRow;
  known: ReadonlyArray<string>;
  edits: BoxEdits;
  saving: boolean;
  failure: string | undefined;
  note: string | undefined;
  onEdit: (edits: BoxEdits) => void;
  onSave: () => void;
}) => {
  const draft = draftOf(box, edits);

  const guideId = useId();

  return (
    <form
      className="board-form box-settings"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <fieldset className="box-settings-fields" disabled={saving}>
        <label className="box-field">
          <span className="quiet">Description</span>
          <input
            value={draft.description}
            maxLength={240}
            placeholder="One line on what this Box is for"
            onChange={(event) => onEdit({ ...edits, description: event.target.value })}
          />
        </label>
        <label className="box-field">
          <span className="box-field-head">
            <span className="quiet">Guide</span>
            <span className="quiet tabular" data-counter="guide">
              {draft.guide.length} / {BOX_GUIDE_CHARS}
            </span>
          </span>
          <textarea
            rows={6}
            value={draft.guide}
            maxLength={BOX_GUIDE_CHARS}
            aria-describedby={guideId}
            placeholder="Check the issues table before you start work. Add a row when you find a bug."
            onChange={(event) => onEdit({ ...edits, guide: event.target.value })}
          />
        </label>
        <p id={guideId} className="quiet box-note">
          Agents see this with the Box. Say when they should read from it and write to it.
        </p>
        <ProjectsField
          box={box}
          known={known}
          chosen={draft.projects}
          text={draft.adding}
          onText={(adding) => onEdit({ ...edits, adding })}
          onChange={(projects, adding) => onEdit({ ...edits, projects, adding })}
        />
        <fieldset className="box-container">
          <legend>Container</legend>
          <p className="quiet box-note">Only for a Box that runs its own server.</p>
          <label className="box-field">
            <span className="quiet">Setup command</span>
            <input
              className="mono"
              value={draft.setup}
              maxLength={500}
              placeholder="pnpm install"
              onChange={(event) => onEdit({ ...edits, setup: event.target.value })}
            />
          </label>
          <label className="box-field">
            <span className="quiet">Start command</span>
            <input
              className="mono"
              value={draft.command}
              maxLength={500}
              placeholder="npx vite --host 0.0.0.0 --port 5173 --strictPort"
              onChange={(event) => onEdit({ ...edits, command: event.target.value })}
            />
          </label>
          <label className="box-field">
            <span className="quiet">Primary port</span>
            <input
              className="mono tabular"
              inputMode="numeric"
              value={draft.port}
              onChange={(event) =>
                onEdit({ ...edits, port: event.target.value.replaceAll(/\D/gu, "") })
              }
            />
          </label>
        </fieldset>
      </fieldset>
      <Failure message={failure} />
      <div className="box-form-foot">
        <span className="quiet" role="status">
          {note}
        </span>
        <button type="submit" className="button pressable" data-primary="true" disabled={saving}>
          {saving ? <Spinner size={12} /> : null}
          <span>Save</span>
        </button>
      </div>
    </form>
  );
};

export const SettingsPanel = ({
  boxId,
  box,
  edits,
  onEdit,
  onBack,
}: {
  boxId: string;
  box: BoxRow | undefined;
  edits: BoxEdits;
  onEdit: Dispatch<SetStateAction<BoxEdits>>;
  onBack: () => void;
}) => {
  const { projects } = useSessions();

  const { busy, failure, setFailure, run } = useTask();

  const [saved, setSaved] = useState<BoxRow>();

  const base =
    saved !== undefined && (box === undefined || saved.updated >= box.updated) ? saved : box;

  const save = (target: BoxRow) =>
    Result.match(updateOf(target, edits), {
      onFailure: setFailure,
      onSuccess: (update) => {
        void run(async () => {
          setSaved(await updateBox(PAGE, boxId, update));
          onEdit((current) => remainingEdits(current, edits));
        });
      },
    });

  return (
    <PanelFrame panel="settings" onBack={onBack}>
      {base === undefined ? (
        <p className="quiet box-note">Loading…</p>
      ) : (
        <SettingsForm
          box={base}
          known={projects}
          edits={edits}
          saving={busy}
          failure={failure}
          note={saved !== undefined && Object.keys(edits).length === 0 ? "Saved." : undefined}
          onEdit={onEdit}
          onSave={() => save(base)}
        />
      )}
    </PanelFrame>
  );
};
