import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Option } from "effect";
import type { Row } from "../src/protocol/home.ts";
import { matchRows, normalizeRepo, parseModel, short, Ui, uiState } from "./sessions.ts";

const makeRow = (id: string, ui: Ui, settled = false) =>
  ({
    id,
    repo: "acme/web",
    prompt: "Fix bug",
    title: null,
    rev: 1,
    ui,
    updated: 0,
    parent: null,
    kind: "session",
    settled,
  }) satisfies Row;

describe("CLI session helpers", () => {
  it.effect("normalizes owner/repo and GitHub URLs", () =>
    Effect.gen(function* () {
      expect(yield* normalizeRepo("acme/web", "new")).toBe("acme/web");
      expect(yield* normalizeRepo("https://github.com/acme/web.git", "new")).toBe("acme/web");
      expect(yield* normalizeRepo("https://github.com/acme/web/", "new")).toBe("acme/web");

      const bad = yield* Effect.exit(normalizeRepo("not-a-repo", "new"));

      expect(Exit.isFailure(bad)).toBe(true);
    }),
  );

  it.effect("resolves bare and provider-qualified models", () =>
    Effect.gen(function* () {
      expect(yield* parseModel("gpt-6.1-sol", "new")).toStrictEqual({
        provider: "chatgpt",
        model: "gpt-6.1-sol",
      });

      expect(yield* parseModel("cloudflare/@cf/zai-org/glm-5.3", "new")).toStrictEqual({
        provider: "cloudflare",
        model: "@cf/zai-org/glm-5.3",
      });

      expect(yield* parseModel("opencode-go/glm-5.3", "new")).toStrictEqual({
        provider: "opencode-go",
        model: "glm-5.3",
      });

      expect(yield* parseModel("claude/claude-opus-5-5", "new")).toStrictEqual({
        provider: "claude",
        model: "claude-opus-5-5",
      });

      expect(
        yield* parseModel("claude/claude-fable-5-2", "new", Option.some("max" as const)),
      ).toStrictEqual({ provider: "claude", model: "claude-fable-5-2", effort: "max" });

      const misfit = yield* Effect.exit(
        parseModel("opencode-go/kimi-k3", "new", Option.some("low" as const)),
      );

      expect(Option.getOrUndefined(Exit.findErrorOption(misfit))).toMatchObject({
        message: "opencode-go/kimi-k3 has no effort low; it takes max.",
      });

      const shared = yield* Effect.exit(parseModel("claude-opus-5-5", "new"));

      expect(Option.getOrUndefined(Exit.findErrorOption(shared))).toMatchObject({
        message:
          "Ambiguous model claude-opus-5-5; specify provider: anthropic/claude-opus-5-5, claude/claude-opus-5-5",
      });

      const unknown = yield* Effect.exit(parseModel("nope-99", "new"));

      expect(Exit.isFailure(unknown)).toBe(true);
    }),
  );

  it.effect("resolves exact ids and 4+ char prefixes and rejects ambiguous or missing ids", () =>
    Effect.gen(function* () {
      const sessions = [
        makeRow("abcd1111aaaa", Ui.cases.settled.make({})),
        makeRow("abcd2222bbbb", Ui.cases.running_turn.make({})),
        makeRow("xy", Ui.cases.ready.make({})),
      ];

      expect(
        (yield* matchRows(sessions, ["abcd1", "xy"], "read")).map((row) => row.id),
      ).toStrictEqual(["abcd1111aaaa", "xy"]);

      const ambiguous = yield* Effect.exit(matchRows(sessions, ["abcd"], "read"));

      expect(Option.getOrUndefined(Exit.findErrorOption(ambiguous))?.code).toBe("ambiguous");

      const missing = yield* Effect.exit(matchRows(sessions, ["zzzz"], "read"));

      expect(Option.getOrUndefined(Exit.findErrorOption(missing))?.code).toBe("not_found");

      const tooShort = yield* Effect.exit(matchRows(sessions, ["abc"], "read"));

      expect(Option.getOrUndefined(Exit.findErrorOption(tooShort))?.code).toBe("usage");
    }),
  );

  it("formats UI states including settled and PR states", () => {
    expect(uiState(makeRow("a", Ui.cases.settled.make({}), false))).toBe("idle");
    expect(uiState(makeRow("a", Ui.cases.settled.make({}), true))).toBe("settled");
    expect(uiState(makeRow("a", Ui.cases.running_turn.make({}), false))).toBe("working");
    expect(uiState(makeRow("a", Ui.cases.pr_open.make({ number: 42 }), false))).toBe("pr #42");
    expect(uiState(makeRow("a", Ui.cases.pr_open.make({ number: 42, merged: true }), false))).toBe(
      "pr #42 merged",
    );
    expect(uiState(makeRow("a", Ui.cases.pr_open.make({ number: 42 }), true))).toBe(
      "pr #42 · settled",
    );
  });

  it("shortens long session ids while keeping short ids intact", () => {
    expect(short("0123456789abcdef")).toBe("01234567");
    expect(short("demo-1")).toBe("demo-1");
  });
});
