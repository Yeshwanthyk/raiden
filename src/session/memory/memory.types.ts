export interface State {
  phase: "compacting" | "forked" | "idle" | "indexing" | "ready";
  entries: number;
  cursor: number;
  edited: boolean;
  resetDone: boolean;
  ckpt: "none" | "valid";
  servedBad: boolean;
  cacheBusted: boolean;
  blocked: boolean;
}

export type Step =
  | { action: "IndexStart"; params?: []; state?: Partial<State> }
  | { action: "IndexDone"; params?: []; state?: Partial<State> }
  | { action: "AppendEntry"; params?: []; state?: Partial<State> }
  | { action: "ApplyEdit"; params?: []; state?: Partial<State> }
  | { action: "ApplyReset"; params?: []; state?: Partial<State> }
  | { action: "CompactStart"; params?: []; state?: Partial<State> }
  | { action: "CompactFinish"; params?: []; state?: Partial<State> }
  | { action: "CompactStale"; params?: []; state?: Partial<State> }
  | { action: "ForkSession"; params?: []; state?: Partial<State> }
  | { action: "Done"; params?: []; state?: Partial<State> };

export type Action = Step["action"];

export type Initial = { action?: undefined; state: Partial<State> };
