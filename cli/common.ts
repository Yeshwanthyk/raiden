import { NodeServices } from "@effect/platform-node";
import { Console, Effect, Stdio, Stream } from "effect";
import type { Schema } from "effect";
import { access, capture, child, failure, origin } from "./client.ts";
import { readConfig } from "./config.ts";

export const json = process.argv.includes("--json") || !process.stdout.isTTY;

const colour = !json && process.env["NO_COLOR"] === undefined;

const paint = (code: number) => (text: string) =>
  colour ? `\u001B[${code}m${text}\u001B[0m` : text;

export const green = paint(32);

export const red = paint(31);

export const yellow = paint(33);

export const dim = paint(2);

export const bold = paint(1);

export const output = (value: Schema.Json, text: string) =>
  Console.log(json ? JSON.stringify(value) : text);

export const say = (text: string) => Console.error(text);

export const address = Effect.gen(function* () {
  const env = process.env["RAIDEN_URL"];

  if (env !== undefined && env !== "") {
    return new URL(env).origin;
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

export const connect = Effect.gen(function* () {
  const url = yield* address;

  return { url, origin: origin(url, yield* access(url)) };
});

export const readStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;

  return yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);
}).pipe(Effect.provide(NodeServices.layer));

export const launch = (url: string) =>
  capture(child(process.platform === "darwin" ? "open" : "xdg-open", [url])).pipe(
    Effect.mapError(() => failure("open_failed", "Could not open a browser", `Open ${url}`)),
  );
