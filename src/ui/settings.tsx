import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import type { Origin } from "../protocol/client.ts";
import {
  beginChatgpt,
  dropKey,
  forgetChatgpt,
  modelsStatus,
  storeKey,
} from "../protocol/client.ts";
import { Login, OFFER, unlocked } from "../providers/contract.ts";
import type { ModelsStatus, Vendor } from "../providers/contract.ts";

const WAIT = 2000;

const origin = () => ({ base: window.location.origin, headers: {} }) satisfies Origin;

export const useModels = (live: boolean) => {
  const [status, setStatus] = useState<ModelsStatus>();

  const [error, setError] = useState<string>();

  const run = useCallback(async (request: Promise<ModelsStatus>) => {
    try {
      setStatus(await request);
      setError(undefined);
    } catch (error_) {
      setError(String(error_));
    }
  }, []);

  const pending = status !== undefined && Login.guards.pending(status.chatgpt);

  useEffect(() => {
    if (!live) {
      return;
    }

    let current = true;

    const load = async () => {
      try {
        const next = await modelsStatus(origin());

        if (current) {
          setStatus(next);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(String(error_));
        }
      }
    };

    void load();

    const timer = pending ? setInterval(() => void load(), WAIT) : undefined;

    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [live, pending]);

  return { status, error, run };
};

export const signedIn = (status: ModelsStatus | undefined) =>
  status === undefined
    ? []
    : OFFER.filter(({ provider }) => unlocked(status, provider)).map(({ name }) => name);

const Row = ({
  title,
  detail,
  provider,
  children,
}: {
  title: string;
  detail: string;
  provider: string;
  children?: React.ReactNode;
}) => (
  <div className="settings-row" data-provider={provider}>
    <div className="settings-text">
      <span className="settings-title">{title}</span>
      <span className="quiet">{detail}</span>
    </div>
    <div className="settings-control">{children}</div>
  </div>
);

const Chatgpt = ({
  login,
  run,
}: {
  login: Login;
  run: (request: Promise<ModelsStatus>) => Promise<void>;
}) => (
  <>
    <Row
      title="ChatGPT"
      provider="chatgpt"
      detail={Login.match(login, {
        signed_out: (out) => out.error ?? "Sign in with your ChatGPT subscription.",
        pending: () => "Waiting for you to enter the code.",
        active: () => "Signed in. The Worker refreshes the token.",
        needs_login: () => "The login ran out. Sign in again.",
      })}
    >
      {Login.match(login, {
        signed_out: () => (
          <button
            type="button"
            className="state-button"
            onClick={() => void run(beginChatgpt(origin()))}
          >
            Sign in
          </button>
        ),
        pending: () => (
          <button
            type="button"
            className="state-button"
            onClick={() => void run(forgetChatgpt(origin()))}
          >
            Cancel
          </button>
        ),
        active: () => (
          <button
            type="button"
            className="state-button"
            onClick={() => void run(forgetChatgpt(origin()))}
          >
            Sign out
          </button>
        ),
        needs_login: () => (
          <button
            type="button"
            className="state-button"
            onClick={() => void run(beginChatgpt(origin()))}
          >
            Sign in again
          </button>
        ),
      })}
    </Row>
    {Login.guards.pending(login) ? (
      <div className="device-code" data-state="pending">
        <span className="quiet">Open the link and enter this code</span>
        <code className="device-user-code">{login.userCode}</code>
        <div className="device-actions">
          <a className="state-button" href={login.url} target="_blank" rel="noreferrer">
            Open ChatGPT
          </a>
          <button
            type="button"
            className="state-button"
            onClick={() => void navigator.clipboard.writeText(login.userCode)}
          >
            Copy code
          </button>
          <span className="quiet device-wait">
            <span className="spinner" />
            Waiting
          </span>
        </div>
      </div>
    ) : null}
  </>
);

const KeyRow = ({
  vendor,
  name,
  active,
  run,
}: {
  vendor: Vendor;
  name: string;
  active: boolean;
  run: (request: Promise<ModelsStatus>) => Promise<void>;
}) => {
  const [key, setKey] = useState("");

  const [testing, setTesting] = useState(false);

  const [refused, setRefused] = useState<string>();

  const save = async () => {
    setTesting(true);
    setRefused(undefined);

    try {
      const next = await storeKey(origin(), vendor, key.trim());

      setKey("");
      await run(Promise.resolve(next));
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Row
      title={name}
      provider={vendor}
      detail={
        refused ??
        (active ? "Key saved." : `Paste your ${name} API key. raiden tests it before saving.`)
      }
    >
      {active ? (
        <button
          type="button"
          className="state-button"
          onClick={() => void run(dropKey(origin(), vendor))}
        >
          Remove
        </button>
      ) : (
        <form
          className="key-form"
          data-refused={refused === undefined ? undefined : true}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <input
            type="password"
            aria-label={`${name} API key`}
            placeholder="API key"
            autoComplete="off"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <button type="submit" className="state-button" disabled={testing || key.trim() === ""}>
            {testing ? <span className="spinner" /> : null}
            {testing ? "Testing" : "Save"}
          </button>
        </form>
      )}
    </Row>
  );
};

export const Settings = () => {
  const { status, error, run } = useModels(true);

  return (
    <main className="settings">
      <header className="chat-header">
        <Link to="/" className="back" aria-label="Sessions">
          ‹
        </Link>
        <span className="chat-title">Settings</span>
      </header>
      <section className="settings-section" aria-label="Models">
        <h2 className="settings-heading">Models</h2>
        {error === undefined ? null : (
          <div className="notice" data-tone="error">
            {error}
          </div>
        )}
        <Row title="Workers AI" provider="cloudflare" detail="Always on. No key needed." />
        {status === undefined ? (
          <div className="quiet">Loading…</div>
        ) : (
          <>
            <Chatgpt login={status.chatgpt} run={run} />
            <KeyRow
              vendor="opencode-go"
              name="OpenCode Go"
              active={status["opencode-go"] === "active"}
              run={run}
            />
            <KeyRow
              vendor="anthropic"
              name="Anthropic"
              active={status.anthropic === "active"}
              run={run}
            />
          </>
        )}
      </section>
    </main>
  );
};
