import { MAX_FILES } from "../files/media.ts";
import type { Tile } from "../files/media.ts";

export const WORDS_BYTES = 32 * 1024;

const HEADING = "The owner's messages, word for word:";

export const SPAWN = "spawn:";

export const SEND = "send:";

export const REPORT = "subagent-report:";

export type Said = {
  readonly at: number;
  readonly text: string;
  readonly files: ReadonlyArray<Tile>;
};

export const spokenByOwner = (key: string) =>
  ![SPAWN, SEND, REPORT].some((prefix) => key.startsWith(prefix));

const encoder = new TextEncoder();

const blockOf = ({ at, text, files }: Said) =>
  [
    `--- ${new Date(at).toISOString()}`,
    ...(text === "" ? [] : [text]),
    ...(files.length === 0 ? [] : [`(files: ${files.map((tile) => tile.name).join(", ")})`]),
  ].join("\n");

const fitting = (blocks: ReadonlyArray<string>) => {
  const kept: Array<string> = [];

  let bytes = 0;

  for (const block of blocks.toReversed()) {
    bytes += encoder.encode(block).length;

    if (kept.length > 0 && bytes > WORDS_BYTES) {
      break;
    }

    kept.unshift(block);
  }

  return kept;
};

const left = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"} left out`;

export const brief = (prompt: string, said: ReadonlyArray<Said>, files: ReadonlyArray<string>) => {
  const tiles = said.toReversed().flatMap((each) => each.files);

  const wanted = [...new Set([...files, ...tiles.map((tile) => tile.file)])];

  const sent = wanted.slice(0, MAX_FILES);

  if (said.length === 0) {
    return { text: prompt, files: sent };
  }

  const blocks = fitting(said.map(blockOf));

  const dropped = said.length - blocks.length;

  const behind = wanted
    .slice(MAX_FILES)
    .map((file) => tiles.find((tile) => tile.file === file)?.name ?? file);

  return {
    text: [
      prompt,
      "",
      HEADING,
      ...(dropped === 0 ? [] : [`(${left(dropped, "older message")} to fit)`]),
      ...blocks,
      ...(behind.length === 0 ? [] : [`(${left(behind.length, "file")}: ${behind.join(", ")})`]),
    ].join("\n"),
    files: sent,
  };
};
