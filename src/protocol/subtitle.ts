const WRAPPED = /^(?:"[^"]*"|“[^”]*”|'(?:[^']|(?<=\w)'(?=\w))*'|‘(?:[^’]|(?<=\w)’(?=\w))*’)$/u;

export const subtitleText = (value: string | null | undefined) => {
  const line = value?.trim() ?? "";

  return WRAPPED.test(line) ? line.slice(1, -1).trim() : line;
};
