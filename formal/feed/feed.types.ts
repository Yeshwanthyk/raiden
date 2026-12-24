export interface State {
  ui:
    | "applied"
    | "checking"
    | "done"
    | "gone"
    | "open"
    | "sending"
    | "snoozed"
    | "stale"
    | "unknown"
    | "watching";
  status: "applied" | "done" | "none" | "open" | "stale" | "unknown";
  source: number;
  observed: number;
  checkpoint: number;
  run: "expired" | "idle" | "manualReading" | "reading" | "thinking";
  failures: number;
  paused: boolean;
  version: number;
  cardSource: number;
  draft: number;
  snooze: boolean;
  wake: boolean;
  expired: boolean;
  pending: "invoke" | "none" | "recheck" | "sync";
  pendingVersion: number;
  persisted: boolean;
  sends: number;
  recheckSource: number;
  badInfer: boolean;
  badRecheck: boolean;
  badFresh: boolean;
  badTerminal: boolean;
  lateEffect: boolean;
  kind: "check" | "reminder" | "task" | "watch";
  inboxBriefs: number;
}

export type Step =
  | { action: "SourceChange"; params?: []; state?: Partial<State> }
  | { action: "Age"; params?: []; state?: Partial<State> }
  | { action: "StartScheduled"; params?: []; state?: Partial<State> }
  | { action: "StartManual"; params?: []; state?: Partial<State> }
  | { action: "Quiet"; params?: []; state?: Partial<State> }
  | { action: "Infer"; params?: []; state?: Partial<State> }
  | { action: "Post"; params?: []; state?: Partial<State> }
  | { action: "Retire"; params?: []; state?: Partial<State> }
  | { action: "Fail"; params?: []; state?: Partial<State> }
  | { action: "Timeout"; params?: []; state?: Partial<State> }
  | { action: "Late"; params?: []; state?: Partial<State> }
  | { action: "StaleEdit"; params?: []; state?: Partial<State> }
  | { action: "SaveEdit"; params?: []; state?: Partial<State> }
  | { action: "Snooze"; params?: []; state?: Partial<State> }
  | { action: "Alarm"; params?: []; state?: Partial<State> }
  | { action: "DoneCard"; params?: []; state?: Partial<State> }
  | { action: "Restore"; params?: []; state?: Partial<State> }
  | { action: "RestoreTerminal"; params?: []; state?: Partial<State> }
  | { action: "ApplyStart"; params?: []; state?: Partial<State> }
  | { action: "RejectRecheck"; params?: []; state?: Partial<State> }
  | { action: "StaleApply"; params?: []; state?: Partial<State> }
  | { action: "Attempt"; params?: []; state?: Partial<State> }
  | { action: "ApplyAbort"; params?: []; state?: Partial<State> }
  | { action: "AbortStale"; params?: []; state?: Partial<State> }
  | { action: "Dispatch"; params?: []; state?: Partial<State> }
  | { action: "RestartCheck"; params?: []; state?: Partial<State> }
  | { action: "RestartSend"; params?: []; state?: Partial<State> }
  | { action: "Applied"; params?: []; state?: Partial<State> }
  | { action: "Unconfirmed"; params?: []; state?: Partial<State> }
  | { action: "Pause"; params?: []; state?: Partial<State> }
  | { action: "Delete"; params?: []; state?: Partial<State> }
  | { action: "Done"; params?: []; state?: Partial<State> };

export type Action = Step["action"];

export type Initial = { action?: undefined; state: Partial<State> };
