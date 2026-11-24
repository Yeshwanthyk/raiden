import { useEffect, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { sandboxAction, sandboxStatus } from "../protocol/client.ts";
import type { SandboxStatus } from "../protocol/session.ts";
import { Icon, Spinner } from "./icon.tsx";
import { usePopover } from "./popover.ts";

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
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const [changing, setChanging] = useState(false);

  const awake = status?.running === true;

  const chip: Chip = changing ? "changing" : awake ? "on" : "off";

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
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className="sandbox-chip pressable"
        aria-haspopup="menu"
        aria-expanded={open}
        data-sandbox={chip}
        title={
          awake ? "Sandbox awake — click to sleep or restart" : "Sandbox asleep — click to resume"
        }
        onClick={() => setOpen((shown) => !shown)}
      >
        {chip === "changing" ? (
          <Spinner size={11} />
        ) : (
          <span className="sandbox-mark" aria-hidden="true" />
        )}
        <span className="chip-label">{awake ? "Awake" : "Asleep"}</span>
      </button>
      {mounted ? (
        <div className="model-menu" role="menu" {...menu}>
          <div className="model-group-name">
            <span>
              {running ? "A command is running" : awake ? "Sandbox awake" : "Sandbox asleep"}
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
              <Icon name={action === "restart" ? "refresh" : "stop"} size={13} />
              <span>{action === "restart" ? "Restart" : "Stop"}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
