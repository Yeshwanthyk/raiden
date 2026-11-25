import { RpcTarget } from "cloudflare:workers";
import type { WorkerEntrypoint } from "cloudflare:workers";
import type { Workspace } from "@cloudflare/computer";
import { JsonSchema, Option, Result, Schema, SchemaRepresentation } from "effect";
import { sha256 } from "../home/runners.ts";
import { BoxCallName, BoxSqlBody } from "../protocol/box.ts";
import type { BoxCall, BoxCallBody, BoxCaller } from "../protocol/box.ts";
import { ROOT } from "../session/root.ts";

const API_FILE = `${ROOT}/api.js`;

export const MAX_API_BYTES = 256_000;

export const MAX_CALL_CHARS = 64_000;

const MAX_ERROR_CHARS = 4000;

const MAX_CALLS = 64;

const MAX_BATCH = 64;

const MAX_EVENTS = 16;

const MAX_EVENT_CHARS = 4000;

export const CALL_DEADLINE = 10_000;

const CPU_MS = 1000;

const SUB_REQUESTS = 200;

const HOST = `
import { WorkerEntrypoint } from "cloudflare:workers";
import * as api from "./api.js";

const calls = new Map(Object.entries(api.calls ?? {}));

const unwrap = (text) => {
  const answer = JSON.parse(text);

  if (!answer.ok) {
    throw new Error(answer.error);
  }

  return answer.result;
};

export default class extends WorkerEntrypoint {
  list() {
    return JSON.stringify(
      Array.from(calls, ([name, call]) => ({
        name,
        description: call?.description,
        input: call?.input,
        run: typeof call?.run,
      })),
    );
  }

  async run(name, input, caller, store) {
    const events = [];

    try {
      const result = await calls.get(name).run(JSON.parse(input), {
        caller: JSON.parse(caller),
        sql: async (sql, params = []) => unwrap(await store.sql(JSON.stringify({ sql, params }))),
        batch: async (statements) =>
          unwrap(
            await store.batch(
              JSON.stringify(statements.map(([sql, params = []]) => ({ sql, params }))),
            ),
          ),
        emit: (event, data) => {
          events.push({ event: String(event), data: JSON.stringify(data ?? null) ?? "null" });
        },
      });

      return JSON.stringify({ ok: true, output: JSON.stringify(result ?? null) ?? "null", events });
    } catch (error) {
      return JSON.stringify({ ok: false, error: String(error?.message ?? error) });
    }
  }
}
`;

const Listed = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      name: BoxCallName,
      description: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(300)),
      input: Schema.optional(Schema.Record(Schema.String, Schema.MutableJson)),
      run: Schema.Literal("function"),
    }),
  ).check(Schema.isMaxLength(MAX_CALLS)),
);

const Answer = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(true),
      output: Schema.String,
      events: Schema.Array(Schema.Struct({ event: Schema.String, data: Schema.String })),
    }),
    Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
  ]),
);

const listedOf = Schema.decodeUnknownResult(Listed);

const eventsOf = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      event: BoxCallName,
      data: Schema.String.check(Schema.isMaxLength(MAX_EVENT_CHARS)),
    }),
  ).check(Schema.isMaxLength(MAX_EVENTS)),
);

const answerOf = Schema.decodeUnknownOption(Answer);

const statementOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxSqlBody));

const statementsOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(BoxSqlBody).check(Schema.isMaxLength(MAX_BATCH))),
);

const NO_INPUT = { type: "object", properties: {}, additionalProperties: false };

const ANSWERED = "The call was already answered.";

const TOO_LONG = "The call took too long.";

type Queried =
  | {
      readonly ok: true;
      readonly result: {
        readonly rows: ReadonlyArray<Readonly<Record<string, Schema.MutableJson>>>;
      };
    }
  | { readonly ok: false; readonly error: string };

export type Store = {
  readonly query: (sql: string, params: ReadonlyArray<string | number | null>) => Queried;
  readonly atomic: <A>(work: () => A) => A;
};

type Host = WorkerEntrypoint & {
  readonly list: () => Promise<string>;
  readonly run: (name: string, input: string, caller: string, store: CallStore) => Promise<string>;
};

const refused = (error: string) => ({ ok: false, error }) as const;

class CallStore extends RpcTarget {
  #open: () => Option.Option<Store>;

  constructor(open: () => Option.Option<Store>) {
    super();
    this.#open = open;
  }

  sql(text: string) {
    const store = this.#open();

    if (Option.isNone(store)) {
      return JSON.stringify(refused(ANSWERED));
    }

    const statement = statementOf(text);

    if (Option.isNone(statement)) {
      return JSON.stringify(
        refused("sql takes a query and up to 64 string, number or null params."),
      );
    }

    const answer = store.value.query(statement.value.sql, statement.value.params ?? []);

    return JSON.stringify(answer.ok ? { ok: true, result: answer.result.rows } : answer);
  }

  batch(text: string) {
    const store = this.#open();

    if (Option.isNone(store)) {
      return JSON.stringify(refused(ANSWERED));
    }

    const { query, atomic } = store.value;

    const statements = statementsOf(text);

    if (Option.isNone(statements)) {
      return JSON.stringify(refused(`batch takes up to ${MAX_BATCH} [sql, params] pairs.`));
    }

    try {
      const result = atomic(() =>
        statements.value.map(({ sql, params }) => {
          const answer = query(sql, params ?? []);

          if (!answer.ok) {
            throw new Error(answer.error);
          }

          return answer.result.rows;
        }),
      );

      return JSON.stringify({ ok: true, result });
    } catch (error) {
      return JSON.stringify(refused(error instanceof Error ? error.message : String(error)));
    }
  }
}

