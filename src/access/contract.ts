import { Schema } from "effect";
import type { Refusable } from "../core/edge.ts";

export const localRuntime = Schema.is(
  Schema.Struct({
    RAIDEN_DEV: Schema.Literal("1"),
    RAIDEN_LOCAL: Schema.Literal("1"),
  }),
);

export const ASSERTION = "Cf-Access-Jwt-Assertion";

export const AccessVars = Schema.Struct({
  ACCESS_TEAM_DOMAIN: Schema.optionalKey(Schema.String),
  ACCESS_AUD: Schema.optionalKey(Schema.String),
  MCP_ACCESS_AUD: Schema.optionalKey(Schema.String),
  ACCESS_EMAILS: Schema.optionalKey(Schema.String),
  RAIDEN_DEV: Schema.optionalKey(Schema.String),
  RAIDEN_DEV_EMAIL: Schema.optionalKey(Schema.String),
});

export type AccessVars = typeof AccessVars.Type;

export const MCP_PATH = "/mcp";

export const StageVars = Schema.Struct({
  RAIDEN_DEV: Schema.optionalKey(Schema.String),
  RAIDEN_STAGE: Schema.optionalKey(Schema.String),
});

export const stageOf = Schema.decodeUnknownOption(StageVars);

export const devOnly = (stage: typeof StageVars.Type) =>
  stage.RAIDEN_DEV === "1" || stage.RAIDEN_STAGE === "dev";

export const JwtHeader = Schema.Struct({ alg: Schema.Literal("RS256"), kid: Schema.String });

export const JwtClaims = Schema.Struct({
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  iss: Schema.String,
  email: Schema.String,
  exp: Schema.Finite,
  nbf: Schema.optionalKey(Schema.Finite),
});

export type JwtClaims = typeof JwtClaims.Type;

export const Certs = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({
      kid: Schema.String,
      kty: Schema.Literal("RSA"),
      n: Schema.String,
      e: Schema.String,
    }),
  ),
});

export class SignInRefused
  extends Schema.TaggedError<SignInRefused>()("SignInRefused", {})
  implements Refusable
{
  get refusal() {
    return { status: 401, message: "Sign in to raiden through Cloudflare Access." } as const;
  }
}

export class NotSetUp extends Schema.TaggedError<NotSetUp>()("NotSetUp", {}) implements Refusable {
  get refusal() {
    return {
      status: 500,
      message:
        "raiden's Access isn't set up: it needs ACCESS_TEAM_DOMAIN, ACCESS_AUD and ACCESS_EMAILS.",
    } as const;
  }
}

export class DevWithAccess
  extends Schema.TaggedError<DevWithAccess>()("DevWithAccess", {})
  implements Refusable
{
  get refusal() {
    return {
      status: 500,
      message:
        "raiden refuses every request: RAIDEN_DEV is set on a Worker that has a real ACCESS_AUD.",
    } as const;
  }
}

export class KeysUnavailable
  extends Schema.TaggedError<KeysUnavailable>()("KeysUnavailable", { cause: Schema.Defect() })
  implements Refusable
{
  get refusal() {
    return {
      status: 503,
      message: "raiden couldn't check the sign-in with Cloudflare Access; try again.",
    } as const;
  }
}
