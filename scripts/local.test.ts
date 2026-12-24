import { expect, it } from "vitest";
import { parseEnv, r2Buckets } from "./local.ts";

it("parses quoted, unquoted, empty and commented dev vars", () => {
  expect(parseEnv("# comment\nA=1\nB=\"two words\"\nC='three'\nD=\n")).toStrictEqual({
    A: "1",
    B: "two words",
    C: "three",
    D: "",
  });
});

it("opens the bucket Vite local mode stores files in", () => {
  expect(r2Buckets([{ binding: "FILES", bucket_name: "raiden-files" }])).toStrictEqual({
    FILES: "raiden-files",
  });
});
