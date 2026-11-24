import { useEffect, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { sandboxAction, sandboxStatus } from "../protocol/client.ts";
import type { SandboxStatus } from "../protocol/session.ts";

export type SandboxAction = "restart" | "stop";

export type SandboxState = "running" | "on" | "off";

export type SandboxControls = {
  readonly state: SandboxState;
  readonly changing: SandboxAction | undefined;
  readonly disabled: boolean;
  readonly act: (action: SandboxAction) => void;
};

export const SANDBOX_LABEL = {
  running: "Command running",
  on: "Awake",
  off: "Asleep",
} satisfies Record<SandboxState, string>;

export const useSandbox = (endpoint: Endpoint, moment: string) => {
  const [status, setStatus] = useState<SandboxStatus>();

  useEffect(() => {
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

export const useSandboxActions = ({
  endpoint,
  status,
  running,
  onStatus,
  onNote,
}: {
  endpoint: Endpoint;
  status: SandboxStatus | undefined;
  running: boolean;
  onStatus: (status: SandboxStatus) => void;
  onNote: (message: string | undefined) => void;
}) => {
  const [changing, setChanging] = useState<SandboxAction>();

  const disabled = running || changing !== undefined || status === undefined;

  const change = async (action: SandboxAction) => {
    setChanging(action);
    onNote(undefined);

    try {
      onStatus(await sandboxAction(endpoint, action));
    } catch (error) {
      onNote(error instanceof Error ? error.message : String(error));
    } finally {
      setChanging(undefined);
    }
  };

  return {
    state: running ? "running" : status?.running === true ? "on" : "off",
    changing,
    disabled,
    act: (action) => {
      if (!disabled) {
        void change(action);
      }
    },
  } satisfies SandboxControls;
};
