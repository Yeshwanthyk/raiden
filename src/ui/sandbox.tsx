import { useEffect, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { runSetup, sandboxStatus } from "../protocol/client.ts";
import type { SandboxStatus, Setup } from "../protocol/session.ts";
import { lasted } from "./turns.ts";

export type SandboxState = "running" | "on" | "off";

export const SANDBOX_LABEL = {
  running: "Command running",
  on: "Awake",
  off: "Asleep",
} satisfies Record<SandboxState, string>;

export const useSandbox = (endpoint: Endpoint, moment: string | undefined) => {
  const [status, setStatus] = useState<SandboxStatus>();

  useEffect(() => {
    if (moment === undefined) {
      return;
    }

    let current = true;

    void (async () => {
      try {
        const answer = await sandboxStatus(endpoint);

        if (current) {
          setStatus(answer);
        }
      } catch {
        if (current) {
          setStatus(undefined);
        }
      }
    })();

    return () => {
      current = false;
    };
  }, [endpoint, moment]);

  return { status, setStatus };
};

const STOPPED = 143;

const setupLabel = (setup: Setup | null, running: boolean) => {
  if (running) {
    return "Running…";
  }

  if (setup === null) {
    return "Not run yet";
  }

  if (setup.code === null || setup.code === STOPPED) {
    return `Stopped after ${lasted(setup.ms)}`;
  }

  return setup.code === 0
    ? `Finished in ${lasted(setup.ms)}`
    : `Exit ${setup.code} after ${lasted(setup.ms)}`;
};

export const SetupRow = ({
  endpoint,
  setup,
  running,
  onStatus,
  onStop,
}: {
  endpoint: Endpoint;
  setup: Setup | null;
  running: SandboxState | "setup";
  onStatus: (status: SandboxStatus) => void;
  onStop: () => void;
}) => {
  const [starting, setStarting] = useState(false);

  const [failure, setFailure] = useState<string>();

  const run = async () => {
    setStarting(true);
    setFailure(undefined);

    try {
      onStatus(await runSetup(endpoint));
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
    }
  };

  const live = starting || running === "setup";

  return (
    <div className="status-setup">
      <div className="status-row">
        <span>Setup</span>
        <span data-failed={(!live && setup !== null && setup.code !== 0) || undefined}>
          {setupLabel(setup, live)}
        </span>
      </div>
      {setup === null || live ? null : (
        <details open={setup.code !== 0}>
          <summary className="quiet">{setup.reason}</summary>
          <pre>{setup.tail.length === 0 ? "(no output)" : setup.tail.join("\n")}</pre>
        </details>
      )}
      {failure === undefined ? null : (
        <div className="notice" data-tone="error">
          {failure}
        </div>
      )}
      <button
        type="button"
        className="button pressable"
        disabled={running === "running" || (starting && running !== "setup")}
        onClick={running === "setup" ? onStop : () => void run()}
      >
        {running === "setup" ? "Stop setup" : "Run setup"}
      </button>
    </div>
  );
};
