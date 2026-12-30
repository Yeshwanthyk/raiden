import { familyOrder } from "./efficiency.ts";
import { randomUUID } from "node:crypto";
import { Clock, Effect, FileSystem, Option, Queue, Ref, Schedule } from "effect";
import { capture, child, failure, served } from "../cli/client.ts";
import { say } from "../cli/common.ts";
import {
  answerAsk,
  changes,
  createSession,
  interrupt,
  listSessions,
  sessionDebug,
  submit,
  upload,
} from "../src/protocol/client.ts";
import type { Origin } from "../src/protocol/client.ts";
import { Ui } from "../src/session/state.ts";
import type { Row } from "../src/protocol/home.ts";
import type { SessionEvent } from "../src/protocol/session.ts";
import type { ModelChoice } from "../src/providers/contract.ts";
import { answerTo } from "./answers.ts";
import type { Answer } from "./answers.ts";
import { nextMove } from "./owner.ts";
import type { Move, Scene } from "./owner.ts";
import { entriesOf, keptOf, modelsOf, OPENS, see, timed, UNSEEN, usageOf } from "./recording.ts";
import type { OwnerMessage, Recording, Seen, Session } from "./recording.ts";
import { REPO, SCREENSHOT, taskNamed } from "./tasks.ts";
import type { Task } from "./tasks.ts";
import { checkouts } from "./tree.ts";
import { Signal, watchList, watchSession } from "./watch.ts";

const QUIET_MS = 30_000;

const CAP = "30 minutes";

const CALL = "60 seconds";

const HINT = "raiden doctor";

const asked = <A>(call: () => Promise<A>) =>
  served(HINT, call).pipe(
    Effect.timeoutOrElse({
      duration: CALL,
      orElse: () => Effect.fail(failure("request_failed", "The Worker did not answer", HINT)),
    }),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 3 }),
  );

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

type Log = Map<string, ReadonlyMap<number, SessionEvent>>;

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

export const crowded = (sessions: number, threads: number) => sessions > 1 + threads;

const said = (held: Held) => held.owner.map(({ text }) => text.trim());

const isWorking = ({ row, seen }: Known) => seen.busy || RUNNING.has(row.ui._tag);

const activity = (held: Held) =>
  JSON.stringify(
    [...held.known.values()].map(({ row, seen, states }) => [
      row.id,
      seen.busy,
      seen.entries.size,
      states.length,
    ]),
  );

const sceneOf = (held: Held, captain: string, still: boolean) => {
  const all = [...held.known.values()];

  const working = all.some(isWorking);

  return {
    quiet: still && !working,
    asks: all.flatMap(({ row }) =>
      Ui.guards.waiting(row.ui) && row.ui.call !== undefined
        ? [{ id: row.id, call: row.ui.call }]
        : [],
    ),
    captain,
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

  const key = randomUUID();

  if (move.step === "interrupt") {
    return yield* asked(async () => interrupt(endpoint));
  }

  if (move.step === "more") {
    return yield* asked(async () => submit(endpoint, move.say, key));
  }

  const result = yield* asked(async () =>
    answerAsk(endpoint, { call: move.call, text: move.say }, key),
  );

  if (!result.sent) {
    return yield* failure(
      "eval_answer",
      result.error,
      "Check the recorded question and its call",
      2,
    );
  }

  return result.receipt;
});

const noted = Effect.fn("eval.noted")(function* (origin: Origin, log: Log, id: string) {
  const { events } = yield* asked(async () => sessionDebug({ ...origin, session: id }));

  const all = new Map([
    ...(log.get(id) ?? new Map<number, SessionEvent>()),
    ...events.map((event) => [event.seq, event] as const),
  ]);

  log.set(id, all);

  return [...all.values()].toSorted((a, b) => a.seq - b.seq);
});

const observed = ({ row, seen }: Known) => {
  const usage = usageOf(seen);
  const spend = row.spend;

  return spend && spend.tokens > usage.tokens
    ? { ...usage, tokens: spend.tokens, dollars: spend.dollars, billed: !spend.estimated }
    : usage;
};

