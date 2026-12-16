import type { Refusal } from "./state.ts";

const REASONS = {
  no_project: "this action requires a project",
  not_ready: "the repository is not ready",
  pulled: "this session is pulled to a machine",
  busy: "the session is busy",
  locked: "a pull, a command or a fork is running; try again when it ends",
  no_changes: "there is nothing new to hand off",
  conflict: "the key is taken",
  not_failed: "nothing failed",
  not_pulled: "the session is not pulled",
  already_pulled: "the session is already pulled",
  stale: "this session moved on",
  deleted: "this session is deleted",
  no_pr: "this session has no linked pull request",
} as const satisfies Record<typeof Refusal.Type, string>;

export const reasonOf = (reason: typeof Refusal.Type) => REASONS[reason];
