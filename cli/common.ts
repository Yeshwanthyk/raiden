import { createInterface } from "node:readline/promises";
import { NodeServices } from "@effect/platform-node";
import { Effect, Stdio, Stream } from "effect";
import type { Schema } from "effect";
import { access, capture, child, failure, origin } from "./client.ts";
import { readConfig } from "./config.ts";

export const json = process.argv.includes("--json") || !process.stdout.isTTY;

export const interactive = !json && process.stdin.isTTY && process.stderr.isTTY;

const colour = !json && process.env["NO_COLOR"] === undefined;

const paint = (code: number) => (text: string) =>
  colour ? `\u001B[${code}m${text}\u001B[0m` : text;

export const green = paint(32);

export const red = paint(31);

export const dim = paint(2);

export const bold = paint(1);

export const output = (value: Schema.Json, text: string) =>
  Effect.sync(() => {
    process.stdout.write(`${json ? JSON.stringify(value) : text}\n`);
  });

export const say = (text: string) =>
  Effect.sync(() => {
    process.stderr.write(`${text}\n`);
  });

export const ask = (question: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => createInterface({ input: process.stdin, output: process.stderr })),
    (prompt) =>
      Effect.tryPromise({
        try: async () => prompt.question(question),
        catch: () => failure("cancelled", "No answer", "Run it again in a terminal", 2),
      }),
    (prompt) => Effect.sync(() => prompt.close()),
  );

export const developmentServer = (base: URL) =>
  base.protocol === "http:" && base.hostname === "127.0.0.1";

export const address = Effect.gen(function* () {
  const env = process.env["RAIDEN_URL"];

  if (env !== undefined && env !== "") {
    const base = URL.parse(env);

    if (base === null || (base.protocol !== "https:" && !developmentServer(base))) {
      return yield* failure(
        "setup",
        "Use HTTPS or the development server on 127.0.0.1.",
        "Check RAIDEN_URL.",
        2,
      );
    }

    return base.origin;
  }

  const config = yield* readConfig;

  if (config === undefined) {
    return yield* failure(
      "setup",
      "raiden is not set up on this machine",
      "raiden init --name <name>",
      3,
    );
  }

  return config.url;
});

export const connectTo = (url: string) =>
  developmentServer(new URL(url))
    ? Effect.succeed({ base: url, headers: {} })
    : Effect.map(access(url), (token) => origin(url, token));

export const connect = Effect.gen(function* () {
  const url = yield* address;

  return { url, origin: yield* connectTo(url) };
});

export const readStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;

  return yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);
}).pipe(Effect.provide(NodeServices.layer));

export const launch = (url: string) =>
  capture(child(process.platform === "darwin" ? "open" : "xdg-open", [url])).pipe(
    Effect.mapError(() => failure("open_failed", "Could not open a browser", `Open ${url}`)),
  );