const sessionOf = Effect.fn("eval.session")(function* (
  origin: Origin,
  held: Held,
  known: Known,
  captain: string,
  log: Log,
) {
  const { row, seen, states } = known;

  const endpoint = { ...origin, session: row.id };

  const events = yield* noted(origin, log, row.id);

  const { diff } = yield* asked(async () => changes(endpoint));

  const submitted = events.flatMap(({ kind, at }) => (OPENS.has(kind) ? [at] : []));

  const unbroken = events.every(({ seq }, index) => seq === index + 1);

  const entries = entriesOf(seen, said(held), row.id !== captain);

  return {
    id: row.id,
    parent: row.id === captain ? null : (row.parent ?? null),
    kind: row.kind ?? "session",
    whole: unbroken && entries.filter((entry) => entry.role === "user").length === submitted.length,
    entries: timed(entries, submitted),
    events: events.map(({ at, kind, op }) => ({ at, kind, op })),
    states,
    diff,
    failure: seen.failure,
    aborted: seen.aborted,
    models: modelsOf(seen),
    usage: observed(known),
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

const opened = Effect.fn("eval.open")(function* (
  origin: Origin,
  task: Task,
  model: ModelChoice,
  id: string,
) {
  const fs = yield* FileSystem.FileSystem;

  const key = randomUUID();

  const files = yield* Effect.forEach(task.files, (name) =>
    Effect.gen(function* () {
      const bytes = yield* fs.readFile(new URL(name, import.meta.url).pathname);

      const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });

      return (yield* asked(async () => upload({ ...origin, session: id }, blob, SCREENSHOT))).file;
    }),
  );

  yield* asked(async () =>
    createSession(
      origin,
      { id, repo: REPO, text: task.open, files, kind: "captain", title: `Eval ${task.id}`, model },
      key,
    ),
  );
});

const stopAll = Effect.fn("eval.stop")(function* (origin: Origin, held: Held, captain: string) {
  const { sessions } = yield* asked(async () => listSessions(origin));

  const all = new Set([captain, ...held.known.keys()]);

  for (const row of familyOrder(sessions, all)) {
    all.add(row.id);
  }

  all.delete(captain);

  const order = [...all, captain];

  yield* say(`  stopping ${order.join(", ")}`);

  yield* Effect.forEach(order, (session) =>
    asked(async () => interrupt({ ...origin, session })).pipe(Effect.ignore),
  );
});

const ROUNDS = { schedule: Schedule.spaced("10 seconds"), times: 2 } as const;

const wrote = Effect.fn("eval.wrote")(function* (dir: string, captain: string, held: Held) {
  const fs = yield* FileSystem.FileSystem;

  const file = `${dir}${captain}.raw.json`;

  const known = [...held.known.values()].map(({ row, seen, states }) => ({
    row,
    states,
    busy: seen.busy,
    failure: seen.failure,
    aborted: seen.aborted,
    entries: [...seen.entries.values()],
  }));

  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(file, JSON.stringify({ captain, owner: held.owner, known }));
  yield* say(`  ${file}`);
});

const watch = Effect.fn("eval.watch")(function* (
  origin: Origin,
  task: Task,
  captain: string,
  bus: Queue.Queue<Signal>,
  state: Ref.Ref<Held>,
  threads: number,
) {
  const scope = yield* Effect.scope;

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

  let last = yield* Clock.currentTimeMillis;

  while (true) {
    const left = Math.max(0, QUIET_MS - ((yield* Clock.currentTimeMillis) - last));

    const signal = yield* Queue.take(bus).pipe(Effect.timeoutOption(left));

    const at = yield* Clock.currentTimeMillis;

    const before = yield* Ref.get(state);

    let held = before;

    if (Option.isSome(signal)) {
      held = Signal.$is("Listed")(signal.value)
        ? yield* admit(held, signal.value.row)
        : viewed(held, signal.value, at);
    } else {
      const { sessions } = yield* asked(async () => listSessions(origin));

      for (const row of familyOrder(sessions, [captain, ...held.known.keys()])) {
        held = yield* admit(held, row);
      }
    }

    yield* Ref.set(state, held);

    if (crowded(held.known.size, threads)) {
      return "spawned" as const;
    }

    if (Option.isSome(signal) && activity(held) === activity(before)) {
      continue;
    }

    last = at;

    const scene = sceneOf(held, captain, Option.isNone(signal));

    const move = nextMove(task, held.done, scene);

    if (move !== undefined) {
      yield* act(origin, move);

      const sent = {
        to: move.to,
        text: move.step === "interrupt" ? "" : move.say,
        files: 0,
        at,
        step: move.step,
      } satisfies OwnerMessage;

      yield* Ref.set(state, { ...held, done: held.done + 1, owner: [...held.owner, sent] });
    } else if (scene.quiet) {
      return "quiet" as const;
    }
  }
});

export const runTask = Effect.fn("eval.run")(function* (
  origin: Origin,
  task: Task,
  side: "before" | "after",
  model: ModelChoice,
  out: string,
) {
  const answer = answerTo(task.id);

  if (answer === undefined) {
    return yield* failure("eval_answer", `No answers for ${task.id}`, "Add them", 2);
  }

  const { dir, commit } = yield* fixture();

  const bus = yield* Queue.unbounded<Signal>();

  yield* Effect.forkScoped(watchList(origin, bus));

  const began = yield* Clock.currentTimeMillis;

  const captain = `eval-${task.id}-${randomUUID().slice(0, 6)}`;

  yield* say(`  Captain ${captain} on ${commit.slice(0, 8)}`);

  const open = {
    to: captain,
    text: task.open,
    files: task.files.length,
    at: began,
    step: "open",
  } satisfies OwnerMessage;

  const state = yield* Ref.make<Held>({ known: new Map(), owner: [open], done: 0 });

  const drain = Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;

    const signals = yield* Queue.clear(bus);

    yield* Ref.update(state, (held) =>
      signals.reduce(
        (next, signal) => (Signal.$is("Seen")(signal) ? viewed(next, signal, at) : next),
        held,
      ),
    );
  });

  const log: Log = new Map();

  yield* Ref.get(state).pipe(
    Effect.flatMap(({ known }) =>
      Effect.forEach([...known.values()].filter(isWorking), ({ row }) =>
        Effect.ignore(noted(origin, log, row.id)),
      ),
    ),
    Effect.repeat(Schedule.spaced("15 seconds")),
    Effect.forkScoped,
  );

  const stop = Ref.get(state).pipe(
    Effect.flatMap((held) => stopAll(origin, held, captain)),
    Effect.ignore,
    Effect.repeat(ROUNDS),
    Effect.andThen(drain),
  );

  const keep = Ref.get(state).pipe(Effect.flatMap((held) => wrote(out, captain, held)));

  const ended = yield* opened(origin, task, model, captain).pipe(
    Effect.andThen(watch(origin, task, captain, bus, state, answer.threads.max)),
    Effect.timeoutOption(CAP),
    Effect.map(Option.getOrElse(() => "time" as const)),
    Effect.onError(() => stop.pipe(Effect.andThen(Effect.ignore(keep)))),
  );

  const stopped = yield* Clock.currentTimeMillis;

  if (ended !== "quiet") {
    yield* stop;
  }

  yield* keep;

  return yield* recorded(origin, yield* Ref.get(state), log, {
    task,
    side,
    captain,
    commit,
    dir,
    answer,
    model: `${model.provider}/${model.model}@${model.effort ?? "default"}`,
    elapsedMs: stopped - began,
    minutes: Math.round((stopped - began) / 6000) / 10,
    ended,
  });
});

