import type { Workspace } from "@cloudflare/computer";
import { Option, Result } from "effect";
import { Base64, Hex } from "effect/encoding";
import { CHUNK_BYTES, Down, kept, Relay, relative, relayOf } from "../runner/contract.ts";
import type { ExecFrame, FileEntry, FilePart } from "../runner/contract.ts";
import type { Box, RunEvent } from "./exec.ts";
import { ROOT, UNKEPT } from "./root.ts";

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

const EXCLUDE = [".git", ...UNKEPT].flatMap((name) => [name, `**/${name}`]);

const bytesOf = async (workspace: Workspace, path: string) =>
  new Uint8Array(await new Response(await workspace.fs.readFile(path)).arrayBuffer());

const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  Hex.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

const joined = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));

  let at = 0;

  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }

  return out;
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
  workspace: Workspace,
  session: string,
  name: string,
  link: RunnerLink,
) => {
  const hashes = new Map<
    string,
    { readonly size: number; readonly mtime: number; readonly hash: string }
  >();

  const records = new Map<string, Flight>();

  const manifest = async () => {
    const found = await workspace.fs.find(ROOT, undefined, { exclude: EXCLUDE });

    const entries: Array<FileEntry> = [];

    for (const entry of found) {
      const path = entry.path.slice(ROOT.length + 1);

      if (
        entry.type === "file" &&
        entry.path.startsWith(`${ROOT}/`) &&
        relative(path) &&
        kept(path)
      ) {
        const stat = await workspace.fs.lstat(entry.path);

        if (stat.isFile) {
          const cached = hashes.get(path);

          const hash =
            cached?.size === stat.size && cached.mtime === stat.mtime
              ? cached.hash
              : await digest(await bytesOf(workspace, entry.path));

          hashes.set(path, { size: stat.size, mtime: stat.mtime, hash });
          entries.push({ path, hash, mode: stat.mode & 0o777 });
        }
      }
    }

    return entries;
  };

  const supply = async (id: string, paths: ReadonlyArray<string>, listed: ReadonlySet<string>) => {
    const parts: Array<FilePart> = [];

    for (const path of paths.filter((each) => listed.has(each))) {
      const stat = await workspace.fs.stat(`${ROOT}/${path}`);

      const bytes = await bytesOf(workspace, `${ROOT}/${path}`);

      const mode = stat.mode & 0o777;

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
    listed: ReadonlySet<string>,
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

  const land = async (record: Flight, ending: Extract<Ending, { readonly kind: "exit" }>) => {
    const changed = ending.changed.filter((path) => relative(path) && kept(path));

    const deleted = ending.deleted.filter((path) => relative(path) && kept(path));

    const missing = changed.filter((path) => record.incoming.get(path)?.done !== true);

    if (record.bad || missing.length > 0) {
      return Option.none();
    }

    for (const path of changed) {
      const incoming = record.incoming.get(path);

      if (incoming !== undefined) {
        const target = `${ROOT}/${path}`;

        await workspace.fs.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
        await workspace.fs.writeFile(target, joined(incoming.chunks), { mode: incoming.mode });
      }
    }

    for (const path of deleted) {
      await workspace.fs.rm(`${ROOT}/${path}`, { force: true });
      hashes.delete(path);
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

      const listed = new Set(entries.map((entry) => entry.path));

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
    pull: async (signal) => {
      const done = [...records.values()];

      let count = 0;

      for (const record of done) {
        const aborted = Promise.withResolvers<Ending>();

        signal.addEventListener(
          "abort",
          () => aborted.resolve({ kind: "lost", reason: "settling timed out" }),
          { once: true },
        );

        const ending = await Promise.race([record.ended.promise, aborted.promise]);

        records.delete(record.id);

        if (ending.kind === "lost") {
          throw new Error(ending.reason);
        }

        if (ending.kind === "exit") {
          const landed = await land(record, ending);

          if (Option.isNone(landed)) {
            throw new Error("the runner's changed files did not all arrive");
          }

          count += landed.value;
        }
      }

      return count;
    },
    destroy: async () => {
      for (const record of records.values()) {
        record.ended.resolve({ kind: "lost", reason: "the runner box was reset" });
      }

      records.clear();
    },
    fetchPort: async () =>
      Response.json({ error: "Runner sessions have no previews." }, { status: 404 }),
  } satisfies Box;

  return box;
};
