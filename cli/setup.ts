import { Effect, Exit, Option, Predicate, Redacted, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { accessLogin } from "../deploy/plan.ts";
import { Login, nameOf, OFFER, unlocked } from "../src/providers/contract.ts";
import {
  beginChatgpt,
  listRepos,
  listSessions,
  modelsStatus,
  storeGithubToken,
} from "../src/protocol/client.ts";
import type { Origin } from "../src/protocol/client.ts";
import { capture, child, failure, served } from "./client.ts";
import { readConfig } from "./config.ts";
import {
  address,
  bold,
  connect,
  connectTo,
  developmentServer,
  dim,
  green,
  launch,
  output,
  readStdin,
  red,
  say,
} from "./common.ts";

type Check = {
  readonly name: string;
  readonly status: "ok" | "fail" | "skip";
  readonly detail: string;
  readonly fix?: string;
};

const Health = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.Literal("raiden"),
    version: Schema.Struct({ id: Schema.String, timestamp: Schema.String }),
  }),
);

type Trouble = { readonly status: number; readonly message: string };

const attempt = <A>(call: () => Promise<A>) =>
  Effect.exit(
    Effect.tryPromise({
      try: call,
      catch: (error) =>
        ({
          status:
            Predicate.hasProperty(error, "status") && Predicate.isNumber(error.status)
              ? error.status
              : 0,
          message: error instanceof Error ? error.message : "no answer",
        }) satisfies Trouble,
    }),
  );

const reason = <A>(exit: Exit.Exit<A, Trouble>) =>
  Option.getOrElse(Exit.findErrorOption(exit), () => ({ status: 0, message: "no answer" }));

const guarded = async (url: string) => {
  const response = await fetch(`${url}/api/health`, { redirect: "manual" });

  return Option.isSome(accessLogin(response.headers.get("location")));
};

const health = async (from: Origin) => {
  const response = await fetch(`${from.base}/api/health`, { headers: from.headers });

  return Schema.decodeUnknownSync(Health)(await response.text());
};

const checks = Effect.gen(function* () {
  const found = yield* Effect.exit(address);

  if (Exit.isFailure(found)) {
    return [
      {
        name: "Setup",
        status: "fail",
        detail: Option.getOrUndefined(Exit.findErrorOption(found))?.message ?? "no address",
        fix: "Check RAIDEN_URL or run raiden init --name <name>",
      },
    ] satisfies ReadonlyArray<Check>;
  }

  const url = found.value;

  const result: Array<Check> = [];

  const local = developmentServer(new URL(url));

  if (local) {
    result.push({ name: "Access", status: "skip", detail: "Local development server" });
  } else {
    const fenced = yield* attempt(async () => guarded(url));

    result.push(
      Exit.isSuccess(fenced) && fenced.value
        ? { name: "Access", status: "ok", detail: `${url} answers only through Access` }
        : {
            name: "Access",
            status: "fail",
            detail: `${url} is not behind Access`,
            fix: "raiden init --name <name>",
          },
    );
  }

  const server = yield* Effect.exit(connectTo(url));

  if (Exit.isFailure(server)) {
    return [
      ...result,
      {
        name: "Sign-in",
        status: "fail",
        detail: "cloudflared has no token",
        fix: `cloudflared access login ${url}`,
      } satisfies Check,
    ];
  }

  if (!local) {
    result.push({ name: "Sign-in", status: "ok", detail: "cloudflared holds a token" });

    const config = yield* Effect.orElseSucceed(readConfig, () => undefined);

    if (config?.sandbox !== undefined) {
      result.push(
        config.sandbox === "container"
          ? { name: "Sandbox", status: "ok", detail: "container (exec, serve and preview tools)" }
          : {
              name: "Sandbox",
              status: "skip",
              detail:
                "off, so no session can start: init found no Containers on this account or token",
              fix: 'add "Containers: Edit" to the token, then raiden init again',
            },
        config.zone === undefined
          ? {
              name: "Previews",
              status: "skip",
              detail: "off: workers.dev only, and previews need a zone",
              fix: `raiden init --name ${config.name} --zone <your zone>`,
            }
          : {
              name: "Previews",
              status: "ok",
              detail: `on: *-${config.name}-preview.${config.zone}`,
            },
      );
    }
  }

  const from = server.value;

  const [worker, home, repos, models] = yield* Effect.all(
    [
      attempt(async () => health(from)),
      attempt(async () => listSessions(from)),
      attempt(async () => listRepos(from, 1)),
      attempt(async () => modelsStatus(from)),
    ],
    { concurrency: "unbounded" },
  );

  result.push(
    Exit.isSuccess(worker)
      ? {
          name: "Worker",
          status: "ok",
          detail: `version ${worker.value.version.id.slice(0, 8)} · ${worker.value.version.timestamp}`,
        }
      : {
          name: "Worker",
          status: "fail",
          detail: "no version answer",
          fix: "raiden init --name <name>",
        },
    Exit.isSuccess(home)
      ? { name: "Home", status: "ok", detail: `${home.value.sessions.length} sessions` }
      : {
          name: "Home",
          status: "fail",
          detail: reason(home).message,
          fix: "raiden init --name <name>",
        },
  );

  const github = Exit.isSuccess(repos) ? null : reason(repos);

  result.push(
    github === null
      ? { name: "GitHub", status: "ok", detail: "token valid; repositories listed" }
      : {
          name: "GitHub",
          status: "fail",
          detail: github.status === 409 ? "no token" : github.message,
          fix: "raiden login github",
        },
  );

  if (Exit.isFailure(models)) {
    result.push({
      name: "Models",
      status: "fail",
      detail: reason(models).message,
      fix: "raiden init --name <name>",
    });
  } else {
    const usable = OFFER.filter((entry) => unlocked(models.value, entry.provider)).map((entry) =>
      nameOf(entry.provider),
    );

    result.push(
      usable.length > 0
        ? { name: "Models", status: "ok", detail: `usable: ${usable.join(", ")}` }
        : { name: "Models", status: "fail", detail: "none usable", fix: "raiden login chatgpt" },
    );

    if (!Login.guards.active(models.value.chatgpt)) {
      result.push({
        name: "ChatGPT",
        status: "skip",
        detail: "not signed in (optional)",
        fix: "raiden login chatgpt",
      });
    }
  }

  return result;
});

