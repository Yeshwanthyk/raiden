import { createHash } from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { capture, child, origin, scrub } from "./client.ts";

const secret = "cf-token-0123456789abcdef";

const secrets = { CLOUDFLARE_API_TOKEN: Redacted.make(secret) };

describe("token handling", () => {
  it.effect(
    "a child gets the real token in its environment, and its output comes back without it",
    () =>
      Effect.gen(function* () {
        const script =
          "const t = process.env.CLOUDFLARE_API_TOKEN ?? ''; process.stdout.write(require('node:crypto').createHash('sha256').update(t).digest('hex') + ' ' + process.argv.length); process.stderr.write('auth ' + t)";

        const result = yield* capture(
          child(process.execPath, ["-e", script], { secrets }),
          secrets,
        );

        expect(result.ok).toBe(true);
        expect(result.stdout).toBe(`${createHash("sha256").update(secret).digest("hex")} 1`);
        expect(result.stderr).toBe("auth <redacted>");
      }),
  );

  it("prints a redacted token as a placeholder", () => {
    const token = Redacted.make(secret);

    expect(`${String(token)} ${JSON.stringify({ token })}`).not.toContain(secret);
    expect(scrub(`refused ${secret} twice ${secret}`, secrets)).toBe(
      "refused <redacted> twice <redacted>",
    );
  });

  it("sends the Access token only as a request header", () => {
    const from = origin("https://raiden-try.someone.workers.dev", Redacted.make(secret));

    expect(from.base).not.toContain(secret);
    expect(from.headers["cf-access-token"]).toBe(secret);
  });
});
