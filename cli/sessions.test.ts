import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { normalizeRepo, parseModel, short } from "./sessions.ts";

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

      const unknown = yield* Effect.exit(parseModel("nope-99", "new"));

      expect(Exit.isFailure(unknown)).toBe(true);
    }),
  );

  it("shortens long session ids while keeping short ids intact", () => {
    expect(short("0123456789abcdef")).toBe("01234567");
    expect(short("demo-1")).toBe("demo-1");
  });
});
