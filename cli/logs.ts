import { NodeServices } from "@effect/platform-node";
import { Effect, Option, Predicate, Schema, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import type { Endpoint } from "../src/protocol/client.ts";
import { sessionDebug } from "../src/protocol/client.ts";
import type { SessionDebug } from "../src/protocol/session.ts";
import { capture, child, failure, served } from "./client.ts";
import { readConfig } from "./config.ts";
import { bold, connect, dim, green, json, output, red, say } from "./common.ts";

const TailLog = Schema.Struct({
  level: Schema.optional(Schema.String),
  message: Schema.optional(Schema.Array(Schema.MutableJson)),
  timestamp: Schema.optional(Schema.Number),
});

const TailException = Schema.Struct({
  name: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  timestamp: Schema.optional(Schema.Number),
});

const TailEntry = Schema.Struct({
  outcome: Schema.String,
  eventTimestamp: Schema.optional(Schema.Number),
  entrypoint: Schema.optional(Schema.NullOr(Schema.String)),
  scriptVersion: Schema.optional(Schema.Struct({ id: Schema.String })),
  logs: Schema.optional(Schema.Array(TailLog)),
  exceptions: Schema.optional(Schema.Array(TailException)),
  event: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        request: Schema.optional(
          Schema.Struct({
            url: Schema.String,
            method: Schema.optional(Schema.String),
          }),
        ),
        response: Schema.optional(Schema.Struct({ status: Schema.Number })),
        scheduledTime: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
        cron: Schema.optional(Schema.String),
      }),
    ),
  ),
});

type TailEntry = typeof TailEntry.Type;

const tailEntryOf = Schema.decodeUnknownOption(Schema.fromJsonString(TailEntry));

const keychainToken = capture(
  child("security", ["find-generic-password", "-s", "scotty-cloudflare", "-w"]),
).pipe(
  Effect.map((result) =>
    result.ok && result.stdout.trim() !== "" ? result.stdout.trim() : undefined,
  ),
  Effect.orElseSucceed(() => undefined),
);

const isErrorEntry = (entry: TailEntry) =>
  entry.outcome !== "ok" ||
  (entry.exceptions?.length ?? 0) > 0 ||
  (entry.event?.response?.status ?? 200) >= 400;

const matchesSession = (raw: string, session: string) => raw.includes(session);

const formatTime = (ms: number | undefined) => {
  const date = new Date(ms ?? Date.now());

  return date.toISOString().slice(11, 23);
};

const formatTailEntry = (entry: TailEntry) => {
  const time = dim(formatTime(entry.eventTimestamp));

  const ok = !isErrorEntry(entry);

  const badge = ok ? green(entry.outcome) : red(entry.outcome);

  const req = entry.event?.request;

  const status = entry.event?.response?.status;

  const path =
    req === undefined
      ? entry.event?.scheduledTime !== undefined
        ? `alarm (${entry.entrypoint ?? "DO"})`
        : (entry.entrypoint ?? "event")
      : `${req.method ?? "GET"} ${URL.canParse(req.url) ? `${new URL(req.url).pathname}${new URL(req.url).search}` : req.url}${status === undefined ? "" : ` ${status}`}`;

  const lines = [`${time} ${badge} ${path}`];

  for (const log of entry.logs ?? []) {
    const level = log.level ?? "log";

    const text = (log.message ?? [])
      .map((part) => (Predicate.isString(part) ? part : JSON.stringify(part)))
      .join(" ");

    lines.push(`  ${dim(level)} ${text}`);
  }

  for (const ex of entry.exceptions ?? []) {
    lines.push(`  ${red(ex.name ?? "Error")}: ${ex.message ?? ""}`);
  }

  return lines.join("\n");
};

const extractObjects = (
  state: { current: string; depth: number; quoted: boolean; escaped: boolean },
  chunk: string,
  onObject: (raw: string) => void,
) => {
  for (const char of chunk) {
    if (state.depth > 0) {
      state.current += char;
    }

    if (state.quoted) {
      state.quoted = state.escaped || char !== '"';
      state.escaped = !state.escaped && char === "\\";
      continue;
    }

    if (char === '"' && state.depth > 0) {
      state.quoted = true;
    } else if (char === "{") {
      state.current = state.depth === 0 ? "{" : state.current;
      state.depth += 1;
    } else if (char === "}" && state.depth > 0) {
      state.depth -= 1;

      if (state.depth === 0) {
        onObject(state.current);
        state.current = "";
      }
    }
  }
};

