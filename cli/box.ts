import { Effect, Option, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import { BoxExecResult, BoxStatus } from "../src/protocol/box.ts";
import { failure, served } from "./client.ts";
import { connect, output } from "./common.ts";

const HINT =
  "raiden box tty <box_id> | raiden box exec <box_id> <command> | raiden box status <box_id>";

const execResultOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxExecResult));

const statusOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxStatus));

const jsonOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const wsFrameOf = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.instanceOf(ArrayBuffer), Schema.instanceOf(Blob)]),
);

const isString = Schema.is(Schema.String);

const isArrayBuffer = Schema.is(Schema.instanceOf(ArrayBuffer));

const ttyUrl = (base: string, id: string) => {
  const url = new URL(`/api/boxes/${id}/tty`, base);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url.toString();
};

const runTty = (base: string, headers: Readonly<Record<string, string>>, id: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(ttyUrl(base, id), { headers: { ...headers } });

        const raw = process.stdin.isTTY === true;

        const cleanup = () => {
          process.stdin.off("data", onInput);

          if (raw) {
            process.stdin.setRawMode(false);
          }

          process.stdin.pause();
        };

        const onInput = (chunk: Buffer) => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(chunk);
          }
        };

        socket.addEventListener("open", () => {
          if (raw) {
            process.stdin.setRawMode(true);
          }

          process.stdin.resume();
          process.stdin.on("data", onInput);
        });

        socket.addEventListener("message", (event) => {
          const frame = wsFrameOf(event.data);

          if (Option.isNone(frame)) {
            return;
          }

          if (isString(frame.value)) {
            process.stdout.write(frame.value);
          } else if (isArrayBuffer(frame.value)) {
            process.stdout.write(new Uint8Array(frame.value));
          } else {
            void frame.value.arrayBuffer().then((buf) => {
              process.stdout.write(new Uint8Array(buf));
            });
          }
        });

        socket.addEventListener("close", () => {
          cleanup();
          resolve();
        });

        socket.addEventListener("error", () => {
          cleanup();
          reject(new Error(`Could not connect to Box ${id} /tty`));
        });
      }),
    catch: (error) =>
      failure("box_tty", error instanceof Error ? error.message : "Box TTY closed", HINT),
  });

export const box = Command.make(
  "box",
  {
    action: Argument.Literals("action", ["tty", "exec", "status"]),
    id: Argument.String("id"),
    command: Argument.String("command").pipe(Argument.optional),
  },
  ({ action, id, command }) =>
    Effect.gen(function* () {
      const { origin: from } = yield* connect;

      if (action === "tty") {
        yield* runTty(from.base, from.headers, id);

        return;
      }

      if (action === "status") {
        const response = yield* served(HINT, async () =>
          fetch(new URL(`/api/boxes/${id}/status`, from.base), { headers: { ...from.headers } }),
        );

        const text = yield* served(HINT, async () => response.text());

        if (!response.ok) {
          return yield* failure("box_status", text || `HTTP ${response.status}`, HINT);
        }

        const parsed = statusOf(text);

        const raw = jsonOf(text);

        if (Option.isNone(parsed) || Option.isNone(raw)) {
          return yield* failure("box_status", "Unexpected status response from Box.", HINT);
        }

        return yield* output(raw.value, JSON.stringify(parsed.value, null, 2));
      }

      const cmd = Option.getOrUndefined(command);

      if (cmd === undefined || cmd.trim() === "") {
        return yield* failure("missing_command", "Provide a command to run.", HINT, 2);
      }

      const response = yield* served(HINT, async () =>
        fetch(new URL(`/api/boxes/${id}/exec`, from.base), {
          method: "POST",
          headers: { ...from.headers, "content-type": "application/json" },
          body: JSON.stringify({ command: cmd }),
        }),
      );

      const text = yield* served(HINT, async () => response.text());

      if (!response.ok) {
        return yield* failure("box_exec", text || `HTTP ${response.status}`, HINT);
      }

      const parsed = execResultOf(text);

      if (Option.isNone(parsed)) {
        return yield* failure("box_exec", "Unexpected response from Box.", HINT);
      }

      if (parsed.value.exit !== 0) {
        process.exitCode = parsed.value.exit;
      }

      return yield* output(parsed.value, parsed.value.output);
    }),
);
