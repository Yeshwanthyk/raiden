export const IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export const VIDEO_TYPES: ReadonlySet<string> = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

export const MAX_FILE_BYTES = 95 * 1024 * 1024;

export const MAX_IMAGES = 4;

export const MAX_FILES = 4;

export const ROW_BYTES = 8_000_000;

export const IMAGE_BUDGET = 6 * 1024 * 1024;

export const MAX_TEXT_CHARS = 200_000;

export const FILE = /^[0-9a-f]{32}$/u;

export type Kind = "image" | "screenshot" | "video";

export type Tile = {
  readonly kind: Kind;
  readonly file: string;
  readonly type: string;
  readonly name: string;
};

export const baseType = (type: string) => type.replace(/;.*$/su, "").trim().toLowerCase();

export const kindOf = (type: string) => {
  const base = baseType(type);

  return IMAGE_TYPES.has(base) ? "image" : VIDEO_TYPES.has(base) ? "video" : undefined;
};

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const unescape = (text: string) =>
  text
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");

export const fileTag = (tile: Tile) =>
  `<raiden-file kind="${tile.kind}" file="${tile.file}" type="${escape(tile.type)}" name="${escape(tile.name)}"/>`;

const TAG = /<raiden-file((?:\s+[a-z]+="[^"]*")*)\s*\/>\n?/gu;

const ATTRIBUTE = /([a-z]+)="([^"]*)"/gu;

const tileOf = (attributes: string) => {
  const read = new Map(
    [...attributes.matchAll(ATTRIBUTE)].map(([, key = "", value = ""]) => [key, unescape(value)]),
  );

  const kind = read.get("kind");

  const file = read.get("file") ?? "";

  const type = read.get("type") ?? "";

  const media = kindOf(type);

  const fits =
    (kind === "video" && media === "video") ||
    ((kind === "image" || kind === "screenshot") && media === "image");

  return fits && FILE.test(file)
    ? [{ kind, file, type, name: read.get("name") ?? kind } satisfies Tile]
    : [];
};

export const filesBlock = (tiles: ReadonlyArray<Tile>, notes: ReadonlyArray<string>) =>
  ["<raiden-files>", ...tiles.map(fileTag), ...notes, "</raiden-files>"].join("\n");

const BLOCK = /\n*<raiden-files>([\s\S]*?)<\/raiden-files>\n?/gu;

const tagsIn = (text: string) =>
  [...text.matchAll(TAG)].flatMap(([, attributes = ""]) => tileOf(attributes));

export const readFiles = (text: string) => {
  const tiles: Array<Tile> = [];

  const rest = text
    .replaceAll(BLOCK, (_whole: string, inner: string) => {
      tiles.push(...tagsIn(inner));

      return "";
    })
    .replaceAll(TAG, (whole: string, attributes: string) => {
      const found = tileOf(attributes);

      tiles.push(...found);

      return found.length === 0 ? whole : "";
    });

  return { tiles, text: rest === text ? text : rest.trim() };
};