export const logs = Command.make(
  "logs",
  {
    worker: Flag.String("worker").pipe(Flag.optional),
    session: Flag.String("session").pipe(Flag.optional),
    errors: Flag.Boolean("errors").pipe(Flag.withDefault(false)),
    raw: Flag.Boolean("raw").pipe(Flag.withDefault(false)),
  },
  ({ worker, session, errors, raw }) =>
    Effect.gen(function* () {
      const config = yield* Effect.orElseSucceed(readConfig, () => undefined);

      const name = Option.getOrElse(worker, () => config?.name ?? "raiden-dev");

      const sessionFilter = Option.getOrUndefined(session);

      const token = process.env["CLOUDFLARE_API_TOKEN"] ?? (yield* keychainToken);

      const env: Record<string, string> = {};

      if (token !== undefined) {
        env["CLOUDFLARE_API_TOKEN"] = token;
      }

      if (config?.accountId !== undefined && process.env["CLOUDFLARE_ACCOUNT_ID"] === undefined) {
        env["CLOUDFLARE_ACCOUNT_ID"] = config.accountId;
      }

      const rawMode = raw || json;

      if (!rawMode) {
        yield* say(
          `${bold(`Tailing ${name}`)}${sessionFilter === undefined ? "" : dim(` · session=${sessionFilter}`)}${errors ? dim(" · errors only") : ""}${dim(" · Ctrl-C to stop")}`,
        );
      }

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const spawned = yield* spawner.spawn(
        child("pnpm", ["exec", "wrangler", "tail", name, "--format", "json"], { env }),
      );

      const parser = { current: "", depth: 0, quoted: false, escaped: false };

      const handleObject = (objectText: string) => {
        if (sessionFilter !== undefined && !matchesSession(objectText, sessionFilter)) {
          return;
        }

        const decoded = tailEntryOf(objectText);

        if (Option.isNone(decoded)) {
          return;
        }

        if (errors && !isErrorEntry(decoded.value)) {
          return;
        }

        process.stdout.write(rawMode ? `${objectText}\n` : `${formatTailEntry(decoded.value)}\n`);
      };

      const stderrRef = { text: "" };

      const [, , code] = yield* Effect.all(
        [
          spawned.stdout.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                extractObjects(parser, chunk, handleObject);
              }),
            ),
          ),
          spawned.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                stderrRef.text += chunk;
              }),
            ),
          ),
          spawned.exitCode,
        ],
        { concurrency: "unbounded" },
      );

      if (code !== 0) {
        return yield* failure(
          "tail_failed",
          stderrRef.text.trim() || `wrangler tail ${name} exited with code ${code}`,
          "Check CLOUDFLARE_API_TOKEN or run wrangler login",
        );
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const formatDebug = (info: SessionDebug) => {
  const lines = [
    `${bold(info.session)}  phase=${bold(info.phase._tag)}  ui=${bold(info.ui._tag)}  rev=${info.rev}${info.parent === null ? "" : `  parent=${info.parent}`}`,
    `sandbox: ${info.sandbox.running ? green("awake") : dim("asleep")} · servers=${info.sandbox.servers.length}`,
  ];

  for (const server of info.sandbox.servers) {
    lines.push(`  :${server.port} [${server.state}] ${server.command}`);

    for (const tailLine of server.tail.slice(-5)) {
      lines.push(`    ${dim(tailLine)}`);
    }
  }

  lines.push("", bold(`Events (${info.events.length}):`));

  for (const event of info.events) {
    lines.push(
      `  #${String(event.seq).padStart(3, "0")} ${dim(formatTime(event.at))} ${dim(event.src.padEnd(6))} ${event.kind}${event.op === null ? "" : dim(` (${event.op})`)}`,
    );
  }

  return lines.join("\n");
};

export const debug = Command.make(
  "debug",
  {
    session: Argument.String("session"),
    local: Flag.String("local").pipe(Flag.optional),
  },
  ({ session, local }) =>
    Effect.gen(function* () {
      const localUrl = Option.getOrUndefined(local);

      const endpoint: Endpoint =
        localUrl !== undefined
          ? { base: new URL(localUrl).origin, headers: {}, session }
          : { ...(yield* connect).origin, session };

      const info = yield* served("raiden doctor", async () => sessionDebug(endpoint));

      yield* output(
        {
          session: info.session,
          parent: info.parent,
          rev: info.rev,
          ui: info.ui._tag,
          phase: info.phase._tag,
          sandbox: {
            running: info.sandbox.running,
            servers: info.sandbox.servers.map((server) => ({
              port: server.port,
              command: server.command,
              state: server.state,
              tail: [...server.tail],
            })),
          },
          events: info.events.map((event) => ({
            seq: event.seq,
            at: event.at,
            src: event.src,
            kind: event.kind,
            op: event.op,
          })),
        },
        formatDebug(info),
      );
    }),
);
