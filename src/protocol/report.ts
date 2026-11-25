import { firstLine } from "./list.ts";

export type Heading = {
  readonly tier: string;
  readonly label: string;
  readonly child: string;
  readonly state: string;
};

const quoted = (label: string) => firstLine(label).replaceAll(/["[\]]/gu, "'");

export const headingOf = ({ tier, label, child, state }: Heading) =>
  `[Report from ${tier} "${quoted(label)}" · ${child} · ${state}]`;

const STARTS = /^\[(?=Report from )/gmu;

export const withoutHeadings = (text: string) => text.replaceAll(STARTS, "[​");

const HEADING =
  /^\[Report from (captain|thread|subagent) "([^"[\]]*)" · (\S+) · ([^\]\n]+)\](?:\n|$(?![\s\S]))/gmu;

export const reportsIn = (text: string) => {
  const found = [...text.matchAll(HEADING)];

  return found.map((match, index) => {
    const [whole, tier = "", label = "", child = "", state = ""] = match;

    const body = text.slice(match.index + whole.length, found[index + 1]?.index).trim();

    return { tier, label, child, state, body };
  });
};
