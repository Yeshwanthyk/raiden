export type Frontmatter = {
  readonly name: string | undefined;
  readonly description: string | undefined;
};

const FIELD = /^(name|description):[ \t]*(.*)$/u;

const BLOCK_SCALAR = /^[>|][+-]?$/u;

const unquote = (value: string) => {
  const single = /^'(.*)'$/su.exec(value)?.[1];

  if (single !== undefined) {
    return single.replaceAll("''", "'");
  }

  const double = /^"(.*)"$/su.exec(value)?.[1];

  return double === undefined ? value : double.replaceAll(String.raw`\"`, '"');
};

const valueAt = (lines: ReadonlyArray<string>, index: number, first: string) => {
  const rest = lines.slice(index + 1);

  const end = rest.findIndex((line) => !/^\s/u.test(line) && line.trim() !== "");

  const continued = (end < 0 ? rest : rest.slice(0, end)).map((line) => line.trim());

  return BLOCK_SCALAR.test(first)
    ? continued.join(" ").trim()
    : unquote([first, ...continued].join(" ").trim());
};

export const frontmatter = (markdown: string) => {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown)?.[1];

  const lines = block?.split(/\r?\n/u) ?? [];

  const found = (key: string) => {
    const index = lines.findIndex((line) => FIELD.exec(line)?.[1] === key);

    const first = FIELD.exec(lines[index] ?? "")?.[2]?.trim();

    return first === undefined ? undefined : valueAt(lines, index, first);
  };

  return { name: found("name"), description: found("description") } satisfies Frontmatter;
};