const mark = { ok: green("✓"), fail: red("✗"), skip: dim("–") };

const checkLines = (result: ReadonlyArray<Check>) => {
  const width = Math.max(...result.map((check) => check.name.length));

  return result.map(
    (check) =>
      `${mark[check.status]} ${check.name.padEnd(width)}  ${check.detail}${check.fix === undefined ? "" : dim(`  → ${check.fix}`)}`,
  );
};

export const doctor = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    const result = yield* checks;

    const ok = result.every((check) => check.status !== "fail");

    yield* output(
      { ok, checks: result },
      [
        ...checkLines(result),
        "",
        ok
          ? `${green("Ready.")} Open raiden and start a chat.`
          : `Fix the ${red("✗")} items, then run raiden doctor again.`,
      ].join("\n"),
    );

    if (!ok) {
      process.exitCode = 3;
    }
  }),
);

const githubToken = (stdin: boolean) =>
  Effect.gen(function* () {
    const result = stdin
      ? { ok: true, stdout: yield* readStdin }
      : yield* capture(child("gh", ["auth", "token"])).pipe(
          Effect.mapError(() =>
            failure(
              "signin",
              "gh is not installed",
              "brew install gh, or pipe a token to --stdin",
              3,
            ),
          ),
        );

    const token = result.stdout.trim();

    return result.ok && token !== ""
      ? Redacted.make(token)
      : yield* failure(
          "signin",
          stdin ? "Nothing was piped to --stdin" : "gh is not signed in",
          stdin
            ? "gh auth token | raiden login github --stdin"
            : "gh auth login, then raiden login github",
          3,
        );
  });

const loginGithub = (stdin: boolean) =>
  Effect.gen(function* () {
    const token = yield* githubToken(stdin);

    const { origin: from } = yield* connect;

    const stored = yield* served("raiden doctor", async () =>
      storeGithubToken(from, Redacted.value(token)),
    );

    if (stored.github !== "active") {
      return yield* failure(
        "signin",
        "GitHub refused the token",
        "gh auth refresh, then raiden login github",
        3,
      );
    }

    return yield* output({ github: stored.github }, `${green("✓")} GitHub token saved`);
  });

const loginChatgpt = Effect.gen(function* () {
  const { origin: from } = yield* connect;

  const started = yield* served("raiden login chatgpt", async () => beginChatgpt(from));

  if (Login.guards.active(started.chatgpt)) {
    return yield* output({ chatgpt: "active" }, `${green("✓")} ChatGPT is already signed in`);
  }

  if (!Login.guards.pending(started.chatgpt)) {
    return yield* failure("signin", "ChatGPT sign-in did not start", "raiden login chatgpt", 3);
  }

  const pending = started.chatgpt;

  yield* say(`Enter this code at ${pending.url}\n\n    ${bold(pending.userCode)}\n`);

  if (process.stdout.isTTY) {
    yield* Effect.ignore(launch(pending.url));
  }

  while (Date.now() < pending.expiresAt) {
    yield* Effect.sleep("3 seconds");

    const now = yield* served("raiden login chatgpt", async () => modelsStatus(from));

    if (Login.guards.active(now.chatgpt)) {
      return yield* output({ chatgpt: "active" }, `${green("✓")} ChatGPT signed in`);
    }

    if (Login.guards.signed_out(now.chatgpt)) {
      return yield* failure(
        "signin",
        `ChatGPT sign-in failed: ${now.chatgpt.error ?? "refused"}`,
        "raiden login chatgpt",
        3,
      );
    }
  }

  return yield* failure("signin", "The code expired", "raiden login chatgpt", 3);
});

export const login = Command.make(
  "login",
  {
    account: Argument.Literals("account", ["github", "chatgpt"]),
    stdin: Flag.Boolean("stdin").pipe(Flag.withDefault(false)),
  },
  ({ account, stdin }) => (account === "github" ? loginGithub(stdin) : loginChatgpt),
);
