import { useEffect, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { previewLink, startPreview, stopPreview } from "../protocol/client.ts";
import type { SandboxStatus, Server as ServerSchema } from "../protocol/session.ts";
import { Icon, Spinner } from "./icon.tsx";
import { Reveal } from "./motion.tsx";

type Server = typeof ServerSchema.Type;

type Link =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "ready"; readonly url: string; readonly server: Server | undefined };

const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

const EXAMPLE = "pnpm dev --host 0.0.0.0 --port 5173";

const servable = (port: string) =>
  Number(port) >= 1024 && Number(port) <= 65_535 && Number(port) !== 8080;

type Command = { readonly command: string; readonly port: number };

type Custom = { readonly command: string; readonly port: string | undefined };

const StartControls = ({
  starting,
  defaultPort,
  onStart,
}: {
  starting: boolean;
  defaultPort: string;
  onStart: (input?: Command) => void;
}) => {
  const [open, setOpen] = useState(false);

  const [custom, setCustom] = useState<Custom>({ command: "", port: undefined });

  const command = custom.command.trim();

  const customPort = custom.port ?? defaultPort;

  const runnable = !starting && command !== "" && servable(customPort);

  return (
    <>
      <div className="preview-stopped-actions">
        <button
          type="button"
          className="button pressable"
          data-primary="true"
          disabled={starting}
          onClick={() => onStart()}
        >
          {starting ? <Spinner size={12} /> : <Icon name="play" size={12} />}
          <span>{starting ? "Starting dev server…" : "Start dev server"}</span>
        </button>
        <button
          type="button"
          className="button pressable"
          aria-expanded={open}
          onClick={() => setOpen((shown) => !shown)}
        >
          <Icon name="terminal" size={12} />
          <span>Custom command</span>
        </button>
      </div>
      <Reveal open={open}>
        <form
          className="board-form preview-custom"
          aria-label="Custom command"
          onSubmit={(event) => {
            event.preventDefault();

            if (runnable) {
              onStart({ command, port: Number(customPort) });
            }
          }}
        >
          <input
            className="mono"
            value={custom.command}
            aria-label="Command"
            placeholder={EXAMPLE}
            maxLength={500}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(event) => setCustom({ ...custom, command: event.target.value })}
          />
          <input
            className="mono tabular"
            inputMode="numeric"
            value={customPort}
            aria-label="Command port"
            aria-invalid={!servable(customPort) || undefined}
            title="A port from 1024 to 65535 other than 8080"
            placeholder="5173"
            onChange={(event) =>
              setCustom({ ...custom, port: event.target.value.replaceAll(/\D/gu, "") })
            }
          />
          <div className="board-form-actions">
            <button
              type="submit"
              className="button pressable"
              data-primary="true"
              disabled={!runnable}
            >
              {starting ? <Spinner size={12} /> : <Icon name="play" size={12} />}
              <span>Run</span>
            </button>
          </div>
        </form>
      </Reveal>
    </>
  );
};

type Idle = {
  readonly state: "failed" | "stopped" | "none";
  readonly text: string;
  readonly tail: ReadonlyArray<string>;
};

const idleOf = (link: Link, server: Server | undefined, port: string) => {
  if (link.state === "loading" || server?.state === "serving") {
    return undefined;
  }

  const idle: Idle =
    link.state === "failed"
      ? { state: "failed", text: link.detail, tail: [] }
      : server === undefined
        ? { state: "none", text: `No server running on port ${port} yet.`, tail: [] }
        : { state: "stopped", text: "Dev server stopped.", tail: server.tail };

  return idle;
};

