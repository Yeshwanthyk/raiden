const START = String.raw`(?:^|[\n;&|({]|\b(?:do|then|else)\s)[ \t]*(?:(?:\w+=\S*|env|exec|time|timeout[ \t]+\S+)[ \t]+)*`;

const END = String.raw`(?=[\s;&|)]|$)`;

const NODE = new RegExp(
  String.raw`${START}(?:(?:node|npm|npx|pnpm|pnpx|yarn|bun|bunx)${END}|\S*node_modules/\.bin/)`,
  "u",
);

const INSTALL = new RegExp(
  String.raw`${START}(?:(?:npm|pnpm|yarn|bun)(?:[ \t]+-\S+(?:[ \t]+[^\s-]\S*)?)*[ \t]+(?:install|i|ci|clean-install|add|update)${END}|yarn(?:[ \t]+-\S+)*[ \t]*(?=[\n;&|)]|$))`,
  "u",
);

const ELSEWHERE = new RegExp(
  String.raw`${START}cd[ \t]|[ \t](?:-C|--prefix|--cwd|--dir)(?=[\s=])`,
  "u",
);

export const installs = (command: string) => INSTALL.test(command);

export const needsDeps = (command: string) =>
  NODE.test(command) && !ELSEWHERE.test(command) && !installs(command);
