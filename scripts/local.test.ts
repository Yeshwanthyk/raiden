import { expect, it } from "vitest";
import { parseEnv } from "./local.ts";

it("parses quoted, unquoted, empty and commented dev vars", () => {
  expect(parseEnv("# comment\nA=1\nB=\"two words\"\nC='three'\nD=\n")).toStrictEqual({
    A: "1",
    B: "two words",
    C: "three",
    D: "",
  });
});
