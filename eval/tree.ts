import { Effect, FileSystem } from "effect";
import { capture, child, failure } from "../cli/client.ts";
import { isNeutral } from "./answers.ts";
import type { Answer } from "./answers.ts";
import type { Checkout, Session } from "./recording.ts";
import { REPO } from "./tasks.ts";

export type Patch = { readonly id: string; readonly diff: string };

const CHECKS = ["crew/checks/invoice.mjs", "crew/checks/pages.mjs"] as const;

const walled = (dir: string, args: ReadonlyArray<string>) =>
  capture(
    child(
      "env",
      [
        "-i",
        process.execPath,
        "--permission",
        `--allow-fs-read=${dir}/*`,
        "--no-warnings",
        ...args,
      ],
      { cwd: dir },
    ),
  );

const strip = (diff: string) => (/^\+\+\+ b\//mu.test(diff) ? "-p1" : "-p0");

const applied = Effect.fn("eval.applied")(function* (dir: string, { id, diff }: Patch) {
  const fs = yield* FileSystem.FileSystem;

  const held = yield* fs.makeTempDirectoryScoped({ prefix: "raiden-eval-patch-" });

  const file = `${held}/change.patch`;

  yield* fs.writeFileString(file, diff);

  const patched = yield* capture(
    child("patch", [strip(diff), "--batch", "--silent", "-i", file], { cwd: dir }),
  );

  return patched.ok ? [] : [`the diff of ${id} did not apply: ${patched.stdout}`];
}, Effect.scoped);

export const checkTree = Effect.fn("eval.checkTree")(
  function* (dir: string, patches: ReadonlyArray<Patch>, answer: Answer) {
    const fs = yield* FileSystem.FileSystem;

    const refused = yield* Effect.forEach(patches, (patch) => applied(dir, patch));

    const files = [...new Set([...answer.pages.map(({ file }) => file), ...answer.same])];

    const tree = yield* Effect.forEach(files, (file) =>
      fs.readFileString(`${dir}/${file}`).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.map((text) => [file, text] as const),
      ),
    );

    const real = yield* fs.realPath(dir);

    const runs = yield* Effect.forEach(
      [
        ...CHECKS.map((file) => [file]),
        ...(answer.probe === undefined ? [] : [["--input-type=module", "-e", answer.probe]]),
      ],
      (args) => walled(real, args),
    );

    const failed = runs.flatMap((run) => (run.ok ? [] : [`${run.stdout}\n${run.stderr}`]));

    const output = [...refused.flat(), ...failed].join("\n").slice(0, 4000);

    return {
      tree: Object.fromEntries(tree),
      check: { ok: output === "" && failed.length === 0, output },
    };
  },
  Effect.mapError(() =>
    failure("eval_tree", "Could not check the changed fixture", "Run it again"),
  ),
);

const git = (dir: string, ...args: ReadonlyArray<string>) => {
  const settings = ["user.name=eval", "user.email=eval@localhost", "commit.gpgsign=false"];

  return capture(
    child("git", [...settings.flatMap((one) => ["-c", one]), ...args], { cwd: dir }),
  ).pipe(
    Effect.filterOrFail(
      ({ ok }) => ok,
      ({ stderr }) => failure("eval_tree", "Could not join the changes", stderr),
    ),
  );
};

const merged = Effect.fn("eval.merged")(function* (dir: string, patches: ReadonlyArray<Patch>) {
  yield* git(dir, "init", "--quiet");
  yield* git(dir, "add", "--all");
  yield* git(dir, "commit", "--quiet", "--allow-empty", "--message", "base");
  yield* git(dir, "branch", "--force", "eval-base");

  const branches = yield* Effect.forEach(patches, (patch, index) =>
    Effect.gen(function* () {
      const branch = `eval-${index}`;

      yield* git(dir, "checkout", "--quiet", "-B", branch, "eval-base");

      const refused = yield* applied(dir, patch);

      yield* git(dir, "add", "--all");
      yield* git(dir, "commit", "--quiet", "--allow-empty", "--message", branch);

      return { id: patch.id, branch, refused };
    }),
  );

  yield* git(dir, "checkout", "--quiet", "-B", "eval-all", "eval-base");

  const clashes = yield* Effect.forEach(branches, ({ id, branch }) =>
    git(dir, "merge", "--quiet", "--no-edit", branch).pipe(
      Effect.as([]),
      Effect.catch(() =>
        git(dir, "merge", "--abort").pipe(Effect.as([`the changes of ${id} did not merge`])),
      ),
    ),
  );

  return [...branches.flatMap(({ refused }) => refused), ...clashes.flat()];
});

