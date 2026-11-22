import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { capture, child, origin, scrub } from "./client.ts";

const secret = "cf-token-0123456789abcdef";

const secrets = { CLOUDFLARE_API_TOKEN: Redacted.make(secret) };

describe("token handling", () => {
  it("hands a token to a child through its environment, never its arguments", () => {
    const command = child("wrangler", ["deploy", "--config", "dist/raiden/wrangler.deploy.json"], {
      secrets,
      env: { CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" },
    });

    expect(JSON.stringify(command.args)).not.toContain(secret);
    expect(command.options.env?.["CLOUDFLARE_API_TOKEN"]).toBe(secrets.CLOUDFLARE_API_TOKEN);
  });

  it.effect("a child sees the token, and its output comes back without it", () =>
    Effect.gen(function* () {
      const script =
        "process.stdout.write(String(process.argv.length)); process.stderr.write('auth ' + process.env.CLOUDFLARE_API_TOKEN)";

      const result = yield* capture(child(process.execPath, ["-e", script], { secrets }), secrets);

      expect(result.ok).toBe(true);
      expect(result.stdout).not.toContain(secret);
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
