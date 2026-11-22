export interface State {
  lock: "commit" | "exec" | "free";
  tool: "cut" | "ended" | "failed" | "idle" | "orphan" | "running" | "settling" | "taken";
  box: "clean" | "dirty";
  proc: "live" | "none";
  stale: boolean;
  lost: boolean;
  push: "checked" | "none";
  pull: "clean" | "dirty" | "none";
  stuck: boolean;
  under: boolean;
}

export type Step =
  | { action: "Write"; params?: []; state?: Partial<State> }
  | { action: "Take"; params?: []; state?: Partial<State> }
  | { action: "Spawn"; params?: []; state?: Partial<State> }
  | { action: "Change"; params?: []; state?: Partial<State> }
  | { action: "Exit"; params?: []; state?: Partial<State> }
  | { action: "Fail"; params?: []; state?: Partial<State> }
  | { action: "Settle"; params?: []; state?: Partial<State> }
  | { action: "Land"; params?: []; state?: Partial<State> }
  | { action: "Drop"; params?: []; state?: Partial<State> }
  | { action: "Ended"; params?: []; state?: Partial<State> }
  | { action: "Release"; params?: []; state?: Partial<State> }
  | { action: "Lose"; params?: []; state?: Partial<State> }
  | { action: "Hasty"; params?: []; state?: Partial<State> }
  | { action: "Kill"; params?: []; state?: Partial<State> }
  | { action: "Expired"; params?: []; state?: Partial<State> }
  | { action: "Orphaned"; params?: []; state?: Partial<State> }
  | { action: "Restart"; params?: []; state?: Partial<State> }
  | { action: "Reconcile"; params?: []; state?: Partial<State> }
  | { action: "Check"; params?: []; state?: Partial<State> }
  | { action: "Push"; params?: []; state?: Partial<State> }
  | { action: "Ship"; params?: []; state?: Partial<State> }
  | { action: "Committed"; params?: []; state?: Partial<State> };

export type Action = Step["action"];

export type Initial = { action?: undefined; state: Partial<State> };
