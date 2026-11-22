import { useEffect, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { previewLink } from "../protocol/client.ts";
import type { Server as ServerSchema } from "../protocol/session.ts";

type Server = typeof ServerSchema.Type;

type Link =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "ready"; readonly url: string; readonly server: Server | undefined };

const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

const Stopped = ({ server }: { server: Server | undefined }) => (
  <div className="preview-stopped" data-state="stopped">
    <div className="notice">Dev server stopped; ask raiden to restart it.</div>
    {server === undefined || server.tail.length === 0 ? null : <pre>{server.tail.join("\n")}</pre>}
  </div>
);

export const Preview = ({
  endpoint,
  servers,
}: {
  endpoint: Endpoint;
  servers: ReadonlyArray<Server> | undefined;
}) => {
  const [port, setPort] = useState("5173");
  const [asked, setAsked] = useState({ port: "5173", reload: 0 });
  const [link, setLink] = useState<Link>({ state: "loading" });

  useEffect(() => {
    let current = true;

    void (async () => {
      try {
        const answer = await previewLink(endpoint, asked.port);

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
  }, [endpoint, asked]);

  const server =
    link.state === "ready"
      ? (servers?.find((each) => String(each.port) === asked.port) ?? link.server)
      : undefined;

  const state = server?.state;

  const was = useRef(state);

  useEffect(() => {
    if (was.current === "stopped" && state === "serving") {
      setAsked((last) => ({ ...last, reload: last.reload + 1 }));
    }

    was.current = state;
  }, [state]);

  return (
    <div className="changes preview" data-state={link.state}>
      <form
        className="preview-bar"
        onSubmit={(event) => {
          event.preventDefault();
          setLink({ state: "loading" });
          setAsked((last) => ({ port, reload: last.reload + 1 }));
        }}
      >
        <div className="address">
          <span className="address-prefix">port </span>
          <input
            className="tabular"
            inputMode="numeric"
            value={port}
            aria-label="Port"
            onChange={(event) => setPort(event.target.value.replaceAll(/\D/gu, ""))}
          />
          <button type="submit" className="address-go" aria-label="Reload" disabled={port === ""}>
            ↻
          </button>
        </div>
        {link.state === "ready" ? (
          <a
            className="address-go"
            href={link.url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open in a new tab"
          >
            ↗
          </a>
        ) : null}
      </form>
      {link.state === "failed" ? (
        <div className="notice" data-tone="error">
          {link.detail}
        </div>
      ) : null}
      {link.state === "ready" && server?.state === "stopped" ? <Stopped server={server} /> : null}
      {link.state === "ready" && server?.state !== "stopped" ? (
        <iframe
          key={link.url}
          className="preview-frame"
          src={link.url}
          sandbox={SANDBOX}
          title="Preview"
        />
      ) : null}
    </div>
  );
};
