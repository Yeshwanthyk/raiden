import { describe, expect, test } from "vitest";
import { parseDiff } from "./diff.ts";
import { consumeDraftAddition, CreateAttempt, enqueueDraftAddition, RetryKeys } from "./retry.ts";

describe("RetryKeys", () => {
  test("reuses key across lost-response retries for identical payload", () => {
    let seq = 0;
    const keys = new RetryKeys((prefix) => `${prefix}-${++seq}`);
    const first = keys.keyFor("submit", JSON.stringify({ text: "hello", files: ["f1"] }));
    const retry = keys.keyFor("submit", JSON.stringify({ text: "hello", files: ["f1"] }));

    expect(retry).toBe(first);
    expect(seq).toBe(1);
  });

  test("mints a new key when the payload changes or after clear", () => {
    let seq = 0;
    const keys = new RetryKeys((prefix) => `${prefix}-${++seq}`);
    const first = keys.keyFor("submit", JSON.stringify({ text: "hello", files: [] }));
    const edited = keys.keyFor("submit", JSON.stringify({ text: "hello edited", files: [] }));

    expect(edited).not.toBe(first);
    keys.clear("submit");

    const next = keys.keyFor("submit", JSON.stringify({ text: "hello edited", files: [] }));

    expect(next).not.toBe(edited);
  });
});

describe("CreateAttempt", () => {
  test("reuses id and key for identical create fingerprint and resets on edit", () => {
    let seq = 0;
    const attempt = new CreateAttempt((prefix) => `${prefix}-${++seq}`);
    const fp1 = JSON.stringify({ repo: "a/b", text: "fix bug", kind: "session", files: [] });
    const first = attempt.attemptFor(fp1);
    const retry = attempt.attemptFor(fp1);

    expect(retry).toEqual(first);

    const fp2 = JSON.stringify({ repo: "a/b", text: "fix bug v2", kind: "session", files: [] });
    const edited = attempt.attemptFor(fp2);

    expect(edited.id).not.toBe(first.id);
    expect(edited.key).not.toBe(first.key);
  });
});

describe("draftHandoff", () => {
  test("delivers a queued note once to the intended session", () => {
    enqueueDraftAddition("s-test", "Increase contrast");
    expect(consumeDraftAddition("other")).toBeUndefined();
    expect(consumeDraftAddition("s-test")).toBe("Increase contrast");
    expect(consumeDraftAddition("s-test")).toBeUndefined();
  });
});

describe("parseDiff", () => {
  test("tracks exact old/new line numbers", () => {
    const sample = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,3 @@",
      " const keep = 1;",
      "-const oldVal = 2;",
      "+const newVal = 3;",
    ].join("\n");

    const files = parseDiff(sample);

    expect(files).toHaveLength(1);
    expect(files[0]?.additions).toBe(1);
    expect(files[0]?.deletions).toBe(1);

    const delLine = files[0]?.lines.find((line) => line.kind === "del");
    const addLine = files[0]?.lines.find((line) => line.kind === "add");

    expect(delLine?.oldLine).toBe(11);
    expect(addLine?.newLine).toBe(11);
  });
});
