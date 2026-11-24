import { Effect, FileSystem } from "effect";
import { capture, child, failure } from "../cli/client.ts";
import type { Answer } from "./answers.ts";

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

export const checkTree = Effect.fn("eval.checkTree")(
  function* (dir: string, patches: ReadonlyArray<Patch>, answer: Answer) {
    const fs = yield* FileSystem.FileSystem;

    const refused = yield* Effect.forEach(patches, ({ id, diff }) =>
      Effect.gen(function* () {
        const held = yield* fs.makeTempDirectoryScoped({ prefix: "raiden-eval-patch-" });

        const file = `${held}/change.patch`;

        yield* fs.writeFileString(file, diff);

        const applied = yield* capture(
          child("patch", ["-p0", "--batch", "--silent", "-i", file], { cwd: dir }),
        );

        return applied.ok ? [] : [`the diff of ${id} did not apply: ${applied.stdout}`];
      }).pipe(Effect.scoped),
    );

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
