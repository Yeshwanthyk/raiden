import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Option, Predicate, Schema } from "effect";
import { failure } from "../cli/client.ts";
import type { CliFailure } from "../cli/client.ts";
import { connect, developmentServer, output, say } from "../cli/common.ts";
import { parseModel } from "../cli/sessions.ts";
import { answerTo, isNeutral } from "./answers.ts";
import { costPerOutcome, efficiency } from "./efficiency.ts";
import { Recording, recordingOf } from "./recording.ts";
import { rebuilt, runTask } from "./run.ts";
import { MEASURES, refusedWork, score, totals } from "./score.ts";
import { taskNamed, tasks } from "./tasks.ts";

const USAGE = [
  "node eval/main.ts tasks",
  "node eval/main.ts score <recording.json>",
  "node eval/main.ts compare <before.json> <after.json> [more pairs...]",
  "node eval/main.ts run <task> --side before|after --model <model> --go",
].join("\n  ");

const usage = (message: string) => failure("usage", message, USAGE, 2);

const UNSUPERVISED =
  "A neutral task needs a Captain that can write: run it on a Worker without that binding.";

const textOf = Schema.encodeEffect(Schema.fromJsonString(Recording));

const scored = (recording: Recording) => {
  const verdicts = score(recording);

  const spent = totals(recording);

  const used = recording.sessions.map(({ id, models, usage: cost }) => ({
    id,
    models: models ?? [],
    usage: cost ?? null,
  }));

  return output(
    { verdicts, totals: spent, sessions: used, efficiency: efficiency(recording) },
    [
      ...MEASURES.map((measure) => {
        const { result, why } = verdicts[measure];

        return `${measure.padEnd(11)} ${result.padEnd(11)} ${why.join("; ")}`;
      }),
      Object.entries(spent)
        .map(([what, count]) => `${what} ${count}`)
        .join(" · "),
    ].join("\n"),
  );
};

const load = Effect.fn("eval.load")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(file)
    .pipe(Effect.mapError(() => usage(`Could not read ${file}`)));

  return yield* Option.match(recordingOf(text), {
    onNone: () => Effect.fail(usage(`${file} is not a recording`)),
    onSome: Effect.succeed,
  });
});

const compare = Effect.fn("eval.compare")(function* (files: ReadonlyArray<string>) {
  if (files.length === 0 || files.length % 2 !== 0) {
    return yield* usage("Supply before and after pairs.");
  }

  const runs = yield* Effect.forEach(files, load);
  const ids = new Set(runs.map((run) => run.captain));

  if (ids.size !== runs.length) {
    return yield* usage("Each run needs a distinct Captain.");
  }

  const refused = runs.find(refusedWork);

  if (refused !== undefined) {
    return yield* usage(`${refused.captain} ran under RAIDEN_SUPERVISE=1. ${UNSUPERVISED}`);
  }

  const before = runs.filter((_, i) => i % 2 === 0);
  const after = runs.filter((_, i) => i % 2 === 1);

  for (const [index, one] of before.entries()) {
    const two = after[index];

    if (
      !two ||
      one.side !== "before" ||
      two.side !== "after" ||
      !one.task ||
      !one.commit ||
      !one.model ||
      one.task !== two.task ||
      one.commit !== two.commit ||
      one.model !== two.model
    ) {
      return yield* usage("Match each before/after pair by task, fixture commit and model.");
    }
  }

  const summary = { before: costPerOutcome(before), after: costPerOutcome(after) };

  return output({ ...summary, runs: runs.map(efficiency) }, JSON.stringify(summary, null, 2));
});

const flag = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(name);

  return at === -1 ? undefined : args[at + 1];
};

const evalOrigin = Effect.gen(function* () {
  const { url, origin } = yield* connect;

  const at = new URL(url);

  if (!at.hostname.startsWith("raiden-eval.") && !developmentServer(at)) {
    return yield* usage(
      "Runs go to raiden-eval or a local raiden only; set RAIDEN_CONFIG or RAIDEN_URL",
    );
  }

  return origin;
});

const run = Effect.fn("eval.main.run")(function* (args: ReadonlyArray<string>) {
  const task = taskNamed(args[0] ?? "");

  const side = flag(args, "--side");

  const spec = flag(args, "--model");

  if (task === undefined || (side !== "before" && side !== "after") || spec === undefined) {
    return yield* usage("A run needs a task, a side and a model");
  }

  if (isNeutral(answerTo(task.id)) && process.env.RAIDEN_SUPERVISE === "1") {
    return yield* usage(`RAIDEN_SUPERVISE=1 is set. ${UNSUPERVISED}`);
  }

  const model = yield* parseModel(spec, "new");

  if (!args.includes("--go")) {
    return yield* usage(`This starts a paid Captain for ${task.id}. Add --go to start it`);
  }

  const origin = yield* evalOrigin;

  const dir = new URL("../work/eval/", import.meta.url).pathname;

  const fs = yield* FileSystem.FileSystem;

  const recording = yield* runTask(origin, task, side, model, dir).pipe(Effect.scoped);

  const file = `${dir}${recording.captain}.json`;

  yield* fs.writeFileString(file, yield* textOf(recording));
  yield* say(file);

  return yield* scored(recording);
});

const rebuild = Effect.fn("eval.main.rebuild")(function* (args: ReadonlyArray<string>) {
  const side = flag(args, "--side");

  if (args[0] === undefined || (side !== "before" && side !== "after")) {
    return yield* usage("A rebuild needs a raw file and a side");
  }

  const origin = yield* evalOrigin;

  const fs = yield* FileSystem.FileSystem;

  const text = yield* fs
    .readFileString(args[0])
    .pipe(Effect.mapError(() => usage(`Could not read ${args[0]}`)));

  const recording = yield* rebuilt(origin, text, side).pipe(Effect.scoped);

  const file = args[0].replace(/\.raw\.json$/u, ".json");

  yield* fs.writeFileString(file, yield* textOf(recording));
  yield* say(file);

  return yield* scored(recording);
});

const [command, ...rest] = process.argv.slice(2).filter((arg) => arg !== "--json");

const chosen =
  command === "tasks"
    ? output(
        tasks.map(({ id, open }) => ({ id, open })),
        tasks.map(({ id, open }) => `${id}\n${open}`).join("\n\n"),
      )
    : command === "score" && rest[0] !== undefined
      ? load(rest[0]).pipe(Effect.flatMap(scored))
      : command === "compare"
        ? compare(rest)
        : command === "run"
          ? run(rest)
          : command === "rebuild"
            ? rebuild(rest)
            : Effect.fail(usage("Unknown command"));

const report = (error: CliFailure) =>
  say(`${error.message}\n  ${error.hint}`).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = error.exit;
      }),
    ),
  );

NodeRuntime.runMain(
  chosen.pipe(
    Effect.mapError((error) =>
      Predicate.isTagged(error, "CliFailure")
        ? error
        : failure("eval_failed", "The eval stopped early", USAGE),
    ),
    Effect.catchTag("CliFailure", report),
    Effect.provide(NodeServices.layer),
  ),
  { disableErrorReporting: true },
);
