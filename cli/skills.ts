import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { skillsStatus, syncSkills } from "../src/protocol/client.ts";
import { served } from "./client.ts";
import { bold, connect, dim, green, output } from "./common.ts";

const HINT = "raiden skills sync --repo <owner>/<name> --branch <branch> --folder <path>";

export const skills = Command.make(
  "skills",
  {
    action: Argument.Literals("action", ["sync"]),
    repo: Flag.String("repo").pipe(Flag.optional),
    branch: Flag.String("branch").pipe(Flag.optional),
    folder: Flag.String("folder").pipe(Flag.optional),
  },
  ({ repo, branch, folder }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      const before = yield* served(HINT, async () => skillsStatus(from));

      const source = {
        repo: Option.getOrElse(repo, () => before.source.repo),
        branch: Option.getOrElse(branch, () => before.source.branch),
        folder: Option.getOrElse(folder, () => before.source.folder),
      };

      const synced = yield* served(HINT, async () => syncSkills(from, source));

      return yield* output(
        {
          repo: synced.source.repo,
          branch: synced.source.branch,
          folder: synced.source.folder,
          sha: synced.sha,
          syncedAt: synced.syncedAt,
          skills: synced.skills.map((skill) => skill.name),
          skipped: [...synced.skipped],
        },
        [
          `${green("✓")} ${bold(`${synced.source.repo}/${synced.source.folder}`)} at ${(synced.sha ?? "").slice(0, 7)} · ${synced.skills.length} skills`,
          ...synced.skills.map((skill) => `  ${skill.name}`),
          ...synced.skipped.map((reason) => dim(`  skipped ${reason}`)),
        ].join("\n"),
      );
    }),
);
