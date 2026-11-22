import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Option, Predicate, Redacted, Schema } from "effect";
import { Flag, Command } from "effect/cli";
import {
  accounts,
  cloudflareLayer,
  containersAllowed,
  ensureAccess,
  ensureBucket,
  leftovers,
  permissions,
  PERMISSIONS,
  putSecrets,
  remove,
  seen,
  subdomain,
  teamDomain,
  tokenPage,
} from "../deploy/cloudflare.ts";
import type { AccessNotReady, Refused } from "../deploy/cloudflare.ts";
import {
  builtOf,
  deployConfig,
  Email,
  names,
  owned,
  plan,
  planLines,
  refusal,
  routeHost,
  SANDBOX_IMAGE,
  WorkerName,
  workersUrl,
} from "../deploy/plan.ts";
import { capture, child, failure } from "./client.ts";
import { ask, bold, dim, green, interactive, output, say } from "./common.ts";
import { readConfig, removeConfig, writeConfig } from "./config.ts";

const root = join(import.meta.dirname, "..");

const bin = (name: string) => join(root, "node_modules", ".bin", name);

const Redirect = Schema.fromJsonString(Schema.Struct({ configPath: Schema.String }));

const refused = (error: Refused | AccessNotReady) =>
  Predicate.isTagged(error, "Refused")
    ? failure(
        "cloudflare",
        `Cloudflare refused: ${error.step} (${error.cause})`,
        `The token needs "${PERMISSIONS[error.step]}". Make one at ${tokenPage()}`,
        3,
      )
    : failure("access", error.message, "raiden init again in a minute", 3);

const cloudflareToken = Effect.gen(function* () {
  const env = process.env["CLOUDFLARE_API_TOKEN"];

  return env !== undefined && env !== ""
    ? Redacted.make(env)
    : yield* failure(
        "cloudflare",
        "CLOUDFLARE_API_TOKEN is not set",
        `Make a token at ${tokenPage()}, then CLOUDFLARE_API_TOKEN=<token> raiden <command>`,
        3,
      );
});

