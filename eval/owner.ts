import type { Entry } from "./recording.ts";
import type { Task } from "./tasks.ts";

export type Working = {
  readonly id: string;
  readonly busy: boolean;
  readonly entries: ReadonlyArray<Entry>;
};

export type Scene = {
  readonly quiet: boolean;
  readonly waiting: boolean;
  readonly asks: ReadonlyArray<{ readonly id: string; readonly call: string }>;
  readonly captain: string;
  readonly said: string;
  readonly children: ReadonlyArray<Working>;
};

export type Move =
  | { readonly to: string; readonly say: string; readonly step: "more" | "answer" }
  | { readonly to: string; readonly call: string; readonly say: string; readonly step: "answer" }
  | { readonly to: string; readonly step: "interrupt" };

const INSTALL = /\bnpm (?:install|i|ci)\b/u;

const BROKE = /npm (?:error|ERR!)|ENOENT/u;

const triedInstall = (child: Working) =>
  child.busy &&
  child.entries.some(
    ({ tool }) =>
      tool !== null && INSTALL.test(tool.args) && (tool.failed || BROKE.test(tool.output)),
  );

const started = (child: Working) =>
  child.busy && child.entries.some((entry) => entry.tool !== null);

export const nextMove = (task: Task, done: number, scene: Scene) => {
  const step = task.steps[done];

  if (step === undefined) {
    return undefined;
  }

  const stuck = scene.children.find(triedInstall);

  const due = {
    working: scene.quiet || scene.children.some(started),
    idle: scene.quiet,
    question: scene.quiet && (scene.asks.length > 0 || scene.waiting || scene.said.includes("?")),
    "install failed": stuck !== undefined,
  }[step.when];

  if (!due) {
    return undefined;
  }

  const ask = step.when === "question" ? scene.asks[0] : undefined;

  if (ask !== undefined && step.say !== undefined) {
    return { to: ask.id, call: ask.call, say: step.say, step: "answer" } satisfies Move;
  }

  const to = step.to === "captain" ? scene.captain : (stuck ?? scene.children[0])?.id;

  if (to === undefined) {
    return undefined;
  }

  return step.say === undefined
    ? ({ to, step: "interrupt" } satisfies Move)
    : ({
        to,
        say: step.say,
        step: step.when === "question" ? "answer" : "more",
      } satisfies Move);
};
