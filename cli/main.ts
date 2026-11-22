#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Predicate } from "effect";
import { CliError, Command } from "effect/cli";
import { failure } from "./client.ts";
import type { CliFailure } from "./client.ts";
import { bold, dim, json, red } from "./common.ts";
import { destroy, init } from "./init.ts";
import { doctor, login } from "./setup.ts";

const overview = `${bold("raiden")} — your own coding agent on your Cloudflare account

  init --name <name>        Deploy raiden: Worker, R2 bucket, Access app for your email
                            (--email, --account, --dry-run; --env <wrangler env>)
  login github              Save a GitHub token: gh auth token | raiden login github
  login chatgpt             Sign in to ChatGPT with a device code
  doctor                    Check Access, the Worker, Home, GitHub and models
  destroy --name <name>     Remove exactly what init made

  --json                    JSON output (the default when piped)`;

const help = new Map([
  [
    "init",
    `Usage: raiden init --name <name> [--email you@example.com] [--account <id>] [--dry-run]
Builds raiden, then creates or updates the R2 bucket <name>-files, the Worker <name> on
workers.dev, and an Access app <name> that admits only your email (default: git config user.email).
The Cloudflare token comes from CLOUDFLARE_API_TOKEN, else from wrangler login.
--dry-run prints what it would create and changes nothing. Running it again updates in place.
--env <name> deploys a wrangler.jsonc environment as written (the maintainer's path).`,
  ],
  [
    "login",
    `Usage: raiden login github|chatgpt
github    Saves the token piped on stdin, else the one from \`gh auth token\`.
chatgpt   Prints a device code, opens the page, and waits until you enter it.`,
  ],
  [
    "doctor",
    `Usage: raiden doctor
Checks each part of the setup and prints the fix for each problem. Exits 3 when one fails.`,
  ],
  [
    "destroy",
    `Usage: raiden destroy --name <name> [--account <id>]
Removes the Access app, the Worker with every session, and the bucket with its files.`,
  ],
]);

const root = Command.make("raiden").pipe(Command.withSubcommands([init, login, doctor, destroy]));

const report = (error: CliFailure) =>
  Effect.sync(() => {
    process.exitCode = error.exit;
  }).pipe(
    Effect.andThen(
      json
        ? Console.log(
            JSON.stringify({
              error: { code: error.code, message: error.message, hint: error.hint },
            }),
          )
        : Console.error(`${red("✗")} ${error.message}\n  ${dim(`→ ${error.hint}`)}`),
    ),
  );

const args = process.argv.slice(2).filter((arg) => arg !== "--json");

const name = args.find((arg) => !arg.startsWith("-"));

const program =
  args.length === 0 || args.includes("--help") || args.includes("-h")
    ? Console.log(name !== undefined && help.has(name) ? (help.get(name) ?? overview) : overview)
    : name === undefined || !help.has(name)
      ? report(failure("usage", `Unknown command: ${name ?? args.join(" ")}`, "raiden --help", 2))
      : Command.runWith(root, { version: "0.0.0", renderErrors: false })(args).pipe(
          Effect.mapError((error) =>
            Predicate.isTagged(error, "CliFailure")
              ? error
              : CliError.isCliError(error)
                ? failure(
                    "usage",
                    Predicate.isTagged(error, "ShowHelp")
                      ? error.errors.map((inner) => inner.message).join("; ") || "Missing input"
                      : error.message,
                    `raiden ${name} --help`,
                    2,
                  )
                : failure("failed", "Command failed", "raiden doctor"),
          ),
          Effect.catchTag("CliFailure", report),
        );

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)), {
  disableErrorReporting: true,
});