export const Preview = ({
  endpoint,
  servers,
  onSandboxChange,
}: {
  endpoint: Endpoint;
  servers: ReadonlyArray<Server> | undefined;
  onSandboxChange?: ((status: SandboxStatus) => void) | undefined;
}) => {
  const detectedPort =
    servers?.find((each) => each.state === "serving")?.port ?? servers?.[0]?.port;

  const [editedPort, setEditedPort] = useState<string>();

  const [asked, setAsked] = useState<{
    readonly port: string | undefined;
    readonly reload: number;
  }>({ port: undefined, reload: 0 });

  const [device, setDevice] = useState<"desktop" | "phone">("desktop");

  const [showLogs, setShowLogs] = useState(false);

  const [starting, setStarting] = useState(false);

  const [savedNotice, setSavedNotice] = useState<string>();

  const [copied, setCopied] = useState(false);

  const [link, setLink] = useState<Link>({ state: "loading" });

  const activePort = asked.port ?? (detectedPort === undefined ? "5173" : String(detectedPort));

  const port = editedPort ?? activePort;

  useEffect(() => {
    let current = true;

    void (async () => {
      try {
        const answer = await previewLink(endpoint, activePort);

        if (current) {
          setLink({ state: "ready", url: answer.url, server: answer.server });
        }
      } catch (error) {
        if (current) {
          setLink({
            state: "failed",
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();

    return () => {
      current = false;
    };
  }, [endpoint, activePort, asked.reload]);

  const server =
    link.state === "ready"
      ? (servers?.find((each) => String(each.port) === activePort) ?? link.server)
      : undefined;

  const state = server?.state;

  const was = useRef(state);

  useEffect(() => {
    if (was.current === "stopped" && state === "serving") {
      setAsked((last) => ({ ...last, reload: last.reload + 1 }));
    }

    was.current = state;
  }, [state]);

  const openPort = (next: string) => {
    setEditedPort(next);
    setLink({ state: "loading" });
    setAsked((last) => ({ port: next, reload: last.reload + 1 }));
  };

  const launch = async (input?: Command) => {
    setStarting(true);
    setSavedNotice(undefined);

    try {
      const answer = await startPreview(endpoint, input);

      const startedPort = answer.server?.port ?? input?.port;

      if (startedPort !== undefined) {
        setEditedPort(String(startedPort));
        setAsked((last) => ({ port: String(startedPort), reload: last.reload + 1 }));
      }

      setLink({ state: "ready", url: answer.url, server: answer.server });
    } catch (error) {
      setLink({
        state: "failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (server === undefined) {
      return;
    }

    try {
      const next = await stopPreview(endpoint, server.port);

      onSandboxChange?.(next);
    } catch (error) {
      setSavedNotice(error instanceof Error ? error.message : String(error));
    }
  };

  const copyUrl = () => {
    if (link.state !== "ready") {
      return;
    }

    void navigator.clipboard.writeText(link.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const idle = idleOf(link, server, activePort);

  return (
    <div className="changes preview" data-state={link.state} data-device={device}>
      <form
        className="preview-bar"
        onSubmit={(event) => {
          event.preventDefault();
          openPort(port);
        }}
      >
        <div className="address">
          <span className="address-prefix">port </span>
          <input
            className="tabular"
            inputMode="numeric"
            value={port}
            aria-label="Port"
            onChange={(event) => setEditedPort(event.target.value.replaceAll(/\D/gu, ""))}
          />
          <button
            type="submit"
            className="address-go pressable"
            aria-label="Reload"
            disabled={port === ""}
          >
            <Icon name="refresh" size={13} />
          </button>
        </div>
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Start dev server"
          title="Start or restart dev server"
          disabled={starting}
          onClick={() => void launch()}
        >
          {starting ? <Spinner size={13} /> : <Icon name="play" size={13} />}
        </button>
        {server?.state === "serving" ? (
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Stop server"
            title="Stop server on this port"
            onClick={() => void stop()}
          >
            <Icon name="stop" size={12} />
          </button>
        ) : null}
        {server !== undefined ? (
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Server logs"
            title="Toggle server logs"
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
            title="Desktop width"
            aria-pressed={device === "desktop"}
            onClick={() => setDevice("desktop")}
          >
            <Icon name="monitor" size={14} />
          </button>
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Phone preview"
            title="Phone width (390px)"
            aria-pressed={device === "phone"}
            onClick={() => setDevice("phone")}
          >
            <Icon name="phone" size={14} />
          </button>
        </div>
        {link.state === "ready" ? (
          <>
            <button
              type="button"
              className="icon-button pressable"
              aria-label="Copy preview link"
              title={copied ? "Copied" : "Copy preview URL"}
              onClick={copyUrl}
            >
              <Icon name={copied ? "check" : "copy"} size={13} />
            </button>
            <a
              className="address-go pressable"
              href={link.url}
              target="_blank"
              rel="noreferrer"
              aria-label="Open in a new tab"
              title="Open in a new tab"
            >
              <Icon name="external" size={13} />
            </a>
          </>
        ) : null}
      </form>
      {savedNotice === undefined ? null : <div className="preview-notice quiet">{savedNotice}</div>}
      {servers !== undefined && servers.length > 0 ? (
        <div className="preview-ports">
          {servers.map((each) => (
            <button
              key={each.port}
              type="button"
              className="preview-port-pill pressable"
              aria-pressed={String(each.port) === activePort}
              data-serving={each.state === "serving" || undefined}
              title={each.command}
              onClick={() => openPort(String(each.port))}
            >
              <span className="preview-port-dot" aria-hidden="true" />
              <span className="tabular">:{each.port}</span>
            </button>
          ))}
        </div>
      ) : null}
      {showLogs && server !== undefined ? (
        <div className="preview-logs">
          <div className="preview-logs-head">
            <span className="mono">{server.command}</span>
            <span className="quiet">{server.state}</span>
          </div>
          <pre>{server.tail.length === 0 ? "(no output yet)" : server.tail.join("\n")}</pre>
        </div>
      ) : null}
      {link.state === "loading" ? (
        <div className="preview-empty quiet">
          <Spinner size={14} />
          <span>Connecting to preview…</span>
        </div>
      ) : null}
      {idle === undefined ? null : (
        <div className="preview-stopped" data-state={idle.state}>
          <div className="notice" data-tone={idle.state === "failed" ? "error" : undefined}>
            {idle.state === "failed" ? <Icon name="alert" size={14} /> : null}
            <span>{idle.text}</span>
          </div>
          <StartControls
            starting={starting}
            defaultPort={activePort}
            onStart={(input) => void launch(input)}
          />
          {idle.tail.length === 0 ? null : <pre>{idle.tail.join("\n")}</pre>}
        </div>
      )}
      {link.state === "ready" && server?.state === "serving" ? (
        <div className="preview-stage">
          <iframe
            key={link.url}
            className="preview-frame"
            src={link.url}
            sandbox={SANDBOX}
            title="Preview"
          />
        </div>
      ) : null}
    </div>
  );
};
