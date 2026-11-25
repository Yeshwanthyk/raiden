import type { Cursor, Page } from "@earendil-works/pi-durable";
import { linesIn } from "../protocol/conversation.ts";
import type { Line, Stored } from "../protocol/conversation.ts";

export const READ_BYTES = 50 * 1024;

export const PATCH_BYTES = 40 * 1024;

const TEXT_BYTES = 16 * 1024;

const OUTPUT_BYTES = 2000;

const GIT = "diff --git ";

const LEGACY = "Index: ";

const encoder = new TextEncoder();

export const sizeOf = (text: string) => encoder.encode(text).length;

const decode = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes, { stream: true });

export const head = (text: string, most: number) => {
  const bytes = encoder.encode(text);

  if (bytes.length <= most) {
    return text;
  }

  const kept = decode(bytes.subarray(0, most));

  const end = kept.lastIndexOf("\n");

  const shown = end > 0 ? kept.slice(0, end) : kept;

  const left = bytes.length - sizeOf(shown) - (end > 0 ? 1 : 0);

  return `${shown}\n[${left} more bytes]`;
};

const CONTINUED = 0b1000_0000;

const LEADING = 0b1100_0000;

export const tail = (text: string, most: number) => {
  const bytes = encoder.encode(text);

  if (bytes.length <= most) {
    return text;
  }

  let from = bytes.length - most;

  while (((bytes[from] ?? 0) & LEADING) === CONTINUED) {
    from += 1;
  }

  const kept = decode(bytes.subarray(from));

  const start = kept.indexOf("\n") + 1;

  const shown = start === kept.length ? kept : kept.slice(start);

  return `[${bytes.length - sizeOf(shown)} earlier bytes]\n${shown}`;
};

const changedIn = (lines: ReadonlyArray<string>, sign: string) =>
  lines.filter((line) => line.startsWith(sign)).length;

const fileIn = (path: string, patch: string) => {
  const lines = patch.split("\n");

  const hunks = lines.findIndex((line) => line.startsWith("@@"));

  const body = hunks === -1 ? [] : lines.slice(hunks);

  return {
    path,
    additions: changedIn(body, "+"),
    deletions: changedIn(body, "-"),
    patch,
  };
};

const firstLine = (text: string) => text.split("\n", 1)[0] ?? "";

const namedIn = (header: string) =>
  header.startsWith('"')
    ? header.slice('"a/'.length, (header.length - " ".length) / 2 - 1)
    : header.slice("a/".length, (header.length - " ".length) / 2);

const chunksIn = (patch: string, separator: string, starts: string) =>
  patch
    .split(`${separator}${starts}`)
    .map(
      (chunk, at, all) => `${at === 0 ? "" : starts}${chunk}${at === all.length - 1 ? "" : "\n"}`,
    );

export const filesIn = (patch: string) => {
  if (patch === "") {
    return [];
  }

  return patch.startsWith(LEGACY)
    ? chunksIn(patch, "\n\n", LEGACY).map((chunk) =>
        fileIn(firstLine(chunk).slice(LEGACY.length), chunk),
      )
    : chunksIn(patch, "\n", GIT).map((chunk) =>
        fileIn(namedIn(firstLine(chunk).slice(GIT.length)), chunk),
      );
};

type File = ReturnType<typeof filesIn>[number];

export const narrow = (files: ReadonlyArray<File>, path?: string) => {
  if (path !== undefined) {
    const file = files.find((each) => each.path === path);

    return { patch: file === undefined ? "" : head(file.patch, PATCH_BYTES), omitted: [] };
  }

  const shown: Array<string> = [];

  const omitted: Array<string> = [];

  let left = PATCH_BYTES;

  for (const file of files) {
    const bytes = sizeOf(file.patch) + 1;

    if (bytes > left) {
      omitted.push(file.path);
    } else {
      left -= bytes;
      shown.push(file.patch);
    }
  }

  return { patch: shown.join("\n"), omitted };
};

type Tool = NonNullable<Line["tool"]>;

const outcomeOf = ({ failed, exit }: Tool) =>
  `${failed ? " failed" : ""}${exit === undefined ? "" : ` (exit ${exit})`}`;

const titleOf = (line: Line) => line.origin ?? line.role;

const calledOf = (line: Line, tool: Tool, output: string) =>
  [line.text, output].filter((each) => each !== "").join("\n");

const blockOf = (line: Line) => {
  if (line.tool !== undefined) {
    const { tool } = line;

    const body = calledOf(line, tool, tail(tool.output, OUTPUT_BYTES));

    return `#${line.id} ${tool.name}${outcomeOf(tool)} · call ${tool.call}${body === "" ? "" : `\n${body}`}`;
  }

  const files =
    line.files.length === 0 ? "" : `\n(files: ${line.files.map((tile) => tile.name).join(", ")})`;

  return `#${line.id} ${titleOf(line)}\n${head(line.text, TEXT_BYTES)}${files}`;
};

const entriesIn = (lines: ReadonlyArray<Line>) => {
  const entries = new Map<number, Array<string>>();

  for (const line of lines) {
    const blocks = entries.get(line.id) ?? [];

    blocks.push(blockOf(line));
    entries.set(line.id, blocks);
  }

  return [...entries].toReversed();
};

export const page = (lines: ReadonlyArray<Line>) => {
  const shown: Array<string> = [];

  let left = READ_BYTES;

  let last: number | undefined;

  for (const [id, blocks] of entriesIn(lines)) {
    const text = head(blocks.join("\n"), READ_BYTES);

    const bytes = sizeOf(text) + 2;

    if (last !== undefined && bytes > left) {
      return { text: shown.join("\n\n"), before: last };
    }

    left -= bytes;
    last = id;
    shown.push(text);
  }

  return { text: shown.join("\n\n"), before: undefined };
};

export const during = async <Found>(busy: () => boolean, read: () => Promise<Found>) => {
  const before = busy();

  const found = await read();

  return { found, busy: before || busy() };
};

const BATCH = 200;

export const newest = async <Found>(
  more: (count: number, cursor?: Cursor) => Promise<Page<Stored, Cursor>>,
  before: number | undefined,
  find: (lines: ReadonlyArray<Line>, end: boolean) => Found | undefined,
) => {
  const entries: Array<Stored> = [];

  let cursor: Cursor | undefined;

  let found: Found | undefined;

  do {
    const { items, next } = await more(BATCH, cursor);

    entries.push(...items.filter((entry) => before === undefined || entry.id < before));
    cursor = next;
    found = find(linesIn(entries.toReversed()), cursor === undefined);
  } while (found === undefined && cursor !== undefined);

  return found;
};

export const callText = (lines: ReadonlyArray<Line>, call: string) => {
  const line = lines.findLast((each) => each.tool?.call === call);

  return line?.tool === undefined
    ? undefined
    : `${line.tool.name}${outcomeOf(line.tool)}\n${calledOf(line, line.tool, tail(line.tool.output, READ_BYTES))}`;
};