type Run = {
  readonly task: Task;
  readonly side: Recording["side"];
  readonly captain: string;
  readonly commit: string;
  readonly dir: string;
  readonly answer: Answer;
  readonly model: string | null;
  readonly elapsedMs?: number;
  readonly minutes: number;
  readonly ended: Recording["ended"];
};

const recorded = Effect.fn("eval.recorded")(function* (
  origin: Origin,
  held: Held,
  log: Log,
  run: Run,
) {
  const known = [...held.known.values()];

  const sessions = yield* Effect.forEach(known, (one) =>
    sessionOf(origin, held, one, run.captain, log),
  );

  const spent = known.map(observed);

  return {
    task: run.task.id,
    side: run.side,
    captain: run.captain,
    commit: run.commit,
    model: run.model,
    owner: held.owner,
    sessions,
    checkouts: yield* checkouts(run.dir, run.captain, run.answer, sessions),
    usage: {
      tokens: spent.reduce((sum, { tokens }) => sum + tokens, 0),
      dollars: spent.reduce((sum, { dollars }) => sum + dollars, 0),
    },
    ...(run.elapsedMs === undefined ? undefined : { elapsedMs: run.elapsedMs }),
    minutes: run.minutes,
    ended: run.ended,
  } satisfies Recording;
});

export const rebuilt = Effect.fn("eval.rebuilt")(function* (
  origin: Origin,
  text: string,
  side: Recording["side"],
) {
  const kept = keptOf(text);

  if (Option.isNone(kept)) {
    return yield* failure("eval_raw", "Not a raw recording", "Pass a work/eval/*.raw.json", 2);
  }

  const { captain, owner, known } = kept.value;

  const task = taskNamed(captain.replace(/^eval-/u, "").replace(/-[0-9a-f]{6}$/u, ""));

  const answer = task === undefined ? undefined : answerTo(task.id);

  if (task === undefined || answer === undefined) {
    return yield* failure("eval_raw", `No task for ${captain}`, "Check the file name", 2);
  }

  const { dir, commit } = yield* fixture();

  const held = {
    owner,
    done: owner.length - 1,
    known: new Map(
      known.map(({ row, states, busy, failure: failed, aborted, entries }) => [
        row.id,
        {
          row,
          states,
          seen: {
            entries: new Map(entries.map((entry) => [entry.raw.id, entry] as const)),
            busy,
            failure: failed,
            aborted,
          },
        },
      ]),
    ),
  } satisfies Held;

  const times = known.flatMap(({ states, entries }) => [
    ...states.map(({ at }) => at),
    ...entries.map(({ at }) => at),
  ]);

  const began = owner[0]?.at ?? 0;

  const lead = held.known.get(captain);

  return yield* recorded(origin, held, new Map(), {
    task,
    side,
    captain,
    commit,
    dir,
    answer,
    model: lead === undefined ? null : (modelsOf(lead.seen)[0] ?? null),
    minutes: Math.round((Math.max(began, ...times) - began) / 6000) / 10,
    ended: "saved",
  });
});
