import { useEffect, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { sandboxAction, sandboxStatus } from "../protocol/client.ts";
import type { SandboxStatus } from "../protocol/session.ts";
import { Icon, Spinner } from "./icon.tsx";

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

  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current !== null && !event.composedPath().includes(rootRef.current)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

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
    <div className="sandbox-controls" ref={rootRef}>
      <div className="model-picker">
        <button
          type="button"
          className="sandbox-chip pressable"
          aria-haspopup="menu"
          aria-expanded={open}
          data-sandbox={chip}
          onClick={() => setOpen((shown) => !shown)}
        >
          {chip === "changing" ? (
            <Spinner size={11} />
          ) : (
            <span className="sandbox-mark" aria-hidden="true" />
          )}
          <span>{awake ? "Awake" : "Asleep"}</span>
          <Icon name="chevronDown" size={11} />
        </button>
        {open ? (
          <div className="model-menu" role="menu">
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
      {status === undefined ? null : (
        <button
          type="button"
          className="sleep-toggle pressable"
          disabled={running || changing}
          title={awake ? "Sleep sandbox (files stay saved)" : "Resume sandbox"}
          aria-label={awake ? "Sleep" : "Resume"}
          onClick={() => void act(awake ? "stop" : "restart")}
        >
          {changing ? <Spinner size={11} /> : <Icon name={awake ? "moon" : "play"} size={12} />}
          <span>{awake ? "Sleep" : "Resume"}</span>
        </button>
      )}
    </div>
  );
};
