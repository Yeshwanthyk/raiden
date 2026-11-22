import { useEffect, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { sandboxAction, sandboxStatus } from "../protocol/client.ts";
import type { SandboxStatus } from "../protocol/session.ts";

type Chip = "off" | "on" | "changing";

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

export const SandboxChip = ({
  endpoint,
  status,
  running,
  onStatus,
  onError,
}: {
  endpoint: Endpoint;
  status: SandboxStatus | undefined;
  running: boolean;
  onStatus: (status: SandboxStatus) => void;
  onError: (message: string) => void;
}) => {
  const [open, setOpen] = useState(false);

  const [changing, setChanging] = useState(false);

  const chip: Chip = changing ? "changing" : status?.running === true ? "on" : "off";

  const act = async (action: "stop" | "restart") => {
    setOpen(false);
    setChanging(true);

    try {
      onStatus(await sandboxAction(endpoint, action));
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setChanging(false);
    }
  };

  return (
    <div className="model-picker">
      <button
        type="button"
        className="model-chip sandbox-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        data-sandbox={chip}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="sandbox-mark" aria-hidden="true" />
        Sandbox
      </button>
      {open ? (
        <div className="model-menu" role="menu">
          <div className="model-group-name">
            <span>
              {running ? "A command is running" : status?.running === true ? "On" : "Off"}
            </span>
          </div>
          {(["restart", "stop"] as const).map((action) => (
            <button
              type="button"
              role="menuitem"
              key={action}
              className="model-option"
              data-action={action}
              disabled={running || status === undefined}
              onClick={() => void act(action)}
            >
              {action === "restart" ? "Restart" : "Stop"}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
