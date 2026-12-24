import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { bundleKey } from "../home/skills.ts";
import type { Live } from "../home/skills.ts";
import { AUTOMATIONS, Bundle, INSTRUCTIONS_BYTES, REPO_SETUP } from "../protocol/skills.ts";
import type { Edit, Files } from "./files.ts";
import { ROOT } from "./root.ts";
import AUTOMATION_MANUAL from "./skills/automations.md?raw";
import MANUAL from "./skills/repo-setup.md?raw";
import { fail, say, toolParameters } from "./result.ts";

export const SKILLS_DIR = ".raiden/skills";

export type PromptContext = { readonly instructions: string; readonly skills: Live | null };

export type SkillHost = {
  readonly projectFree?: boolean;
  readonly context: () => Promise<PromptContext>;
  readonly bundle: (key: string) => Promise<string | undefined>;
  readonly files: Pick<Files, "land">;
  readonly agents: () => Promise<string | undefined>;
  readonly writable: () => boolean;
};

const bundleOf = Schema.decodeUnknownOption(Schema.fromJsonString(Bundle));

const SkillArgs = Schema.Struct({ name: Schema.String.check(Schema.isMaxLength(64)) });

const argsOf = Schema.decodeUnknownOption(SkillArgs);

const clip = (value: string) => {
  const bytes = new TextEncoder().encode(value);

  return bytes.length <= INSTRUCTIONS_BYTES
    ? value
    : new TextDecoder().decode(bytes.subarray(0, INSTRUCTIONS_BYTES));
};

const safePath = (path: string) =>
  path !== "" && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const ownerText = (context: PromptContext) =>
  context.instructions.trim() === ""
    ? undefined
    : `The owner's instructions for every chat. Follow them.\n\n${context.instructions.trim()}`;

const BUILT_IN = [
  {
    name: REPO_SETUP,
    description:
      "Create, repair or check a repository's .agents/setup and .agents/preview so raiden can install, test and preview it. Use when setup is missing something or fails, or when the user asks to set up, run or preview the repository.",
    manual: MANUAL,
  },
  {
    name: AUTOMATIONS,
    description:
      "Schedule recurring work, set up an MCP Watch, choose a gate or model, or investigate a run. Automations and Watches land in Desk → Feed with rich blocks.",
    manual: AUTOMATION_MANUAL,
  },
];

const listed = ({ skills }: PromptContext, projectFree = false) => {
  const synced = skills?.skills ?? [];

  const builtins = BUILT_IN.filter((own) => !synced.some((skill) => skill.name === own.name));

  return [...builtins, ...synced].filter((skill) => !projectFree || skill.name !== REPO_SETUP);
};

const skillsText = (context: PromptContext, projectFree = false) =>
  [
    "Skills hold instructions and files for particular tasks. When a task matches a skill, call the skill tool with its name before you start, then follow the SKILL.md it returns.",
    "",
    ...listed(context, projectFree).map((skill) => `- ${skill.name}: ${skill.description}`),
  ].join("\n");

export const createSkillSections = (host: SkillHost) => {
  let pending: Promise<PromptContext> | undefined;

  const owner = {
    key: "owner_instructions",
    render: async () => {
      pending = host.context();

      return pending.then(ownerText);
    },
  } satisfies PromptSection;

  const skills = {
    key: "skills",
    render: async () => {
      const context = pending ?? host.context();

      pending = undefined;

      const available = await context;

      return listed(available, host.projectFree).length === 0
        ? undefined
        : skillsText(available, host.projectFree);
    },
  } satisfies PromptSection;

  const repo = {
    key: "repo_instructions",
    render: async () => {
      const found = await host.agents();

      return found === undefined || found.trim() === ""
        ? undefined
        : `The repository's AGENTS.md at ${ROOT}/AGENTS.md. It comes after the owner's instructions.\n\n${clip(found.trim())}`;
    },
  } satisfies PromptSection;

  return host.projectFree ? [owner, skills] : [owner, repo, skills];
};

const LOCKED = "The workspace is locked while a pull commits or a fork copies it.";

export const loadSkill = async (host: SkillHost, asked: Option.Option<typeof SkillArgs.Type>) => {
  if (Option.isNone(asked)) {
    return fail('Call skill with {"name": "<skill name>"}.');
  }

  if (!host.writable()) {
    return fail(LOCKED);
  }

  const context = await host.context();

  const { skills } = context;

  const name = asked.value.name;

  if (host.projectFree && name === REPO_SETUP) {
    return fail("Repository setup requires a project.");
  }

  if (skills === null || !skills.skills.some((skill) => skill.name === name)) {
    const own = BUILT_IN.find((skill) => skill.name === name);

    return own === undefined
      ? fail(
          `There is no skill named ${name}. Skills: ${listed(context, host.projectFree)
            .map((skill) => skill.name)
            .join(", ")}.`,
        )
      : say(own.manual);
  }

  const bundle = Option.flatMap(
    Option.fromUndefinedOr(await host.bundle(bundleKey(skills.prefix, name))),
    bundleOf,
  );

  if (Option.isNone(bundle)) {
    return fail(`The files of skill ${name} are missing. Sync skills again in Settings.`);
  }

  const dir = `${ROOT}/${SKILLS_DIR}/${name}`;

  const files = bundle.value.files.filter((file) => safePath(file.path));

  const edits: Array<Edit> = [{ kind: "gone", path: `${SKILLS_DIR}/${name}` }];

  let manual = "";

  for (const file of files) {
    const bytes = Base64.decode(file.data);

    if (Result.isSuccess(bytes)) {
      edits.push({
        kind: "file",
        path: `${SKILLS_DIR}/${name}/${file.path}`,
        mode: (file.mode & 0o111) === 0 ? 0o644 : 0o755,
        bytes: bytes.success,
      });

      if (file.path === "SKILL.md") {
        manual = new TextDecoder().decode(bytes.success);
      }
    }
  }

  await host.files.land(edits);

  return say(
    [
      `Skill ${name} is in ${dir}/ (${files.length} files). Paths in SKILL.md are relative to that folder.`,
      "",
      ...files.map((file) => `- ${SKILLS_DIR}/${name}/${file.path}`),
      "",
      manual,
    ].join("\n"),
  );
};

const SkillParameters = toolParameters(SkillArgs, {
  name: "The skill's name, as listed.",
});

export const createSkillTool = (host: SkillHost) => {
  const registration: ToolRegistration = {
    name: "skill",
    description: `Load a skill by name. Returns its SKILL.md and copies the skill's folder to ${ROOT}/${SKILLS_DIR}/<name>/, so paths in SKILL.md resolve against that folder. Skills are listed in the system prompt.`,
    parameters: SkillParameters,
    replay: "safe",
    execute: async (args) => loadSkill(host, argsOf(args)),
  };

  return registration;
};
