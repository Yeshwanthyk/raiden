import type { PrAsset } from "../protocol/session.ts";

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/u;

const COMMENT = /<!--[\s\S]*?-->/gu;

const IMAGE = /<img\b[^>]*>/giu;

const VIDEO = /<video\b[^>]*\bsrc="([^"]+)"[^>]*>(?:[\s\S]*?<\/video>)?/giu;

const SUMMARY = /<summary>([\s\S]*?)<\/summary>/giu;

const LINK = /<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu;

const BLOCK =
  /<\/?(?:details|summary|blockquote|p|div|center|br|hr|picture|source|h[1-6]|[duo]l|d[dt]|li|table|t[rhd]|thead|tbody)\b[^>]*>/giu;

const INLINE = /<\/?(?:a|b|i|u|s|em|strong|code|kbd|sub|sup|span|font|samp)\b[^>]*>/giu;

const ASSET =
  /https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/gu;

const LONE_VIDEO = /^https:\/\/\S+$/gmu;

const attributeOf = (tag: string, name: string) =>
  new RegExp(String.raw`\b${name}="([^"]*)"`, "iu").exec(tag)?.[1] ?? "";

const imageOf = (tag: string) => {
  const src = attributeOf(tag, "src");

  const alt = attributeOf(tag, "alt").replaceAll(/[[\]\\]/gu, "");

  return src === "" ? "" : `![${alt}](${src})`;
};

const ALERT = /^([ \t]*(?:>[ \t]*)+)\[!([A-Z])([A-Z]+)\]/gmu;

const lineOf = (html: string) =>
  html.replaceAll(BLOCK, " ").replaceAll(INLINE, "").replaceAll(/\s+/gu, " ").trim();

const plainOf = (text: string) =>
  text
    .replaceAll(COMMENT, "")
    .replaceAll(VIDEO, "$1")
    .replaceAll(IMAGE, imageOf)
    .replaceAll(LINK, (_, href: string, label: string) => `[${lineOf(label)}](${href})`)
    .replaceAll(SUMMARY, (_, label: string) => `\n\n**${lineOf(label)}**\n\n`)
    .replaceAll(
      ALERT,
      (_, quote: string, first: string, rest: string) =>
        `${quote}**${first}${rest.toLowerCase()}** `,
    )
    .replaceAll(BLOCK, "\n")
    .replaceAll(INLINE, "");

export const prText = (text: string, assets: ReadonlyArray<PrAsset>) => {
  const signed = new Map(assets.map(({ id, url }) => [id, url]));

  return text
    .split(CODE)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : plainOf(part).replaceAll(ASSET, (url, id: string) => signed.get(id) ?? url),
    )
    .join("")
    .replaceAll(LONE_VIDEO, (url) => (/\.(?:mp4|mov|webm)\?/u.test(url) ? `[Video](${url})` : url))
    .trim();
};
