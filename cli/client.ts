import { NodeServices } from "@effect/platform-node";
import { Effect, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Origin } from "../src/protocol/client.ts";

export class CliFailure extends Schema.TaggedError<CliFailure>()("CliFailure", {
  code: Schema.String,
  message: Schema.String,
  hint: Schema.String,
  exit: Schema.Number,
}) {}

export const failure = (code: string, message: string, hint: string, exit = 1) =>
  new CliFailure({ code, message, hint, exit });

export type Secrets = Readonly<Record<string, Redacted.Redacted<string>>>;

export const scrub = (text: string, secrets: Secrets) =>
  Object.values(secrets).reduce(
    (clean, secret) => clean.replaceAll(Redacted.value(secret), "<redacted>"),
    text,
  );

export type Launch = {
  readonly secrets?: Secrets;
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
};

export const child = (command: string, args: ReadonlyArray<string>, launch: Launch = {}) =>
  ChildProcess.make(command, args, {
    cwd: launch.cwd,
    env: { ...launch.env, ...launch.secrets },
    extendEnv: true,
    stdin: "ignore",
  });

export const capture = (command: ChildProcess.StandardCommand, secrets: Secrets = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const spawned = yield* spawner.spawn(command);

    const [stdout, stderr, code] = yield* Effect.all(
      [
        spawned.stdout.pipe(Stream.decodeText(), Stream.mkString),
        spawned.stderr.pipe(Stream.decodeText(), Stream.mkString),
        spawned.exitCode,
      ],
      { concurrency: "unbounded" },
    );

    return { ok: code === 0, stdout, stderr: scrub(stderr, secrets).trim() };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

export const access = (url: string) =>
  capture(child("cloudflared", ["access", "token", `-app=${url}`])).pipe(
    Effect.timeout("15 seconds"),
    Effect.mapError(() =>
      failure(
        "access",
        "cloudflared is not installed or did not answer",
        "brew install cloudflared",
        3,
      ),
    ),
    Effect.flatMap((result) => {
      const token = result.stdout.trim();

      return result.ok && token !== ""
        ? Effect.succeed(Redacted.make(token))
        : Effect.fail(
            failure("access", `Not signed in to ${url}`, `cloudflared access login ${url}`, 3),
          );
    }),
  );

export const origin = (url: string, token: Redacted.Redacted<string>) =>
  ({ base: url, headers: { "cf-access-token": Redacted.value(token) } }) satisfies Origin;

export const served = <A>(hint: string, call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (error) =>
      failure(
        "request_failed",
        error instanceof Error ? error.message : "The Worker did not answer",
        hint,
      ),
  });
