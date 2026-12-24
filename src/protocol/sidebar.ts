import { Ui } from "../session/state.ts";
import { subtitleText } from "./subtitle.ts";
import { ago, captainSubtitle, displayName, orphaned } from "./list.ts";
import type { Row } from "./home.ts";

const FAILURES = {
  clone: "Clone failed",
  sign_in: "Sign in again",
  blocked: "Blocked",
  run: "Turn failed",
  ship: "Hand-off failed",
} as const;

export const slotToneOf = (row: Row, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? ("failed" as const) : ("quiet" as const)),
    cloning: () => "working" as const,
    ready: () => "quiet" as const,
    running_turn: () => "quiet" as const,
    running_command: () => "working" as const,
    settled: () => "quiet" as const,
    waiting: () => "waiting" as const,
    shipping: () => "working" as const,
    pr_open: ({ merged }) => (merged === true ? ("merged" as const) : ("done" as const)),
    pulled: () => "quiet" as const,
    resuming: () => "working" as const,
    error: () => "failed" as const,
    deleted: () => "quiet" as const,
  });

export const slotOf = (row: Row, now: number) =>
  Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? "Not started" : ago(row.updated, now)),
    cloning: () => "Cloning",
    ready: () => ago(row.updated, now),
    running_turn: () => ago(row.updated, now),
    running_command: (running) => running.command,
    settled: () => ago(row.updated, now),
    waiting: () => "Waiting on you",
    shipping: () => "Handing off",
    pr_open: ({ number, merged }) => (merged === true ? "Merged" : `#${number}`),
    pulled: (pulled) => `↓ ${pulled.machine}`,
    resuming: () => "Resuming",
    error: (error) => FAILURES[error.cause],
    deleted: () => "Deleted",
  });

export const subtitleOf = (
  row: Row,
  crew: ReadonlyArray<Row>,
  now: number,
  latest: Row | undefined,
) => {
  const current =
    subtitleText(row.activity) ||
    (latest === undefined
      ? undefined
      : subtitleText(latest.activity) ||
        (latest.id === row.id ? undefined : subtitleText(displayName(latest))) ||
        "Working");

  const topic = current || captainSubtitle(row, crew) || "No messages yet";

  return Ui.match(row.ui, {
    new: () => (orphaned(row, now) ? "Not started" : topic),
    cloning: () => "Cloning",
    ready: () => topic,
    running_turn: () => topic,
    running_command: () => topic,
    settled: () => topic,
    waiting: ({ question }) => `Waiting on you: ${question}`,
    shipping: () => "Handing off",
    pr_open: ({ number, merged }) =>
      current || (merged === true ? `Merged #${number}` : `Pull request #${number}`),
    pulled: (pulled) => `Pulled to ${pulled.machine}`,
    resuming: () => "Resuming",
    error: (error) => FAILURES[error.cause],
    deleted: () => topic,
  });
};
