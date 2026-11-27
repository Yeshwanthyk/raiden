import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { bundleKey } from "../home/skills.ts";
import type { Live } from "../home/skills.ts";
import { Bundle, INSTRUCTIONS_BYTES } from "../protocol/skills.ts";
import type { Edit, Files } from "./files.ts";
import { ROOT } from "./root.ts";
import { REPO_SETUP } from "./setup.ts";
import MANUAL from "./skills/repo-setup.md?raw";

export const SKILLS_DIR = ".raiden/skills";

export type PromptContext = { readonly instructions: string; readonly skills: Live | null };

export type SkillHost = {
  readonly context: () => Promise<PromptContext>;
  readonly bundle: (key: string) => Promise<string | undefined>;
  readonly files: Pick<Files, "land">;
  readonly agents: () => Promise<string | undefined>;
  readonly writable: () => boolean;
};

const bundleOf = Schema.decodeUnknownOption(Schema.fromJsonString(Bundle));

const SkillArgs = Schema.Struct({ name: Schema.String.check(Schema.isMaxLength(64)) });

const argsOf = Schema.decodeUnknownOption(SkillArgs);

const text = (value: string) => [{ type: "text", text: value }] as const;

const failed = (value: string) => ({ output: [...text(value)], isError: true });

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
];

const listed = ({ skills }: PromptContext) => {
  const synced = skills?.skills ?? [];

  return [...BUILT_IN.filter((own) => !synced.some((skill) => skill.name === own.name)), ...synced];
};

const skillsText = (context: PromptContext) =>
  [
    "Skills hold instructions and files for particular tasks. When a task matches a skill, call the skill tool with its name before you start, then follow the SKILL.md it returns.",
    "",
    ...listed(context).map((skill) => `- ${skill.name}: ${skill.description}`),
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

      return context.then(skillsText);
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

  return [owner, repo, skills];
};

const LOCKED = "The workspace is locked while a pull commits or a fork copies it.";

export const loadSkill = async (host: SkillHost, asked: Option.Option<typeof SkillArgs.Type>) => {
  if (Option.isNone(asked)) {
    return failed('Call skill with {"name": "<skill name>"}.');
  }

  if (!host.writable()) {
    return failed(LOCKED);
  }

  const context = await host.context();

  const { skills } = context;

  const name = asked.value.name;

  if (skills === null || !skills.skills.some((skill) => skill.name === name)) {
    const own = BUILT_IN.find((skill) => skill.name === name);

    return own === undefined
      ? failed(
          `There is no skill named ${name}. Skills: ${listed(context)
            .map((skill) => skill.name)
            .join(", ")}.`,
        )
      : { output: [...text(own.manual)], isError: false };
  }

  const bundle = Option.flatMap(
    Option.fromUndefinedOr(await host.bundle(bundleKey(skills.prefix, name))),
    bundleOf,
  );

  if (Option.isNone(bundle)) {
    return failed(`The files of skill ${name} are missing. Sync skills again in Settings.`);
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

  return {
    output: [
      ...text(
        [
          `Skill ${name} is in ${dir}/ (${files.length} files). Paths in SKILL.md are relative to that folder.`,
          "",
          ...files.map((file) => `- ${SKILLS_DIR}/${name}/${file.path}`),
          "",
          manual,
        ].join("\n"),
      ),
    ],
    isError: false,
  };
};

export const createSkillTool = (host: SkillHost) => {
  const registration: ToolRegistration = {
    name: "skill",
    description: `Load a skill by name. Returns its SKILL.md and copies the skill's folder to ${ROOT}/${SKILLS_DIR}/<name>/, so paths in SKILL.md resolve against that folder. Skills are listed in the system prompt.`,
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "The skill's name, as listed." } },
      required: ["name"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => loadSkill(host, argsOf(args)),
  };

  return registration;
};
