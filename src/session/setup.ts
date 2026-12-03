import type { PromptSection } from "@earendil-works/pi-durable";
import { Option } from "effect";
import type { Setup } from "../protocol/session.ts";
import { REPO_SETUP } from "../protocol/skills.ts";
import { ROOT } from "./root.ts";

export const PREVIEW_SCRIPT = ".agents/preview";

const CONTRACT = [
  `Before the first container or serve call in a sandbox, raiden sets the repository up: it runs .agents/setup from ${ROOT} with RAIDEN=1, or a strict install from the lockfile when there is no .agents/setup. It runs again after the sandbox restarted or after .agents/setup, a lockfile, a Node version file or .gitmodules changed. Do not run installs yourself first.`,
  `When setup fails, the command does not run. Pass setup: "skip" to container or serve to look into it. Variables that setup exports do not reach later commands.`,
  `${PREVIEW_SCRIPT}, when present, is what Preview starts: one foreground command that uses $HOST and $PORT.`,
  `Load the ${REPO_SETUP} skill when the user asks to set up, run or preview the repository, or when setup is missing something or fails.`,
].join("\n");

const failed = (last: Setup) =>
  last.code === 0
    ? []
    : [
        `The last setup ${last.code === null ? "stopped before it finished" : `exited ${last.code}`} (${last.reason}):`,
        ...last.tail,
      ];

export const createSetupSection = (host: {
  readonly sets: () => boolean;
  readonly last: () => Option.Option<Setup>;
}) =>
  ({
    key: "setup",
    render: () =>
      host.sets()
        ? [CONTRACT, ...Option.match(host.last(), { onNone: () => [], onSome: failed })].join("\n")
        : undefined,
  }) satisfies PromptSection;
