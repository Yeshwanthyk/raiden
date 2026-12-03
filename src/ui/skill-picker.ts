export const skillToken = (text: string, caret: number) => {
  if (caret < 0 || caret > text.length) {
    return undefined;
  }

  const query = /(?:^|\s)\$([a-z0-9][a-z0-9._-]*|)$/iu.exec(text.slice(0, caret))?.[1];

  if (query === undefined) {
    return undefined;
  }

  const end = caret + (/^[a-z0-9._-]*/iu.exec(text.slice(caret))?.[0].length ?? 0);

  return { start: caret - query.length - 1, end, query };
};

export const skillMatches = (skills: ReadonlyArray<string>, query: string) =>
  skills.filter((skill) => skill.toLowerCase().startsWith(query.toLowerCase()));

export const skillEdit = (text: string, caret: number, name: string) => {
  const token = skillToken(text, caret);

  if (token === undefined) {
    return undefined;
  }

  const gap = /\s/u.test(text.charAt(token.end)) ? "" : " ";

  return { start: token.start, end: token.end, replacement: `$${name}${gap}` };
};
