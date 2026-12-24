import { FOLLOW_KEY, TASK_KEY } from "../protocol/automation.ts";
import { MAX_FILES } from "../files/media.ts";
import type { Tile } from "../files/media.ts";
import { OWNER_TAG } from "../protocol/conversation.ts";

export const WORDS_BYTES = 32 * 1024;

const HEADING = "The owner's messages, word for word:";

export const SPAWN = "spawn:";

export const SEND = "send:";

export const DESK = "desk:";

export const REVIEW = "send:review:";

export const REPORT = "subagent-report:";

export const BOX_EVENT = "box-event:";

export const AUTOMATION_FOLLOW = "raiden.automation-follow";

export type Said = {
  readonly at: number;
  readonly text: string;
  readonly files: ReadonlyArray<Tile>;
};

export const spokenByOwner = (key: string) =>
  key.startsWith(`${SEND}${DESK}`) ||
  ![SPAWN, SEND, REPORT, BOX_EVENT, TASK_KEY, FOLLOW_KEY].some((prefix) => key.startsWith(prefix));

export const DESCRIBE = "describe:";

export const MCP = "mcp:";

export const ownersOwn = (key: string) =>
  spokenByOwner(key) && ![DESCRIBE, MCP, SEND].some((prefix) => key.startsWith(prefix));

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

    if (bytes > WORDS_BYTES) {
      break;
    }

    kept.unshift(block);
  }

  return kept;
};

export const included = <A extends Said>(said: ReadonlyArray<A>) => {
  const blocks = fitting(said.map(blockOf));

  return said.slice(said.length - blocks.length);
};

const OWNERS = /<(?=raiden-owner)/giu;

const spokenByParent = (prompt: string) => prompt.replaceAll(OWNERS, "<\u200B");

const left = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"} left out`;

export const brief = (
  prompt: string,
  said: ReadonlyArray<Said>,
  files: ReadonlyArray<string>,
  gone: ReadonlySet<string> = new Set(),
) => {
  const originals = included(said);

  const tiles = originals.toReversed().flatMap((each) => each.files);

  const all = [...new Set([...files, ...tiles.map((tile) => tile.file)])];

  const wanted = all.filter((file) => !gone.has(file));

  const sent = wanted.slice(0, MAX_FILES);

  const asked = spokenByParent(prompt);

  if (said.length === 0) {
    return { text: asked, files: sent };
  }

  const blocks = originals.map(blockOf);

  const dropped = said.length - blocks.length;

  const behind = [...wanted.slice(MAX_FILES), ...all.filter((file) => gone.has(file))].map(
    (file) => tiles.find((tile) => tile.file === file)?.name ?? file,
  );

  return {
    text: [
      asked,
      "",
      `${OWNER_TAG}${HEADING}`,
      ...(dropped === 0 ? [] : [`(${left(dropped, "older message")} to fit)`]),
      ...blocks,
      ...(behind.length === 0 ? [] : [`(${left(behind.length, "file")}: ${behind.join(", ")})`]),
    ].join("\n"),
    files: sent,
  };
};
