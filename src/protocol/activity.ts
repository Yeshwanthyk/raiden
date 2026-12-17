import { TENSES, toolVerb } from "./conversation.ts";
import type { Line, Tool } from "./conversation.ts";

const COMMANDS = new Set(["shell", "container", "serve"]);

const PATHS = new Set(["read", "write", "edit", "ls"]);

export const OUTPUT_LINES = 40;

const CLIP = 72;

const SETUP = /^(?:(?:set|cd|export|source)\s(?:"[^"]*"|'[^']*'|[^;&|"'])*(?:&&|;|$)\s*)+/u;

const NOISE = /\s+(?:\d|&)?>{1,2}\s*(?:&\d|\/(?:tmp|dev)\/[^\s;&|)]+)/gu;

const briefLine = (line: string) => {
  const step = line.replace(SETUP, "");

  return (line.includes("<<") ? step : step.replaceAll(NOISE, "")).replace(/[\s;&|]+$/u, "");
};

const clip = (text: string) => `${text.slice(0, CLIP - 1).trimEnd()}…`;

export const briefOf = (command: string) => {
  const lines = command
    .replaceAll(/\\\n\s*/gu, "")
    .split("\n")
    .flatMap((line) => {
      const said = line.trim();

      return said === "" || said.startsWith("#") ? [] : [said];
    });

  const steps = lines.flatMap((line) => {
    const step = briefLine(line);

    return step === "" ? [] : [step];
  });

  const first = steps[0] ?? lines[0] ?? command.trim();

  if (first.length > CLIP) {
    return clip(first);
  }

  return steps.length > 1 ? `${first} …` : first;
};

const targetOf = (line: Line, tool: Tool) => {
  if (COMMANDS.has(tool.name)) {
    return briefOf(line.text);
  }

  if (PATHS.has(tool.name)) {
    return line.text.trim();
  }

  const flat = line.text.trim().replaceAll(/\s+/gu, " ");

  return flat.length > CLIP ? clip(flat) : flat;
};

export const failedOf = (tool: Tool) => tool.failed || (tool.exit !== undefined && tool.exit !== 0);

export const activityOf = (line: Line, tool: Tool) => {
  const command = COMMANDS.has(tool.name);

  const output = tool.output.replace(/^\n+/u, "").trimEnd();

  const brief = targetOf(line, tool);

  const named =
    command || brief === "" || TENSES.has(tool.name) ? brief : `${tool.name} · ${brief}`;

  const target = named || tool.name;

  const verb = toolVerb(tool);

  const shortened = brief !== line.text.trim();

  const failed = failedOf(tool);

  const exit = tool.exit !== undefined && tool.exit !== 0 ? `exit ${tool.exit}` : undefined;

  const failure = exit ?? (failed ? "failed" : undefined);

  return { command, output, target, verb, shortened, failure };
};
