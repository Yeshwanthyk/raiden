import { useEffect, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { previewLink } from "../protocol/client.ts";
import type { Server as ServerSchema } from "../protocol/session.ts";
import { Icon, Spinner } from "./icon.tsx";

type Server = typeof ServerSchema.Type;

type Link =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "ready"; readonly url: string; readonly server: Server | undefined };

const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

const Stopped = ({
  server,
  onStartServer,
}: {
  server: Server | undefined;
  onStartServer?: (() => void) | undefined;
}) => (
  <div className="preview-stopped" data-state="stopped">
    <div className="notice">Dev server stopped; ask raiden to restart it.</div>
    {onStartServer === undefined ? null : (
      <div>
        <button type="button" className="button pressable" onClick={onStartServer}>
          <Icon name="play" size={12} />
          <span>Ask raiden to restart dev server</span>
        </button>
      </div>
    )}
    {server === undefined || server.tail.length === 0 ? null : <pre>{server.tail.join("\n")}</pre>}
  </div>
);

export const Preview = ({
  endpoint,
  servers,
  onStartServer,
}: {
  endpoint: Endpoint;
  servers: ReadonlyArray<Server> | undefined;
  onStartServer?: (() => void) | undefined;
}) => {
  const detectedPort =
    servers?.find((each) => each.state === "serving")?.port ?? servers?.[0]?.port;

  const [editedPort, setEditedPort] = useState<string>();

  const [asked, setAsked] = useState<{
    readonly port: string | undefined;
    readonly reload: number;
  }>({ port: undefined, reload: 0 });

  const [device, setDevice] = useState<"desktop" | "phone">("desktop");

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
        ) : null}
      </form>
      {servers !== undefined && servers.length > 0 ? (
        <div className="preview-ports">
          {servers.map((each) => (
            <button
              key={each.port}
              type="button"
              className="preview-port-pill pressable"
              aria-pressed={String(each.port) === activePort}
              data-serving={each.state === "serving" || undefined}
              onClick={() => openPort(String(each.port))}
            >
              <span className="preview-port-dot" aria-hidden="true" />
              <span className="tabular">:{each.port}</span>
            </button>
          ))}
        </div>
      ) : null}
      {link.state === "loading" ? (
        <div className="preview-empty quiet">
          <Spinner size={14} />
          <span>Connecting to preview…</span>
        </div>
      ) : null}
      {link.state === "failed" ? (
        <div className="preview-stopped">
          <div className="notice" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{link.detail}</span>
          </div>
          {onStartServer === undefined ? null : (
            <div>
              <button type="button" className="button pressable" onClick={onStartServer}>
                <Icon name="play" size={12} />
                <span>Ask raiden to start dev server</span>
              </button>
            </div>
          )}
        </div>
      ) : null}
      {link.state === "ready" && server?.state === "stopped" ? (
        <Stopped server={server} onStartServer={onStartServer} />
      ) : null}
      {link.state === "ready" && server?.state !== "stopped" ? (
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
