import { Option, Schema } from "effect";
import { joined } from "../core/bytes.ts";
import type { Checkout } from "./checkout.ts";
import { ROOT } from "./root.ts";
import { bytesIn, finished, isScriptFailed, node } from "./sandbox.ts";

const Stat = {
  size: Schema.Number,
  mtime: Schema.Number,
  mode: Schema.Number,
  isFile: Schema.Boolean,
  isDirectory: Schema.Boolean,
  isSymbolicLink: Schema.Boolean,
};

const answerOf = <A>(answer: Schema.Codec<A, A>) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(answer));

const statOf = answerOf(Schema.Struct(Stat));

const foundOf = answerOf(
  Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.Literals(["file", "dir"]) })),
);

const matchesOf = answerOf(
  Schema.Array(
    Schema.Struct({
      path: Schema.String,
      line: Schema.Number,
      text: Schema.String,
      context: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ line: Schema.Number, text: Schema.String, isMatch: Schema.Boolean }),
        ),
      ),
    }),
  ),
);

const entriesOf = answerOf(Schema.Array(Schema.Struct({ name: Schema.String, ...Stat })));

const listOf = answerOf(
  Schema.Array(Schema.Struct({ path: Schema.String, mode: Schema.Number, hash: Schema.String })),
);

const faultOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String, message: Schema.String })),
);

export class FileFailed extends Error {
  readonly code: string;

  constructor(code: string, said: string) {
    super(said);
    this.code = code;
  }
}

export type Edit =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly mode: number;
      readonly bytes: Uint8Array;
    }
  | { readonly kind: "link"; readonly path: string; readonly target: string }
  | { readonly kind: "gone"; readonly path: string };

type Page = { readonly limit?: number; readonly offset?: number };

type Found = Page & { readonly exclude?: ReadonlyArray<string> };

type Grep = Found & {
  readonly regex?: boolean;
  readonly ignoreCase?: boolean;
  readonly context?: number;
  readonly include?: string;
};

const text = new TextEncoder();

const flag = (on: boolean | undefined) => (on === true ? "1" : "");

const count = (value: number | undefined) => String(value ?? "");

const copy = <A extends object>(items: ReadonlyArray<A>) => items.map((item) => ({ ...item }));

export const framesOf = function* (edits: Iterable<Edit>) {
  for (const edit of edits) {
    const path = encodeURIComponent(edit.path);

    if (edit.kind === "file") {
      yield text.encode(`file ${path} ${edit.mode} ${edit.bytes.length}\n`);
      yield edit.bytes;
    } else if (edit.kind === "link") {
      yield text.encode(`link ${path} ${encodeURIComponent(edit.target)}\n`);
    } else {
      yield text.encode(`gone ${path}\n`);
    }
  }
};

export const ENDED = text.encode("done\n");

const streamed = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      if (bytes.length > 0) {
        controller.enqueue(bytes);
      }

      controller.close();
    },
  });

export const openFiles = (checkout: Checkout) => {
  const op = async (args: ReadonlyArray<string>, stdin?: Uint8Array) => {
    await checkout.wake();

    try {
      return await finished(
        await node(checkout.sandbox, args, stdin === undefined ? {} : { stdin: streamed(stdin) }),
        bytesIn,
      );
    } catch (error) {
      const fault = isScriptFailed(error) ? faultOf(error.message) : Option.none();

      if (Option.isSome(fault)) {
        throw new FileFailed(fault.value.code, fault.value.message);
      }

      throw error;
    }
  };

  const answer = async (args: ReadonlyArray<string>) => new TextDecoder().decode(await op(args));

  const change = async (args: ReadonlyArray<string>, stdin?: Uint8Array) => {
    await checkout.wake();
    checkout.touch();

    try {
      await op(args, stdin);
    } finally {
      checkout.touch();
      checkout.saveSoon();
    }
  };

  const read = async (path: string, range: { byteOffset?: number; byteLength?: number } = {}) =>
    op(["read", path, count(range.byteOffset), count(range.byteLength)]);

  const fs = {
    stat: async (path: string) => statOf(await answer(["stat", path])),
    lstat: async (path: string) => statOf(await answer(["lstat", path])),
    readFile: async (path: string, range?: { byteOffset?: number; byteLength?: number }) =>
      streamed(await read(path, range)),
    writeFile: async (path: string, bytes: Uint8Array, options: { mode?: number } = {}) =>
      change(["write", path, String(bytes.length), count(options.mode)], bytes),
    mkdir: async (path: string, options: { recursive?: boolean } = {}) =>
      change(["mkdir", path, flag(options.recursive)]),
    rm: async (path: string, options: { recursive?: boolean; force?: boolean } = {}) =>
      change(["rm", path, flag(options.recursive), flag(options.force)]),
    find: async (directory: string, pattern = "", options: Found = {}) =>
      foundOf(
        await answer([
          "find",
          directory,
          pattern,
          count(options.offset),
          count(options.limit),
          ...(options.exclude ?? []),
        ]),
      ).map(({ path, type }) => ({ path: `${directory}/${path}`, type })),
    grep: async (query: string, path: string, options: Grep = {}) =>
      matchesOf(
        await answer([
          "grep",
          path,
          query,
          flag(options.regex),
          flag(options.ignoreCase),
          count(options.context),
          options.include ?? "",
          count(options.offset),
          count(options.limit),
          ...(options.exclude ?? []),
        ]),
      ).map(({ context, ...match }) => {
        const at = { ...match, path: match.path === "" ? path : `${path}/${match.path}` };

        return context === undefined ? at : { ...at, context: copy(context) };
      }),
    readdir: async (path: string, options: Page = {}) =>
      copy(entriesOf(await answer(["readdir", path, count(options.offset), count(options.limit)]))),
  };

  return {
    fs,
    list: async () => listOf(await answer(["list", ROOT])),
    read: async (path: string) => read(`${ROOT}/${path}`),
    land: async (edits: ReadonlyArray<Edit>) =>
      change(["apply", ROOT, ""], joined([...framesOf(edits), ENDED])),
    landRunner: async (exec: string, edits: ReadonlyArray<Edit>, signal: AbortSignal) =>
      checkout.land(
        exec,
        async () => {
          await op(["apply", ROOT, ""], joined([...framesOf(edits), ENDED]));
        },
        signal,
      ),
    discardRunner: checkout.discard,
  };
};

export type Files = ReturnType<typeof openFiles>;
