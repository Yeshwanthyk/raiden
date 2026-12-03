export const skillPrefix = (text: string, caret: number) =>
  caret < 0 || caret > text.length
    ? undefined
    : /(?:^|\s)\$([a-z0-9][a-z0-9._-]*|)$/iu.exec(text.slice(0, caret))?.[1];

export const skillCompletion = (text: string, caret: number, name: string) => {
  const prefix = skillPrefix(text, caret);

  if (prefix === undefined) {
    return undefined;
  }

  const gap = /\s/u.test(text.charAt(caret)) ? "" : " ";

  return { start: caret - prefix.length - 1, end: caret, replacement: `$${name}${gap}` };
};
