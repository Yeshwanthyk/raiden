export const MAX_OUTPUT = 64_000;

export const keepEnd = () => {
  let text = "";
  let seen = 0;

  return {
    output: (chunk: string) => {
      seen += chunk.length;
      text += chunk.slice(-MAX_OUTPUT);

      if (text.length > MAX_OUTPUT * 2) {
        text = text.slice(-MAX_OUTPUT);
      }
    },
    read: () =>
      seen > MAX_OUTPUT
        ? `${text.slice(-MAX_OUTPUT).toWellFormed()}\n[first ${seen - MAX_OUTPUT} characters of output cut]`
        : text,
  };
};
