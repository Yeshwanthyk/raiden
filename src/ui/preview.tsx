import { useState } from "react";
import type { Endpoint } from "../protocol/client.ts";

export const Preview = ({ endpoint }: { endpoint: Endpoint }) => {
  const [port, setPort] = useState("5173");
  const [url, setUrl] = useState(`/api/sessions/${endpoint.session}/preview/5173/`);
  const [reload, setReload] = useState(0);

  return (
    <div className="changes preview">
      <form
        className="preview-bar"
        onSubmit={(event) => {
          event.preventDefault();
          setUrl(`/api/sessions/${endpoint.session}/preview/${port}/`);
          setReload((count) => count + 1);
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
        <a
          className="address-go"
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label="Open in a new tab"
        >
          ↗
        </a>
      </form>
      <iframe key={`${url}#${reload}`} className="preview-frame" src={url} title="Preview" />
    </div>
  );
};
