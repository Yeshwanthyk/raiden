#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Predicate } from "effect";
import { CliError, Command } from "effect/cli";
import { failure } from "./client.ts";
import type { CliFailure } from "./client.ts";
import { bold, dim, json, red } from "./common.ts";
import { destroy, init } from "./init.ts";
import { debug, logs } from "./logs.ts";
import { doctor, login } from "./setup.ts";
import { runner } from "./runner.ts";
import { skills } from "./skills.ts";

const overview = `${bold("raiden")} — your own coding agent on your Cloudflare account

  init --name <name>        Deploy raiden: Worker, R2 bucket, Access app for your email
                            (--email, --account, --dry-run, --force; --env <wrangler env>)
  login github              Save your gh token in raiden (--stdin reads a piped token)
  login chatgpt             Sign in to ChatGPT with a device code
  doctor                    Check Access, the Worker, Home, GitHub and models
  logs                      Tail live Cloudflare Worker and Durable Object logs
  debug <session>           Inspect a session's phase, sandbox, and SQLite event log
  skills sync               Pull the skills repo into raiden (--repo, --branch, --folder)
  runner pair <code>        Pair this machine as a runner (--name, --url)
  runner start              Connect a paired runner and run session commands here (--name)
  destroy --name <name>     Remove what init made (--force: not made from this machine)

  --json                    JSON output (the default when piped)`;

const help = new Map([
  [
    "init",
    `Usage: raiden init --name <name> [--email you@example.com] [--account <id>] [--dry-run] [--force]
Builds raiden, then creates or updates the R2 bucket <name>-files, the Worker <name> on
workers.dev, and an Access app <name> that admits only your email (default: git config user.email).
The Cloudflare token comes from CLOUDFLARE_API_TOKEN (wrangler login cannot manage Access).
--dry-run prints what it would create and changes nothing. Running it again updates in place.
It refuses an Access app <name> that guards anything else, and asks before deploying over a
Worker <name> that is not raiden; --force deploys over it without asking.
--env <env> --name <its Worker> deploys a wrangler.jsonc environment as written.`,
  ],
  [
    "login",
    `Usage: raiden login github [--stdin] | raiden login chatgpt
github    Saves the token from \`gh auth token\`; with --stdin, the token piped in.
chatgpt   Prints a device code, opens the page, and waits until you enter it.`,
  ],
  [
    "doctor",
    `Usage: raiden doctor
Checks each part of the setup and prints the fix for each problem. Exits 3 when one fails.`,
  ],
  [
    "logs",
    `Usage: raiden logs [--worker <name>] [--session <id>] [--errors] [--raw]
Streams live Cloudflare Worker and Durable Object logs via wrangler tail.
Defaults to the worker in ~/.config/raiden/config.json (or raiden-dev).`,
  ],
  [
    "debug",
    `Usage: raiden debug <session> [--local <url>]
Fetches GET /api/sessions/<session>/debug (dev/stage only) and prints the session's phase,
UI state, sandbox status, dev server tails, and SQLite event log.`,
  ],
  [
    "skills",
    `Usage: raiden skills sync [--repo <owner>/<name>] [--branch <branch>] [--folder <path>]
Pulls the branch head of the skills repo with your stored GitHub token and makes its skills
live in every chat. Flags you leave out keep the last synced value (first time:
Yeshwanthyk/agent-skills, main, skills/). A failed sync leaves the previous skills live.`,
  ],
  [
    "runner",
    `Usage: raiden runner pair <code> [--name <name>] [--url <url>] | raiden runner start [--name <name>]
pair    Trades a one-time code from Settings, Runners for a runner token, saved 0600 beside
        config.json. --name defaults to this host name; --url to the saved raiden.
start   Connects over a WebSocket, reconnects with backoff, and runs session commands in
        $RAIDEN_RUNNER_HOME (default ~/.local/state/raiden/runner). raiden keeps the files;
        this machine never sees GitHub or model tokens and never pushes.`,
  ],
  [
    "destroy",
    `Usage: raiden destroy --name <name> [--account <id>] [--force]
Removes the Access app guarding the Worker, the Worker with every session, and the bucket with
its files. In a terminal it asks you to type the name. It removes only a raiden this machine set
up; --force removes one set up elsewhere, or a same-named Worker that is not raiden.`,
  ],
]);

const root = Command.make("raiden").pipe(
  Command.withSubcommands([init, login, doctor, logs, debug, skills, runner, destroy]),
);

const report = (error: CliFailure) =>
  Effect.sync(() => {
    process.exitCode = error.exit;

    if (json) {
      process.stdout.write(
        `${JSON.stringify({ error: { code: error.code, message: error.message, hint: error.hint } })}\n`,
      );
    } else {
      process.stderr.write(`${red("✗")} ${error.message}\n  ${dim(`→ ${error.hint}`)}\n`);
    }
  });

const quiet = { ...console, log: () => undefined };

const args = process.argv.slice(2).filter((arg) => arg !== "--json");

const name = args.find((arg) => !arg.startsWith("-"));

const program =
  args.length === 0 || args.includes("--help") || args.includes("-h")
    ? Console.log(name !== undefined && help.has(name) ? (help.get(name) ?? overview) : overview)
    : name === undefined || !help.has(name)
      ? report(failure("usage", `Unknown command: ${name ?? args.join(" ")}`, "raiden --help", 2))
      : Command.runWith(root, { version: "0.0.0", renderErrors: false })(args).pipe(
          Effect.provideService(Console.Console, quiet),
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
          Effect.catchDefect((defect) =>
            report(
              failure(
                "failed",
                defect instanceof Error ? defect.message : "Command failed",
                "raiden doctor",
              ),
            ),
          ),
        );

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)), {
  disableErrorReporting: true,
});
