import { Clock, Context, Effect, Exit, Layer, Option, Schema } from "effect";
import type { AccessVars } from "./contract.ts";
import {
  ASSERTION,
  Certs,
  DevWithAccess,
  JwtClaims,
  JwtHeader,
  KeysUnavailable,
  MCP_PATH,
  NotSetUp,
  SignInRefused,
} from "./contract.ts";

const KEYS_TTL_MS = 60 * 60_000;

const REFETCH_MS = 60_000;

const LEEWAY_S = 60;

const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

type TeamKeys = ReadonlyMap<string, CryptoKey>;

type Kept = {
  readonly team: string;
  readonly at: number;
  readonly keys: Promise<Exit.Exit<TeamKeys, KeysUnavailable>>;
};

export type KeysCell = { current?: Kept | undefined };

const bytes = (base64url: string) => {
  try {
    return Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
      char.charCodeAt(0),
    );
  } catch {
    return undefined;
  }
};

const headerOf = Schema.decodeUnknownOption(Schema.fromJsonString(JwtHeader));

const claimsOf = Schema.decodeUnknownOption(Schema.fromJsonString(JwtClaims));

const certsOf = Schema.decodeUnknownEffect(Schema.fromJsonString(Certs));

const decoded = (text: string) => new TextDecoder().decode(bytes(text));

const valid = (claims: JwtClaims, team: string, auds: ReadonlyArray<string>, now: number) =>
  claims.iss === `https://${team}` &&
  [claims.aud].flat().some((aud) => auds.includes(aud)) &&
  claims.exp > now &&
  (claims.nbf ?? 0) <= now + LEEWAY_S;

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new KeysUnavailable({ cause }) });

const fetchKeys = (team: string) =>
  Effect.gen(function* () {
    const response = yield* attempt(() => fetch(`https://${team}/cdn-cgi/access/certs`));

    if (!response.ok) {
      return yield* new KeysUnavailable({ cause: `Access's certs answered ${response.status}` });
    }

    const text = yield* attempt(() => response.text());

    const certs = yield* certsOf(text).pipe(
      Effect.mapError((cause) => new KeysUnavailable({ cause })),
    );

    const imported = yield* Effect.forEach(
      certs.keys,
      (jwk) =>
        attempt(() =>
          crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, RS256, false, [
            "verify",
          ]),
        ).pipe(Effect.map((key) => [jwk.kid, key] as const)),
      { concurrency: "unbounded" },
    );

    return new Map(imported);
  });

export class Keys extends Context.Service<
  Keys,
  { key(team: string, kid: string): Effect.Effect<CryptoKey | undefined, KeysUnavailable> }
>()("raiden/access/Keys") {
  static readonly layer = (kept: KeysCell) => {
    const load = (team: string, maxAgeMs: number) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          const shared = kept.current;

          if (shared?.team === team && at - shared.at < maxAgeMs) {
            return yield* yield* restore(Effect.promise(() => shared.keys));
          }

          const pending = Promise.withResolvers<Exit.Exit<TeamKeys, KeysUnavailable>>();
          const entry: Kept = { team, at, keys: pending.promise };

          kept.current = entry;
          const fetched = yield* Effect.exit(fetchKeys(team));

          if (Exit.isFailure(fetched) && kept.current === entry) {
            kept.current = undefined;
          }

          pending.resolve(fetched);

          return yield* fetched;
        }),
      );

    return Layer.succeed(Keys)(
      Keys.of({
        key: (team, kid) =>
          Effect.gen(function* () {
            const fresh = (yield* load(team, KEYS_TTL_MS)).get(kid);

            return fresh ?? (yield* load(team, REFETCH_MS)).get(kid);
          }),
      }),
    );
  };
}

const emailOf = (jwt: string | null, team: string, auds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [head = "", body = "", signature = "", ...rest] = jwt?.split(".") ?? [];
    const header = Option.getOrUndefined(headerOf(decoded(head)));
    const claims = Option.getOrUndefined(claimsOf(decoded(body)));
    const now = (yield* Clock.currentTimeMillis) / 1000;

    if (rest.length > 0 || !header || !claims || !valid(claims, team, auds, now)) {
      return undefined;
    }

    const key = yield* Keys.use((keys) => keys.key(team, header.kid));
    const signed = bytes(signature);

    if (!key || !signed) {
      return undefined;
    }

    const verified = yield* attempt(() =>
      crypto.subtle.verify(RS256, key, signed, new TextEncoder().encode(`${head}.${body}`)),
    );

    return verified ? claims.email : undefined;
  });

const allowed = (emails: string) =>
  new Set(
    emails
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );

const admit = (email: string | undefined, emails: string) =>
  email !== undefined && allowed(emails).has(email.toLowerCase())
    ? Effect.succeed({ email })
    : Effect.fail(new SignInRefused());

export const audiences = (vars: AccessVars, pathname: string) =>
  [vars.ACCESS_AUD, pathname === MCP_PATH ? vars.MCP_ACCESS_AUD : undefined].flatMap((aud) =>
    aud === undefined || aud === "" ? [] : [aud],
  );

export const signedIn = (request: Request, vars: AccessVars) =>
  Effect.gen(function* () {
    const dev = vars.RAIDEN_DEV === "1";

    if (dev && (vars.ACCESS_AUD || vars.MCP_ACCESS_AUD)) {
      return yield* new DevWithAccess();
    }

    const emails = vars.ACCESS_EMAILS;

    if (!emails) {
      return yield* new NotSetUp();
    }

    if (dev) {
      return yield* admit(vars.RAIDEN_DEV_EMAIL, emails);
    }

    const team = vars.ACCESS_TEAM_DOMAIN;
    const aud = vars.ACCESS_AUD;

    if (!team || !aud) {
      return yield* new NotSetUp();
    }

    const email = yield* emailOf(
      request.headers.get(ASSERTION),
      team,
      audiences(vars, new URL(request.url).pathname),
    );

    return yield* admit(email, emails);
  });
