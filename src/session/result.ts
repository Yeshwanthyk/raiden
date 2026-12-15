export const textOutput = (text: string) => [{ type: "text" as const, text }];

export const say = (text: string, isError = false) => ({ output: textOutput(text), isError });

export const fail = (text: string) => say(text, true);
