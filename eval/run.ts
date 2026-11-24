import { randomUUID } from "node:crypto";
import { Clock, Effect, FileSystem, Option, Queue } from "effect";
import { capture, child, failure, served } from "../cli/client.ts";
import { say } from "../cli/common.ts";
import {
  changes,
  createSession,
  interrupt,
  listSessions,
  sessionDebug,
  submit,
  upload,
} from "../src/protocol/client.ts";
import type { Origin } from "../src/protocol/client.ts";
import type { Row } from "../src/protocol/home.ts";
import type { ModelChoice } from "../src/providers/contract.ts";
import { answerTo } from "./answers.ts";
import { nextMove } from "./owner.ts";
import type { Move, Scene } from "./owner.ts";
import { entriesOf, see, timed, UNSEEN, usageOf } from "./recording.ts";
import type { OwnerMessage, Recording, Seen, Session } from "./recording.ts";
import { REPO, SCREENSHOT } from "./tasks.ts";
import type { Task } from "./tasks.ts";
import { checkTree } from "./tree.ts";
import { Signal, watchList, watchSession } from "./watch.ts";

const QUIET = "30 seconds";

const CAP_MS = 40 * 60_000;

const HINT = "raiden doctor";

const RUNNING: ReadonlySet<string> = new Set([
  "new",
  "cloning",
  "running_turn",
  "running_command",
  "shipping",
  "resuming",
]);

type Known = {
  readonly row: Row;
  readonly seen: Seen;
  readonly states: ReadonlyArray<{ readonly at: number; readonly ui: string }>;
};

type Held = {
  readonly known: ReadonlyMap<string, Known>;
  readonly owner: ReadonlyArray<OwnerMessage>;
  readonly done: number;
};

const listed = (held: Held, row: Row, at: number) => {
  const known = held.known.get(row.id) ?? { row, seen: UNSEEN, states: [] };

  const ui = row.ui._tag;

  const states = known.states.at(-1)?.ui === ui ? known.states : [...known.states, { at, ui }];

  return {
    ...held,
    known: new Map(held.known).set(row.id, { ...known, row, states }),
  } satisfies Held;
};

const viewed = (held: Held, signal: Extract<Signal, { readonly _tag: "Seen" }>, at: number) => {
  const known = held.known.get(signal.id);

  const seen = see(known?.seen ?? UNSEEN, signal.view, at);

  return known === undefined || Option.isNone(seen)
    ? held
    : ({
        ...held,
        known: new Map(held.known).set(signal.id, { ...known, seen: seen.value }),
      } satisfies Held);
};

const ours = (held: Held, row: Row, captain: string) =>
  row.id === captain ||
  (row.parent !== null && row.parent !== undefined && held.known.has(row.parent));

const said = (held: Held) => held.owner.map(({ text }) => text.trim());

const sceneOf = (held: Held, captain: string, still: boolean) => {
  const all = [...held.known.values()];

  const working = all.some(({ row, seen }) => seen.busy || RUNNING.has(row.ui._tag));

  const own = held.known.get(captain);

  const lines = own === undefined ? [] : entriesOf(own.seen, said(held), false);

  return {
    quiet: still && !working,
    waiting: own?.states.at(-1)?.ui === "waiting",
    captain,
    said: lines.findLast((entry) => entry.role === "assistant")?.text ?? "",
    children: all.flatMap(({ row, seen }) =>
      row.id === captain
        ? []
        : [{ id: row.id, busy: seen.busy, entries: entriesOf(seen, said(held), true) }],
    ),
  } satisfies Scene;
};

const act = Effect.fn("eval.act")(function* (origin: Origin, move: Move) {
  const endpoint = { ...origin, session: move.to };

  yield* say(move.step === "interrupt" ? `  stopping ${move.to}` : `  telling ${move.to}`);

  yield* move.step === "interrupt"
    ? served(HINT, async () => interrupt(endpoint))
    : served(HINT, async () => submit(endpoint, move.say, randomUUID()));
});

const sessionOf = Effect.fn("eval.session")(function* (
  origin: Origin,
  held: Held,
  known: Known,
  captain: string,
) {
  const { row, seen, states } = known;

  const endpoint = { ...origin, session: row.id };

  const debug = yield* served(HINT, async () => sessionDebug(endpoint));

  const { diff } = yield* served(HINT, async () => changes(endpoint));

  const submitted = debug.events.flatMap(({ kind, at }) => (kind === "submitted" ? [at] : []));

  const entries = entriesOf(seen, said(held), row.id !== captain);

  return {
    id: row.id,
    parent: row.id === captain ? null : (row.parent ?? null),
    kind: row.kind ?? "session",
    whole: entries.filter((entry) => entry.role === "user").length === submitted.length,
    entries: timed(entries, submitted),
    events: debug.events.map(({ at, kind, op }) => ({ at, kind, op })),
    states,
    diff: row.id === captain ? "" : diff,
    failure: seen.failure,
  } satisfies Session;
});