const pickAccount = (wanted: Option.Option<string>) =>
  Effect.gen(function* () {
    const all = yield* accounts.pipe(Effect.mapError(refused));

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

const validName = (name: string, command: string) =>
  Option.isSome(Schema.decodeUnknownOption(WorkerName)(name))
    ? Effect.void
    : failure(
        "usage",
        `${name} is not a Worker name: use lowercase letters, digits and hyphens`,
        `raiden ${command} --name raiden-me`,
        2,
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

const sandboxImage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  return (yield* fs.readFileString(join(root, "wrangler.jsonc"))).match(SANDBOX_IMAGE)?.[0] ?? null;
}).pipe(
  Effect.provide(NodeServices.layer),
  Effect.mapError(() => failure("build", "wrangler.jsonc is missing", "git status")),
);

const initFlags = {
  name: Flag.String("name"),
  email: Flag.String("email").pipe(Flag.optional),
  account: Flag.String("account").pipe(Flag.optional),
  env: Flag.String("env").pipe(Flag.optional),
  dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
  force: Flag.Boolean("force").pipe(Flag.withDefault(false)),
};

type InitFlags = Command.Command.Config.Infer<typeof initFlags>;

const runInit = (flags: InitFlags, token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const name = flags.name;

    yield* validName(name, "init");

    const email = Option.getOrElse(flags.email, () => "") || (yield* gitEmail);

    if (Option.isNone(Schema.decodeUnknownOption(Email)(email))) {
      return yield* failure("usage", "No owner email", "raiden init --email you@example.com", 2);
    }

    const accountId = yield* pickAccount(flags.account);

    yield* permissions(accountId).pipe(Effect.mapError(refused));

    const allowed = yield* containersAllowed(accountId);

    const config = yield* readConfig;

    const current = yield* seen(accountId, name).pipe(Effect.mapError(refused));

    const blocked = refusal("init", name, current, {
      configured: config?.name === name && config.accountId === accountId,
      force: flags.force,
    });

    if (Option.isSome(blocked)) {
      const go =
        blocked.value.confirm &&
        interactive &&
        /^y(?:es)?$/iu.test(
          (yield* ask(`${blocked.value.message}. Deploy over it? [y/N] `)).trim(),
        );

      if (!go) {
        return yield* failure("refused", blocked.value.message, blocked.value.hint, 2);
      }
    }

    const sub = yield* subdomain(accountId).pipe(Effect.mapError(refused));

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

    if (Option.isNone(decoded) || (Option.isSome(flags.env) && decoded.value.name !== name)) {
      return yield* failure(
        "build",
        `The build is not the Worker ${name}`,
        "raiden init --env <env> --name <that env's Worker name>",
        2,
      );
    }

    const pinned = yield* sandboxImage;

    const image = Option.isSome(flags.env)
      ? (JSON.stringify(built.raw).match(SANDBOX_IMAGE)?.[0] ?? null)
      : allowed
        ? pinned
        : null;

    if (image !== null && !allowed) {
      return yield* failure(
        "cloudflare",
        `${name} runs a container sandbox, and this token cannot reach Containers`,
        `The token needs "${PERMISSIONS.containers}". Make one at ${tokenPage()}`,
        3,
      );
    }

    const host = Option.isSome(flags.env) ? routeHost(decoded.value) : null;

    if (host === null && sub === null) {
      return yield* failure(
        "cloudflare",
        "This account has no workers.dev subdomain yet",
        "Open Workers & Pages in the Cloudflare dashboard once to choose one, then run init again",
        3,
      );
    }

    const url = host === null ? workersUrl(name, sub ?? "") : `https://${host}`;

    const steps = plan({ name, url, email, image }, current);

    yield* say(planLines(steps).join("\n"));

    if (flags.dryRun) {
      return yield* output({ dryRun: true, url, steps }, `${dim("Dry run: nothing changed.")}`);
    }

    yield* ensureBucket(accountId, name).pipe(Effect.mapError(refused));

    const deployPath = join(dirname(built.path), "wrangler.deploy.json");

    yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      yield* fs.writeFileString(
        deployPath,
        JSON.stringify(Option.isSome(flags.env) ? built.raw : deployConfig(built.raw, name, image)),
      );
    }).pipe(
      Effect.provide(NodeServices.layer),
      Effect.mapError(() => failure("build", `Could not write ${deployPath}`, "pnpm build")),
    );

    if (image !== null) {
      yield* say(dim("Copying the sandbox image into this account's registry…"));
      yield* run(
        "sandbox image",
        process.execPath,
        ["--experimental-strip-types", "--no-warnings", join("deploy", "image.ts")],
        {
          cwd: root,
          secrets: { CLOUDFLARE_API_TOKEN: token },
          env: { CLOUDFLARE_ACCOUNT_ID: accountId },
        },
      );
    }

    yield* say(dim(`Deploying ${name}…`));
    yield* run("wrangler deploy", bin("wrangler"), ["deploy", "--config", deployPath], {
      cwd: root,
      secrets: { CLOUDFLARE_API_TOKEN: token },
      env: { CLOUDFLARE_ACCOUNT_ID: accountId },
    });

    yield* say(dim("Putting Access in front…"));

    const aud = yield* ensureAccess(accountId, name, email).pipe(Effect.mapError(refused));

    const team = yield* teamDomain(url, aud).pipe(Effect.mapError(refused));

    yield* putSecrets(accountId, name, [
      ["ACCESS_TEAM_DOMAIN", team],
      ["ACCESS_AUD", aud],
      ["ACCESS_EMAILS", email],
    ]).pipe(Effect.mapError(refused));

    const sandbox = image === null ? "worker-shell" : "container";

    yield* writeConfig({ name, accountId, url, sandbox });

    return yield* output(
      { name, url, sandbox },
      [
        `${green("✓")} ${bold(name)} is up at ${url}, behind Access for ${email}.`,
        dim(
          sandbox === "container"
            ? "Sessions run in a container sandbox."
            : `Sessions run in worker-shell; add "${PERMISSIONS.containers}" to the token for a container.`,
        ),
        "",
        "Next:",
        `  cloudflared access login ${url}`,
        "  raiden login github",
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
  force: Flag.Boolean("force").pipe(Flag.withDefault(false)),
};

export const destroy = Command.make("destroy", destroyFlags, (flags) =>
  withCloudflare(() =>
    Effect.gen(function* () {
      const name = flags.name;

      yield* validName(name, "destroy");

      const config = yield* readConfig;

      const configured = config?.name === name;

      const accountId =
        configured && Option.isNone(flags.account)
          ? config.accountId
          : yield* pickAccount(flags.account);

      const current = yield* seen(accountId, name).pipe(Effect.mapError(refused));

      const blocked = refusal("destroy", name, current, { configured, force: flags.force });

      if (Option.isSome(blocked)) {
        return yield* failure("refused", blocked.value.message, blocked.value.hint, 2);
      }

      const mine = { apps: owned(current, name).ours, containers: current.containers };

      yield* say(
        [
          `${bold(`Remove ${name}`)}:`,
          ...(current.script === null ? [] : [`  Worker ${name}, with every session`]),
          ...(current.bucket ? [`  R2 bucket ${names(name).bucket}, with its files`] : []),
          ...mine.containers.map((id) => `  container application ${id}`),
          ...mine.apps.map((app) => `  Access app ${app.name}`),
        ].join("\n"),
      );

      if (interactive && !flags.force) {
        const typed = yield* ask(`Type ${name} to remove it: `);

        if (typed.trim() !== name) {
          return yield* failure(
            "cancelled",
            `That is not ${name}; nothing was removed`,
            `raiden destroy --name ${name}`,
            2,
          );
        }
      }

      yield* remove(accountId, name, mine, (text) => process.stderr.write(`${dim(text)}\n`)).pipe(
        Effect.mapError(refused),
      );

      const left = yield* leftovers(accountId, name, mine).pipe(Effect.mapError(refused));

      if (left.length > 0) {
        return yield* failure(
          "cloudflare",
          `Still there: ${left.join(", ")}`,
          `raiden destroy --name ${name}`,
          1,
        );
      }

      if (configured) {
        yield* removeConfig;
      }

      return yield* output(
        { name, removed: true },
        `${green("✓")} ${name} is gone: Worker, bucket and Access app.`,
      );
    }),
  ),
);
