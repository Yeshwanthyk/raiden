import { useEffect, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { sandboxStatus } from "../protocol/client.ts";
import type { SandboxStatus } from "../protocol/session.ts";

export type SandboxState = "running" | "on" | "off";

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