const fixture = Effect.fn("eval.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;

  const dir = `${yield* fs.makeTempDirectoryScoped({ prefix: "raiden-eval-" })}/fixture`;

  const cloned = yield* capture(
    child("gh", ["repo", "clone", REPO, dir, "--", "--depth", "1", "--quiet"]),
  );

  const head = yield* capture(child("git", ["-C", dir, "rev-parse", "HEAD"]));

  if (!cloned.ok || !head.ok || !(yield* fs.exists(`${dir}/crew/package.json`))) {
    return yield* failure(
      "eval_fixture",
      `${REPO} has no crew folder on its default branch`,
      "Push eval/fixture.patch there first",
    );
  }

  return { dir, commit: head.stdout.trim() };
});

const opened = Effect.fn("eval.open")(function* (origin: Origin, task: Task, model: ModelChoice) {
  const fs = yield* FileSystem.FileSystem;

  const id = `eval-${task.id}-${randomUUID().slice(0, 6)}`;

  const files = yield* Effect.forEach(task.files, (name) =>
    Effect.gen(function* () {
      const bytes = yield* fs.readFile(new URL(name, import.meta.url).pathname);

      const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });

      return (yield* served(HINT, async () => upload({ ...origin, session: id }, blob, SCREENSHOT)))
        .file;
    }),
  );

  yield* served(HINT, async () =>
    createSession(
      origin,
      { id, repo: REPO, text: task.open, files, kind: "captain", title: `Eval ${task.id}`, model },
      randomUUID(),
    ),
  );

  return id;
});

const watch = Effect.fn("eval.watch")(function* (
  origin: Origin,
  task: Task,
  captain: string,
  bus: Queue.Queue<Signal>,
  start: Held,
) {
  const scope = yield* Effect.scope;

  const began = yield* Clock.currentTimeMillis;

  const watching = new Set<string>();

  const admit = Effect.fn("eval.admit")(function* (held: Held, row: Row) {
    if (!ours(held, row, captain)) {
      return held;
    }

    if (!watching.has(row.id)) {
      watching.add(row.id);

      yield* say(`  watching ${row.id}`);
      yield* Effect.forkIn(watchSession({ ...origin, session: row.id }, bus), scope);
    }

    return listed(held, row, yield* Clock.currentTimeMillis);
  });

  let held = start;

  while ((yield* Clock.currentTimeMillis) - began < CAP_MS) {
    const signal = yield* Queue.take(bus).pipe(Effect.timeoutOption(QUIET));

    const at = yield* Clock.currentTimeMillis;

    if (Option.isSome(signal)) {
      held = Signal.$is("Listed")(signal.value)
        ? yield* admit(held, signal.value.row)
        : viewed(held, signal.value, at);
    } else {
      const { sessions } = yield* served(HINT, async () => listSessions(origin));

      for (const row of sessions) {
        held = yield* admit(held, row);
      }
    }

    const scene = sceneOf(held, captain, Option.isNone(signal));

    const move = nextMove(task, held.done, scene);

    if (move !== undefined) {
      yield* act(origin, move);

      held = {
        ...held,
        done: held.done + 1,
        owner: [
          ...held.owner,
          {
            to: move.to,
            text: move.step === "interrupt" ? "" : move.say,
            files: 0,
            at,
            step: move.step,
          },
        ],
      };
    } else if (scene.quiet) {
      return { held, ended: "quiet" as const };
    }
  }

  yield* Effect.forEach([...held.known.keys()], (session) =>
    served(HINT, async () => interrupt({ ...origin, session })).pipe(Effect.ignore),
  );

  return { held, ended: "time" as const };
});

export const runTask = Effect.fn("eval.run")(function* (
  origin: Origin,
  task: Task,
  side: "before" | "after",
  model: ModelChoice,
) {
  const answer = answerTo(task.id);

  if (answer === undefined) {
    return yield* failure("eval_answer", `No answers for ${task.id}`, "Add them", 2);
  }

  const { dir, commit } = yield* fixture();

  const bus = yield* Queue.unbounded<Signal>();

  yield* Effect.forkScoped(watchList(origin, bus));

  const began = yield* Clock.currentTimeMillis;

  const captain = yield* opened(origin, task, model);

  yield* say(`  Captain ${captain} on ${commit.slice(0, 8)}`);

  const open = {
    to: captain,
    text: task.open,
    files: task.files.length,
    at: began,
    step: "open",
  } satisfies OwnerMessage;

  const { held, ended } = yield* watch(origin, task, captain, bus, {
    known: new Map(),
    owner: [open],
    done: 0,
  });

  const stopped = yield* Clock.currentTimeMillis;

  const known = [...held.known.values()];

  const sessions = yield* Effect.forEach(known, (one) => sessionOf(origin, held, one, captain));

  const patches = sessions.flatMap(({ id, parent, diff }) =>
    parent === captain && diff !== "" ? [{ id, diff }] : [],
  );

  const spent = known.map(({ seen }) => usageOf(seen));

  return {
    task: task.id,
    side,
    captain,
    commit,
    model: `${model.provider}/${model.model}`,
    owner: held.owner,
    sessions,
    ...(yield* checkTree(dir, patches, answer)),
    usage: {
      tokens: spent.reduce((sum, { tokens }) => sum + tokens, 0),
      dollars: spent.reduce((sum, { dollars }) => sum + dollars, 0),
    },
    minutes: Math.round((stopped - began) / 6000) / 10,
    ended,
  } satisfies Recording;
});
