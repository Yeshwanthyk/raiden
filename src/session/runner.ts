import { Option, Result } from "effect";
import { Base64 } from "effect/encoding";
import { CHUNK_BYTES, Down, kept, Relay, relative, relayOf } from "../runner/contract.ts";
import type { ExecFrame, FileEntry, FilePart } from "../runner/contract.ts";
import { joined } from "./checkout.ts";
import type { Box, RunEvent } from "./exec.ts";
import type { Edit, Files } from "./files.ts";
import { ROOT } from "./root.ts";

export type RunnerLink = {
  readonly exec: (frame: ExecFrame) => Promise<ReadableStream<Uint8Array> | null>;
  readonly send: (frame: Down) => Promise<boolean>;
};

type Incoming = { readonly mode: number; readonly chunks: Array<Uint8Array>; done: boolean };

type Ending =
  | {
      readonly kind: "exit";
      readonly changed: ReadonlyArray<string>;
      readonly deleted: ReadonlyArray<string>;
    }
  | { readonly kind: "refused" }
  | { readonly kind: "lost"; readonly reason: string };

type Flight = {
  readonly id: string;
  readonly incoming: Map<string, Incoming>;
  readonly ended: PromiseWithResolvers<Ending>;
  bad: boolean;
};

const lines = async function* (stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();

  let buffer = "";

  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });

    let end = buffer.indexOf("\n");

    while (end !== -1) {
      yield buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf("\n");
    }
  }

  if (buffer !== "") {
    yield buffer;
  }
};

const relativeCwd = (cwd: string) =>
  cwd === ROOT
    ? Option.some("")
    : cwd.startsWith(`${ROOT}/`)
      ? Option.some(cwd.slice(ROOT.length + 1)).pipe(Option.filter(relative))
      : Option.none();

