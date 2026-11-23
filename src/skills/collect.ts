import { frontmatter } from "./frontmatter.ts";

export type Entry = {
  readonly path: string;
  readonly mode: number;
  readonly bytes: Uint8Array;
};

export const LIMITS = {
  files: 1000,
  bytes: 8 * 1024 * 1024,
  fileBytes: 1024 * 1024,
  skills: 200,
} as const;

export type Limits = { readonly [Key in keyof typeof LIMITS]: number };

export const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

const DESCRIPTION_CHARS = 1024;

export type SkillFile = {
  readonly path: string;
  readonly mode: number;
  readonly bytes: Uint8Array;
};

export type Collected = {
  readonly name: string;
  readonly description: string;
  readonly files: ReadonlyArray<SkillFile>;
};

export type Collection =
  | {
      readonly ok: true;
      readonly skills: ReadonlyArray<Collected>;
      readonly skipped: ReadonlyArray<string>;
      readonly files: number;
      readonly bytes: number;
    }
  | { readonly ok: false; readonly reason: string };

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

const safe = (segments: ReadonlyArray<string>) =>
  segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");

export const folderPath = (folder: string) => folder.replaceAll(/^\/+|\/+$/gu, "");

const inside = (entry: Entry, folder: string) => {
  const segments = entry.path.split("/").slice(1);

  const within = folder === "" ? [] : folder.split("/");

  const matches = within.every((segment, index) => segments[index] === segment);

  const rest = segments.slice(within.length);

  return matches && rest.length >= 2 && safe(rest) ? rest : undefined;
};

export const collect = (entries: ReadonlyArray<Entry>, folder: string, limits: Limits = LIMITS) => {
  const root = folderPath(folder);

  const groups = new Map<string, Array<SkillFile>>();

  let files = 0;

  let bytes = 0;

  for (const entry of entries) {
    const rest = inside(entry, root);

    const [skill, ...path] = rest ?? [];

    if (skill === undefined) {
      continue;
    }

    if (entry.bytes.length > limits.fileBytes) {
      return {
        ok: false,
        reason: `${root}/${rest?.join("/") ?? ""} is ${mib(entry.bytes.length)}; one file may be at most ${mib(limits.fileBytes)}.`,
      } satisfies Collection;
    }

    files += 1;
    bytes += entry.bytes.length;

    if (files > limits.files) {
      return {
        ok: false,
        reason: `${root || "The repository"} holds more than ${limits.files} files.`,
      } satisfies Collection;
    }

    if (bytes > limits.bytes) {
      return {
        ok: false,
        reason: `${root || "The repository"} holds more than ${mib(limits.bytes)}.`,
      } satisfies Collection;
    }

    const group = groups.get(skill) ?? [];

    group.push({ path: path.join("/"), mode: entry.mode, bytes: entry.bytes });
    groups.set(skill, group);
  }

  const skills: Array<Collected> = [];

  const skipped: Array<string> = [];

  const decoder = new TextDecoder();

  for (const [name, group] of [...groups].toSorted(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const manual = group.find((file) => file.path === "SKILL.md");

    if (manual === undefined) {
      continue;
    }

    const { description } = frontmatter(decoder.decode(manual.bytes));

    if (!SKILL_NAME.test(name)) {
      skipped.push(
        `${name}: a skill folder's name may use only letters, digits, ".", "_" and "-".`,
      );
    } else if (description === undefined || description === "") {
      skipped.push(`${name}: SKILL.md has no description in its frontmatter.`);
    } else {
      skills.push({ name, description: description.slice(0, DESCRIPTION_CHARS), files: group });
    }
  }

  if (skills.length > limits.skills) {
    return {
      ok: false,
      reason: `${root || "The repository"} holds ${skills.length} skills; raiden takes at most ${limits.skills}.`,
    } satisfies Collection;
  }

  return { ok: true, skills, skipped, files, bytes } satisfies Collection;
};
