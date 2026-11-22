export interface State {
  lock: "commit" | "exec" | "free";
  tool: "cut" | "ended" | "failed" | "idle" | "running" | "taken";
  box: "clean" | "dirty";
  proc: "live" | "none";
  stale: boolean;
  lost: boolean;
}

export type Step =
  | { action: "Pulled"; params?: []; state?: Partial<State> }
  | { action: "Write"; params?: []; state?: Partial<State> }
  | { action: "Take"; params?: []; state?: Partial<State> }
  | { action: "Spawn"; params?: []; state?: Partial<State> }
  | { action: "Change"; params?: []; state?: Partial<State> }
  | { action: "Exit"; params?: []; state?: Partial<State> }
  | { action: "Fail"; params?: []; state?: Partial<State> }
  | { action: "Settled"; params?: [string | number]; state?: Partial<State> }
  | { action: "Release"; params?: []; state?: Partial<State> }
  | { action: "Recover"; params?: []; state?: Partial<State> }
  | { action: "Kill"; params?: []; state?: Partial<State> }
  | { action: "Restart"; params?: []; state?: Partial<State> }
  | { action: "Reconcile"; params?: []; state?: Partial<State> }
  | { action: "Push"; params?: []; state?: Partial<State> }
  | { action: "Ship"; params?: []; state?: Partial<State> }
  | { action: "Committed"; params?: []; state?: Partial<State> };

export type Action = Step["action"];

export type Initial = { action?: undefined; state: Partial<State> };
