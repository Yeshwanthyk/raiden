import type { Workspace } from "@cloudflare/computer";
import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { bundleKey } from "../home/skills.ts";
import type { Live } from "../home/skills.ts";
import { Bundle, INSTRUCTIONS_BYTES } from "../protocol/skills.ts";
import { ROOT } from "./root.ts";

export const SKILLS_DIR = ".raiden/skills";

const EXCLUDE = `${ROOT}/.git/info/exclude`;

const EXCLUDED = "/.raiden/";

export type PromptContext = { readonly instructions: string; readonly skills: Live | null };

export type SkillHost = {
  readonly context: () => Promise<PromptContext>;
  readonly bundle: (key: string) => Promise<string | undefined>;
  readonly workspace: Workspace;
  readonly writable: () => boolean;
};

const bundleOf = Schema.decodeUnknownOption(Schema.fromJsonString(Bundle));

const SkillArgs = Schema.Struct({ name: Schema.String.check(Schema.isMaxLength(64)) });

const argsOf = Schema.decodeUnknownOption(SkillArgs);

const text = (value: string) => [{ type: "text", text: value }] as const;

const failed = (value: string) => ({ output: [...text(value)], isError: true });

const readText = async (workspace: Workspace, path: string) =>
  workspace.fs.readFile(path, "utf8").catch(() => undefined);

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

const skillsText = (context: PromptContext) =>
  context.skills === null || context.skills.skills.length === 0
    ? undefined
    : [
        "Skills hold instructions and files for particular tasks. When a task matches a skill, call the skill tool with its name before you start, then follow the SKILL.md it returns.",
        "",
        ...context.skills.skills.map((skill) => `- ${skill.name}: ${skill.description}`),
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
      const found = await readText(host.workspace, `${ROOT}/AGENTS.md`);

      return found === undefined || found.trim() === ""
        ? undefined
        : `The repository's AGENTS.md at ${ROOT}/AGENTS.md. It comes after the owner's instructions.\n\n${clip(found.trim())}`;
    },
  } satisfies PromptSection;

  return [owner, repo, skills];
};

const ensureExcluded = async (workspace: Workspace) => {
  if ((await readText(workspace, `${ROOT}/.git/HEAD`)) === undefined) {
    return;
  }

  const current = (await readText(workspace, EXCLUDE)) ?? "";

  if (current.split("\n").some((line) => line.trim() === EXCLUDED)) {
    return;
  }

  await workspace.fs.mkdir(`${ROOT}/.git/info`, { recursive: true });
  await workspace.fs.writeFile(
    EXCLUDE,
    `${current}${current === "" || current.endsWith("\n") ? "" : "\n"}${EXCLUDED}\n`,
  );
};

const LOCKED = "The workspace is locked while a ship commits or a fork copies it.";

export const loadSkill = async (host: SkillHost, asked: Option.Option<typeof SkillArgs.Type>) => {
  if (Option.isNone(asked)) {
    return failed('Call skill with {"name": "<skill name>"}.');
  }

  if (!host.writable()) {
    return failed(LOCKED);
  }

  const { skills } = await host.context();

  const name = asked.value.name;

  if (skills === null || !skills.skills.some((skill) => skill.name === name)) {
    return failed(
      skills === null || skills.skills.length === 0
        ? "No skills are synced. The owner syncs them in Settings → Skills."
        : `There is no skill named ${name}. Skills: ${skills.skills.map((skill) => skill.name).join(", ")}.`,
    );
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

  await host.workspace.fs.rm(dir, { recursive: true, force: true });

  for (const file of files) {
    const bytes = Base64.decode(file.data);

    if (Result.isSuccess(bytes)) {
      const path = `${dir}/${file.path}`;

      await host.workspace.fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
      await host.workspace.fs.writeFile(path, bytes.success, {
        mode: (file.mode & 0o111) === 0 ? 0o644 : 0o755,
      });
    }
  }

  await ensureExcluded(host.workspace);

  const manual = (await readText(host.workspace, `${dir}/SKILL.md`)) ?? "";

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