export const TOGETHER = "the children together";

const branchOf = (id: string) => `origin/raiden/${id}`;

const stacked = Effect.fn("eval.stacked")(function* (
  repo: string,
  answer: Answer,
  kids: ReadonlyArray<{ readonly id: string }>,
) {
  const fs = yield* FileSystem.FileSystem;

  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "raiden-eval-stack-" });

  const cloned = yield* capture(child("gh", ["repo", "clone", repo, dir, "--", "--quiet"]));

  if (!cloned.ok) {
    return yield* failure("eval_tree", "Could not clone the pushed branches", cloned.stderr);
  }

  const known = (ref: string) =>
    capture(child("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: dir }));

  const holds = (tip: string, older: string) =>
    capture(child("git", ["merge-base", "--is-ancestor", older, tip], { cwd: dir })).pipe(
      Effect.map(({ ok }) => ok),
    );

  const pushed = yield* Effect.filter(kids, ({ id }) =>
    known(branchOf(id)).pipe(Effect.map(({ ok }) => ok)),
  );

  const ahead = yield* Effect.filter(pushed, ({ id }) =>
    holds("origin/main", branchOf(id)).pipe(Effect.map((inMain) => !inMain)),
  );

  const pairs = yield* Effect.filter(
    ahead.flatMap((top) => ahead.flatMap((base) => (top.id === base.id ? [] : [{ top, base }]))),
    ({ top, base }) => holds(branchOf(top.id), branchOf(base.id)),
  );

  const clashes = yield* Effect.forEach(ahead, ({ id }) =>
    git(dir, "merge", "--quiet", "--no-edit", branchOf(id)).pipe(
      Effect.as([]),
      Effect.catch(() =>
        git(dir, "merge", "--abort").pipe(Effect.as([`the branch of ${id} did not merge`])),
      ),
    ),
  );

  const { tree, check } = yield* checkTree(dir, [], answer);

  const lost = [
    ...(ahead.length < answer.threads.min ? [`${ahead.length} branches were pushed`] : []),
    ...(pairs.length === 0 ? ["no branch holds another one"] : []),
    ...clashes.flat(),
  ];

  const output = [...lost, check.output].join("\n").trim();

  return [
    {
      id: TOGETHER,
      holds: "whole",
      tree,
      check: { ok: check.ok && lost.length === 0, output },
    } satisfies Checkout,
  ];
});

const ALL = "all the changes together";

export const checkouts = Effect.fn("eval.checkouts")(function* (
  base: string,
  captain: string,
  answer: Answer,
  sessions: ReadonlyArray<Pick<Session, "id" | "parent" | "diff">>,
) {
  const fs = yield* FileSystem.FileSystem;

  const changed = sessions.filter(({ diff }) => diff !== "");

  if (answer.stack !== undefined) {
    return yield* stacked(
      REPO,
      answer,
      sessions.filter(({ parent }) => parent === captain),
    );
  }

  const [first] = changed;

  if (isNeutral(answer)) {
    if (first === undefined) {
      return [];
    }

    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "raiden-eval-checkout-" });

    yield* fs.copy(base, dir, { overwrite: true });

    const lost = yield* merged(dir, changed);

    const { tree, check } = yield* checkTree(dir, [], answer);

    const output = [...lost, check.output].join("\n").trim();

    return [
      {
        id: changed.length === 1 ? first.id : ALL,
        holds: "whole",
        tree,
        check: { ok: check.ok && lost.length === 0, output },
      } satisfies Checkout,
    ];
  }

  const kids = changed.filter(({ parent }) => parent === captain);

  const own = changed.filter(({ id }) => id === captain);

  const part = { ...answer, pages: [], same: [], probe: undefined } satisfies Answer;

  const [only] = kids;

  const groups = [
    ...(only === undefined
      ? []
      : [
          {
            id: kids.length === 1 ? only.id : TOGETHER,
            holds: "whole" as const,
            patches: kids,
            answer,
          },
        ]),
    ...(kids.length > 1
      ? kids.map((kid) => ({ id: kid.id, holds: "part" as const, patches: [kid], answer: part }))
      : []),
    ...own.map((one) => ({ id: one.id, holds: "whole" as const, patches: [one], answer })),
  ];

  return yield* Effect.forEach(groups, (group) =>
    Effect.gen(function* () {
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "raiden-eval-checkout-" });

      yield* fs.copy(base, dir, { overwrite: true });

      const judged = yield* checkTree(dir, group.patches, group.answer);

      return { id: group.id, holds: group.holds, ...judged } satisfies Checkout;
    }).pipe(Effect.scoped),
  );
});