export const runnerBox = (
  files: Pick<Files, "list" | "read" | "landRunner" | "discardRunner">,
  session: string,
  name: string,
  link: RunnerLink,
) => {
  const records = new Map<string, Flight>();

  let landing: Promise<Option.Option<number>> | undefined;

  const manifest = async () => {
    const found = await files.list();

    return found.filter(
      ({ path }) => relative(path) && kept(path),
    ) satisfies ReadonlyArray<FileEntry>;
  };

  const supply = async (
    id: string,
    paths: ReadonlyArray<string>,
    listed: ReadonlyMap<string, number>,
  ) => {
    const parts: Array<FilePart> = [];

    for (const path of paths) {
      const mode = listed.get(path);

      if (mode === undefined) {
        continue;
      }

      const bytes = await files.read(path);

      if (bytes.length === 0) {
        parts.push({ path, mode, data: "", done: true });
      }

      for (let at = 0; at < bytes.length; at += CHUNK_BYTES) {
        parts.push({
          path,
          mode,
          data: Base64.encode(bytes.subarray(at, at + CHUNK_BYTES)),
          done: at + CHUNK_BYTES >= bytes.length,
        });
      }
    }

    if (parts.length === 0) {
      await link.send(Down.cases.files.make({ id, files: [], last: true }));

      return;
    }

    for (const [index, part] of parts.entries()) {
      await link.send(
        Down.cases.files.make({ id, files: [part], last: index === parts.length - 1 }),
      );
    }
  };

  const take = (record: Flight, parts: ReadonlyArray<FilePart>) => {
    for (const part of parts) {
      const decoded = Base64.decode(part.data);

      const incoming = record.incoming.get(part.path) ?? {
        mode: part.mode,
        chunks: [],
        done: false,
      };

      if (Result.isFailure(decoded) || incoming.done) {
        record.bad = true;
      } else {
        incoming.chunks.push(decoded.success);
        incoming.done = part.done;
        record.incoming.set(part.path, incoming);
      }
    }
  };

  const follow = async function* (
    record: Flight,
    stream: ReadableStream<Uint8Array>,
    listed: ReadonlyMap<string, number>,
  ) {
    const events: Array<RunEvent> = [];

    for await (const line of lines(stream)) {
      const frame = relayOf(line);

      if (Option.isSome(frame) && frame.value.id === record.id) {
        await Relay.match(frame.value, {
          need: async (each) => supply(record.id, each.paths, listed),
          output: async (each) => {
            events.push({ name: each.stream, value: each.chunk });
          },
          changed: async (each) => {
            take(record, each.files);
          },
          exit: async (each) => {
            record.ended.resolve({ kind: "exit", changed: each.changed, deleted: each.deleted });
            events.push({ name: "exit", code: each.code });
          },
          refused: async (each) => {
            record.ended.resolve({ kind: "refused" });
            events.push({
              name: "stderr",
              value: `The runner ${name} refused the command: ${each.reason}`,
            });
          },
          lost: async (each) => {
            record.ended.resolve({ kind: "lost", reason: each.reason });
          },
        });
      }

      yield* events.splice(0);
    }

    record.ended.resolve({ kind: "lost", reason: "the runner stream ended without an exit" });
  };

  const land = async (
    record: Flight,
    ending: Extract<Ending, { readonly kind: "exit" }>,
    signal: AbortSignal,
  ) => {
    const changed = ending.changed.filter((path) => relative(path) && kept(path));

    const deleted = ending.deleted.filter((path) => relative(path) && kept(path));

    const missing = changed.filter((path) => record.incoming.get(path)?.done !== true);

    if (record.bad || missing.length > 0) {
      return Option.none();
    }

    const edits: Array<Edit> = deleted.map((path) => ({ kind: "gone", path }));

    for (const path of changed) {
      const incoming = record.incoming.get(path);

      if (incoming !== undefined) {
        edits.push({
          kind: "file",
          path,
          mode: incoming.mode,
          bytes: joined(incoming.chunks),
        });
      }
    }

    if (edits.length > 0) {
      await files.landRunner(record.id, edits, signal);
    }

    return Option.some(changed.length + deleted.length);
  };

  const box = {
    exec: async (command, options) => {
      const cwd = relativeCwd(options.cwd);

      if (Option.isNone(cwd)) {
        throw new Error(`The runner works only under ${ROOT}.`);
      }

      const id = options.id ?? crypto.randomUUID();

      const entries = await manifest();

      const record: Flight = {
        id,
        incoming: new Map(),
        ended: Promise.withResolvers<Ending>(),
        bad: false,
      };

      const stream = await link.exec(
        Down.cases.exec.make({
          id,
          session,
          command,
          cwd: cwd.value,
          timeoutMs: options.timeoutMs ?? 0,
          manifest: entries,
        }),
      );

      if (stream === null) {
        throw new Error(`The runner ${name} is offline.`);
      }

      records.set(id, record);

      const listed = new Map(entries.map(({ path, mode }) => [path, mode]));

      return {
        id,
        events: () => follow(record, stream, listed),
        kill: async () => {
          await link.send(Down.cases.kill.make({ id }));
        },
      };
    },
    kill: async (exec) => {
      await link.send(Down.cases.kill.make({ id: exec }));
    },
    installed: async () => true,
    push: async () => 0,
    pull: async (signal, exec) => {
      const record = exec === undefined ? undefined : records.get(exec);

      if (record === undefined) {
        throw new Error("The runner's command record is gone.");
      }

      records.delete(record.id);
      signal.throwIfAborted();

      const aborted = Promise.withResolvers<never>();

      const stop = () => aborted.reject(signal.reason);

      signal.addEventListener("abort", stop, { once: true });

      const ending = await Promise.race([record.ended.promise, aborted.promise]).finally(() =>
        signal.removeEventListener("abort", stop),
      );

      if (ending.kind !== "exit") {
        throw new Error(ending.kind === "lost" ? ending.reason : "The runner refused the command.");
      }

      signal.throwIfAborted();
      landing = land(record, ending, signal);

      const landed = await landing.finally(() => {
        landing = undefined;
      });

      if (Option.isNone(landed)) {
        throw new Error("the runner's changed files did not all arrive");
      }

      return landed.value;
    },
    destroy: async (exec) => {
      for (const record of records.values()) {
        record.ended.resolve({ kind: "lost", reason: "the runner box was reset" });
      }

      records.clear();
      await landing?.catch(() => undefined);

      if (exec !== undefined) {
        await files.discardRunner(exec);
      }
    },
    fetchPort: async () =>
      Response.json({ error: "Runner sessions have no previews." }, { status: 404 }),
  } satisfies Box;

  return box;
};
