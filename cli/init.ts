import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { Flag, Command } from "effect/cli";
import {
  accounts,
  cloudflareLayer,
  ensureAccess,
  ensureBucket,
  found,
  leftovers,
  PERMISSIONS,
  putSecrets,
  remove,
  subdomain,
  teamDomain,
  tokenPage,
} from "../deploy/cloudflare.ts";
import {
  builtOf,
  containersIn,
  deployConfig,
  plan,
  planLines,
  routeHost,
  WorkerName,
  workersUrl,
} from "../deploy/plan.ts";
import { capture, child, failure } from "./client.ts";
import { bold, dim, green, output, say } from "./common.ts";
import { readConfig, removeConfig, writeConfig } from "./config.ts";

const root = join(import.meta.dirname, "..");

const bin = (name: string) => join(root, "node_modules", ".bin", name);

const Email = Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/u));

const Redirect = Schema.fromJsonString(Schema.Struct({ configPath: Schema.String }));

const WranglerToken = Schema.fromJsonString(Schema.Struct({ token: Schema.String }));

const refused = (step: keyof typeof PERMISSIONS) => (error: { readonly _tag: string }) =>
  failure(
    "cloudflare",
    `Cloudflare refused: ${step} (${error._tag})`,
    `The token needs "${PERMISSIONS[step]}". Make one at ${tokenPage()}`,
    3,
  );

const cloudflareToken = Effect.gen(function* () {
  const env = process.env["CLOUDFLARE_API_TOKEN"];

  if (env !== undefined && env !== "") {
    return Redacted.make(env);
  }

  const result = yield* capture(child(bin("wrangler"), ["auth", "token", "--json"], { cwd: root }));

  const token = Schema.decodeUnknownOption(WranglerToken)(result.stdout);

  if (!result.ok || Option.isNone(token)) {
    return yield* failure(
      "cloudflare",
      "No Cloudflare token: CLOUDFLARE_API_TOKEN is unset and wrangler is not logged in",
      `pnpm exec wrangler login, or make a token at ${tokenPage()}`,
      3,
    );
  }

  return Redacted.make(token.value.token);
}).pipe(Effect.mapError((error) => failure("cloudflare", error.message, tokenPage(), 3)));

const pickAccount = (wanted: Option.Option<string>) =>
  Effect.gen(function* () {
    const all = yield* accounts.pipe(Effect.mapError(refused("accounts")));

    const matches = all.filter((account) =>
      Option.match(wanted, {
        onNone: () => true,
        onSome: (id) => account.id === id || account.name === id,
      }),
    );

    const [only, ...more] = matches;

    if (only === undefined || more.length > 0) {
      return yield* failure(
        "account",
        only === undefined
          ? "No matching Cloudflare account"
          : "This token reaches several accounts",
        `Pass --account with one of: ${all.map((account) => `${account.id} (${account.name})`).join(", ")}`,
        2,
      );
    }

    return only.id;
  });

const gitEmail = capture(child("git", ["config", "user.email"])).pipe(
  Effect.map((result) => result.stdout.trim()),
  Effect.orElseSucceed(() => ""),
);

const run = (
  what: string,
  command: string,
  args: ReadonlyArray<string>,
  launch: Parameters<typeof child>[2],
) =>
  capture(child(command, args, launch), launch?.secrets).pipe(
    Effect.mapError(() => failure("spawn", `Could not run ${what}`, "pnpm install")),
    Effect.flatMap((result) =>
      result.ok
        ? Effect.succeed(result.stdout)
        : Effect.fail(
            failure(
              what,
              `${what} failed:\n${result.stderr.slice(-2000)}`,
              "raiden init --dry-run",
            ),
          ),
    ),
  );

const readBuilt = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const redirectPath = join(root, ".wrangler", "deploy", "config.json");

  const redirect = yield* Schema.decodeUnknownEffect(Redirect)(
    yield* fs.readFileString(redirectPath),
  );

  const path = join(dirname(redirectPath), redirect.configPath);

  const raw = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
    yield* fs.readFileString(path),
  );

  return { path, raw };
}).pipe(
  Effect.provide(NodeServices.layer),
  Effect.mapError(() => failure("build", "The build left no Worker config", "pnpm build")),
);

const initFlags = {
  name: Flag.String("name").pipe(Flag.optional),
  email: Flag.String("email").pipe(Flag.optional),
  account: Flag.String("account").pipe(Flag.optional),
  env: Flag.String("env").pipe(Flag.optional),
  dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
};

type InitFlags = Command.Command.Config.Infer<typeof initFlags>;