const settled = async (work: Promise<string>) => {
  try {
    return { ok: true, text: await work } as const;
  } catch (error) {
    return refused(error instanceof Error ? error.message : String(error));
  }
};

const within = async (work: Promise<string>, deadline: number) => {
  const { promise: over, resolve } = Promise.withResolvers<ReturnType<typeof refused>>();

  const timer = setTimeout(() => resolve(refused(TOO_LONG)), deadline);

  const answer = await Promise.race([settled(work), over]);

  clearTimeout(timer);

  return answer;
};

export type Api = {
  readonly loader: WorkerLoader;
  readonly box: string;
  readonly source: string;
  readonly deadline: number;
};

const loaded = async ({ loader, box, source }: Api) => {
  const version = await sha256(`${HOST}${source}`);

  return loader
    .get(`${box}:${version}`, () => ({
      compatibilityDate: "2026-11-19",
      mainModule: "host.js",
      modules: { "host.js": HOST, "api.js": source },
      globalOutbound: null,
      limits: { cpuMs: CPU_MS, subRequests: SUB_REQUESTS },
    }))
    .getEntrypoint<Host>();
};

type Files = Pick<Workspace["fs"], "lstat" | "readFile">;

export const readApi = async (files: Files) => {
  const stat = await files.lstat(API_FILE).catch(() => undefined);

  if (stat === undefined) {
    return { ok: true, source: "" } as const;
  }

  if (!stat.isFile || stat.size > MAX_API_BYTES) {
    return refused(`${API_FILE} must be a plain file of at most ${MAX_API_BYTES} bytes.`);
  }

  return { ok: true, source: await files.readFile(API_FILE, "utf8") } as const;
};

const compiled = (input: BoxCall["input"]) =>
  Result.try({
    try: () =>
      Schema.decodeUnknownResult(
        Schema.make<Schema.Codec<unknown>>(
          SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(input), {
            patterns: "ignore",
            closeObjects: true,
          }).ast,
        ),
        { onExcessProperty: "error" },
      ),
    catch: (error) => (error instanceof Error ? error.message : String(error)),
  });

export const listCalls = async (api: Api) => {
  if (api.source === "") {
    return { ok: true, calls: [] } as const;
  }

  const host = await loaded(api);

  const answer = await within(host.list(), api.deadline);

  if (!answer.ok) {
    return refused(`api.js did not load: ${answer.error}`);
  }

  if (answer.text.length > MAX_CALL_CHARS) {
    return refused(`api.js describes its calls in more than ${MAX_CALL_CHARS} characters.`);
  }

  return Result.match(listedOf(answer.text), {
    onFailure: (failure) =>
      refused(
        `api.js must export calls: { name: { description, input, run } }, at most ${MAX_CALLS}. ${failure.message}`,
      ),
    onSuccess: (listed) =>
      ({
        ok: true,
        calls: listed.map(({ name, description, input }) => ({
          name,
          description,
          input: input ?? NO_INPUT,
        })) satisfies ReadonlyArray<BoxCall>,
      }) as const,
  });
};

const unknownCall = (name: string, calls: ReadonlyArray<BoxCall>) =>
  calls.length === 0
    ? "This Box has no calls: no /workspace/api.js exports any."
    : `No call named ${name}. Calls:\n${calls.map((call) => `${call.name} — ${call.description}`).join("\n")}`;

export const runCall = async (
  api: Api,
  calls: ReadonlyArray<BoxCall>,
  body: BoxCallBody,
  caller: BoxCaller,
  store: Store,
) => {
  const found = calls.find((call) => call.name === body.call);

  if (found === undefined) {
    return refused(unknownCall(body.call, calls));
  }

  const input = body.input ?? {};

  const text = JSON.stringify(input);

  if (text.length > MAX_CALL_CHARS) {
    return refused(`Input is at most ${MAX_CALL_CHARS} characters.`);
  }

  const schema = compiled(found.input);

  if (Result.isFailure(schema)) {
    return refused(`The input schema of ${found.name} is not supported: ${schema.failure}`);
  }

  const checked = schema.success(input);

  if (Result.isFailure(checked)) {
    return refused(
      `${checked.failure.message}\nInput of ${found.name}: ${JSON.stringify(found.input)}`,
    );
  }

  let open = Option.some(store);

  const host = await loaded(api);

  const answer = await within(
    host.run(found.name, text, JSON.stringify(caller), new CallStore(() => open)),
    api.deadline,
  );

  open = Option.none();

  if (!answer.ok) {
    return answer;
  }

  const said = Option.getOrElse(answerOf(answer.text), () =>
    refused("The call answered with something that is not JSON."),
  );

  if (!said.ok) {
    return refused(said.error.slice(0, MAX_ERROR_CHARS).toWellFormed());
  }

  if (said.output.length > MAX_CALL_CHARS) {
    return refused(`The call answered with more than ${MAX_CALL_CHARS} characters.`);
  }

  const events = eventsOf(said.events);

  return Option.isNone(events)
    ? refused(
        `emit takes an event name and up to ${MAX_EVENT_CHARS} characters of JSON, at most ${MAX_EVENTS} times a call.`,
      )
    : ({ ok: true, output: said.output, events: events.value } as const);
};