const runInit = (flags: InitFlags, token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const email = Option.getOrElse(flags.email, () => "") || (yield* gitEmail);

    if (Option.isNone(Schema.decodeUnknownOption(Email)(email))) {
      return yield* failure("usage", "No owner email", "raiden init --email you@example.com", 2);
    }

    const accountId = yield* pickAccount(flags.account);

    yield* say(dim("Building raiden…"));
    yield* run("vite build", bin("vite"), ["build"], {
      cwd: root,
      env: Option.match(flags.env, {
        onNone: () => ({}),
        onSome: (env) => ({ CLOUDFLARE_ENV: env }),
      }),
    });

    const built = yield* readBuilt;

    const decoded = builtOf(built.raw);

    const name = Option.isSome(flags.env)
      ? Option.map(decoded, (config) => config.name)
      : Option.filter(flags.name, (candidate) =>
          Option.isSome(Schema.decodeUnknownOption(WorkerName)(candidate)),
        );

    if (Option.isNone(name) || Option.isNone(decoded)) {
      return yield* failure(
        "usage",
        "A name is lowercase letters, digits and hyphens",
        "raiden init --name raiden-me",
        2,
      );
    }

    const host = routeHost(decoded.value);

    const sub = yield* subdomain(accountId).pipe(Effect.mapError(refused("worker")));

    if (host === null && sub === null) {
      return yield* failure(
        "cloudflare",
        "This account has no workers.dev subdomain yet",
        "Open Workers & Pages in the Cloudflare dashboard once to choose one, then run init again",
        3,
      );
    }

    const url = host === null ? workersUrl(name.value, sub ?? "") : `https://${host}`;

    const existing = yield* found(accountId, name.value).pipe(Effect.mapError(refused("worker")));

    const steps = plan(
      { name: name.value, account: accountId, url, email, containers: containersIn(built.raw) },
      existing,
    );

    yield* say(planLines(steps).join("\n"));

    if (flags.dryRun) {
      return yield* output({ dryRun: true, url, steps }, `${dim("Dry run: nothing changed.")}`);
    }

    yield* ensureBucket(accountId, name.value).pipe(Effect.mapError(refused("bucket")));

    const deployPath = join(dirname(built.path), "wrangler.deploy.json");

    yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      yield* fs.writeFileString(
        deployPath,
        JSON.stringify(Option.isSome(flags.env) ? built.raw : deployConfig(built.raw, name.value)),
      );
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.mapError(() => failure("build", `Could not write ${deployPath}`, "pnpm build")),
    );

    yield* say(dim(`Deploying ${name.value}…`));
    yield* run("wrangler deploy", bin("wrangler"), ["deploy", "--config", deployPath], {
      cwd: root,
      secrets: { CLOUDFLARE_API_TOKEN: token },
      env: { CLOUDFLARE_ACCOUNT_ID: accountId },
    });

    yield* say(dim("Putting Access in front…"));

    const aud = yield* ensureAccess(accountId, name.value, email).pipe(
      Effect.mapError(refused("access")),
    );

    const team = yield* teamDomain(url, aud).pipe(
      Effect.mapError((error) =>
        failure("access", error.message, "raiden init again in a minute", 3),
      ),
    );

    yield* putSecrets(accountId, name.value, [
      ["ACCESS_TEAM_DOMAIN", team],
      ["ACCESS_AUD", aud],
      ["ACCESS_EMAILS", email],
    ]).pipe(Effect.mapError(refused("worker")));

    yield* writeConfig({ name: name.value, accountId, url });

    return yield* output(
      { name: name.value, url },
      [
        `${green("✓")} ${bold(name.value)} is up at ${url}, behind Access for ${email}.`,
        "",
        "Next:",
        `  cloudflared access login ${url}`,
        "  gh auth token | raiden login github",
        "  raiden login chatgpt",
        "  raiden doctor",
      ].join("\n"),
    );
  });

const withCloudflare = <A, E, R>(
  body: (token: Redacted.Redacted<string>) => Effect.Effect<A, E, R>,
) =>
  cloudflareToken.pipe(
    Effect.flatMap((token) => body(token).pipe(Effect.provide(cloudflareLayer(token)))),
  );

export const init = Command.make("init", initFlags, (flags) =>
  withCloudflare((token) => runInit(flags, token)),
);

const destroyFlags = {
  name: Flag.String("name"),
  account: Flag.String("account").pipe(Flag.optional),
};

export const destroy = Command.make("destroy", destroyFlags, (flags) =>
  withCloudflare(() =>
    Effect.gen(function* () {
      if (Option.isNone(Schema.decodeUnknownOption(WorkerName)(flags.name))) {
        return yield* failure(
          "usage",
          "A name is lowercase letters, digits and hyphens",
          "raiden destroy --name raiden-me",
          2,
        );
      }

      const config = yield* readConfig;

      const accountId =
        config?.name === flags.name && Option.isNone(flags.account)
          ? config.accountId
          : yield* pickAccount(flags.account);

      yield* remove(accountId, flags.name, (text) => process.stderr.write(`${dim(text)}\n`)).pipe(
        Effect.mapError(refused("worker")),
      );

      const left = yield* leftovers(accountId, flags.name).pipe(Effect.mapError(refused("worker")));

      if (left.length > 0) {
        return yield* failure(
          "cloudflare",
          `Still there: ${left.join(", ")}`,
          `raiden destroy --name ${flags.name}`,
          1,
        );
      }

      if (config?.name === flags.name) {
        yield* removeConfig;
      }

      return yield* output(
        { name: flags.name, removed: true },
        `${green("✓")} ${flags.name} is gone: Worker, bucket and Access app.`,
      );
    }),
  ),
);
