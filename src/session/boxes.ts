import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { OWNER } from "../home/object.ts";
import { BoxName, SqlParam } from "../protocol/box.ts";
import type {
  BoxExecResult,
  BoxFetchBody,
  BoxFetchResult,
  BoxRow,
  BoxServeBody,
  BoxServeResult,
  BoxSqlResult,
} from "../protocol/box.ts";

export type BoxesHost = {
  readonly list: () => Promise<ReadonlyArray<BoxRow>>;
  readonly create: (input: {
    readonly name: string;
    readonly description?: string | undefined;
    readonly setup?: string | undefined;
    readonly command?: string | undefined;
    readonly port?: number | undefined;
  }) => Promise<
    { readonly ok: true; readonly box: BoxRow } | { readonly ok: false; readonly reason: string }
  >;
  readonly exec: (
    ref: string,
    command: string,
    cwd?: string,
  ) => Promise<
    | { readonly ok: true; readonly result: BoxExecResult }
    | { readonly ok: false; readonly error: string }
  >;
  readonly serve: (ref: string, input: BoxServeBody) => Promise<BoxServeResult>;
  readonly fetch: (
    ref: string,
    input: BoxFetchBody,
  ) => Promise<
    | { readonly ok: true; readonly result: BoxFetchResult }
    | { readonly ok: false; readonly error: string }
  >;
  readonly sql: (
    ref: string,
    sql: string,
    params: ReadonlyArray<string | number | null>,
  ) => Promise<
    | { readonly ok: true; readonly result: BoxSqlResult }
    | { readonly ok: false; readonly error: string }
  >;
};

export const createBoxesHost = (
  repoOf: () => string | undefined,
  env: Pick<Env, "Home" | "Box">,
) => {
  const resolveBox = async (ref: string) => {
    const repo = repoOf();

    return repo === undefined ? null : env.Home.getByName(OWNER).boxByRef(repo, ref);
  };

  return {
    list: async () => {
      const repo = repoOf();

      return repo === undefined ? [] : env.Home.getByName(OWNER).boxesForRepo(repo);
    },
    create: async (input) => {
      const repo = repoOf();

      if (repo === undefined) {
        return { ok: false, reason: "Repository is not ready yet." } as const;
      }

      return env.Home.getByName(OWNER).createBox({
        repo,
        name: input.name,
        description: input.description,
        setup: input.setup,
        command: input.command,
        port: input.port,
      });
    },
    exec: async (ref: string, command: string, cwd?: string) => {
      const found = await resolveBox(ref);

      return found === null
        ? ({ ok: false, error: `Box ${ref} not found in this project.` } as const)
        : env.Box.getByName(found.id).exec(command, cwd);
    },
    serve: async (ref, input) => {
      const found = await resolveBox(ref);

      if (found === null) {
        return { ok: false, detail: `Box ${ref} not found in this project.` };
      }

      return env.Box.getByName(found.id).serve({
        command: input.command ?? found.command,
        port: input.port ?? found.port,
        setup: input.setup ?? found.setup,
        cwd: input.cwd,
        env: input.env,
      });
    },
    fetch: async (ref, input) => {
      const found = await resolveBox(ref);

      return found === null
        ? ({ ok: false, error: `Box ${ref} not found in this project.` } as const)
        : env.Box.getByName(found.id).callPort(input);
    },
    sql: async (ref, sql, params) => {
      const found = await resolveBox(ref);

      return found === null
        ? ({ ok: false, error: `Box ${ref} not found in this project.` } as const)
        : env.Box.getByName(found.id).querySql(sql, params);
    },
  } satisfies BoxesHost;
};

const say = (text: string) => ({ output: [{ type: "text" as const, text }], isError: false });

const fail = (text: string) => ({ output: [{ type: "text" as const, text }], isError: true });

const CreateArgs = Schema.Struct({
  name: BoxName,
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
  setup: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  command: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  port: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  ),
});

const ExecArgs = Schema.Struct({
  box: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  command: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(10_000)),
  cwd: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});

const ServeArgs = Schema.Struct({
  box: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  command: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  port: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  ),
  setup: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  cwd: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const FetchArgs = Schema.Struct({
  box: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  port: Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
  path: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(2000)),
  method: Schema.optional(Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"])),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optional(Schema.String.check(Schema.isMaxLength(256_000))),
});

const SqlArgs = Schema.Struct({
  box: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  sql: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(20_000)),
  params: Schema.optional(Schema.Array(SqlParam).check(Schema.isMaxLength(64))),
});

const createOf = Schema.decodeUnknownOption(CreateArgs);

const execOf = Schema.decodeUnknownOption(ExecArgs);

const serveOf = Schema.decodeUnknownOption(ServeArgs);

const fetchOf = Schema.decodeUnknownOption(FetchArgs);

const sqlOf = Schema.decodeUnknownOption(SqlArgs);

const formatBox = (box: BoxRow) =>
  `- ${box.name} (${box.id}) · port ${box.port}${box.description === "" ? "" : ` · ${box.description}`}${box.command === "" ? "" : ` · cmd: ${box.command}`}`;

export const createBoxesSection = (host: BoxesHost) =>
  ({
    key: "project_boxes",
    render: async () => {
      const boxes = await host.list().catch(() => []);

      if (boxes.length === 0) {
        return undefined;
      }

      return [
        "Project Boxes (shared persistent Durable Objects + Containers visible to all threads and Captains on this repo). Use box_sql, box_exec, box_serve, and box_fetch to build or tap into them:",
        ...boxes.map(formatBox),
      ].join("\n");
    },
  }) satisfies PromptSection;

export const createBoxTools = (host: BoxesHost) => {
  const listTool: ToolRegistration = {
    name: "box_list",
    description:
      "List all shared Boxes for this project (persistent Durable Objects with SQLite + Container + live preview URLs, shared across all threads and Captains on this repo).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    replay: "safe",
    execute: async () => {
      const boxes = await host.list();

      return boxes.length === 0
        ? say("No Boxes created for this project yet. Use box_create to create one.")
        : say(boxes.map(formatBox).join("\n"));
    },
  };

  const createTool: ToolRegistration = {
    name: "box_create",
    description:
      "Create a new named shared Box for this project (its own Durable Object with persistent SQLite, Container, and live preview URL). It immediately appears in the sidebar and to all threads and Captains on this repo.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Lowercase slug name (e.g. staging, board, tracker, api).",
        },
        description: {
          type: "string",
          description: "Short description of what this Box runs or stores.",
        },
        setup: { type: "string", description: "Optional setup command (e.g. pnpm install)." },
        command: { type: "string", description: "Optional default start command for box_serve." },
        port: { type: "number", description: "Default preview port (1024-65535, default 5173)." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    replay: "unsafe",
    execute: async (args) => {
      const parsed = createOf(args);

      if (Option.isNone(parsed)) {
        return fail("Provide a valid lowercase name (letters, digits, - or _).");
      }

      const created = await host.create(parsed.value);

      return created.ok
        ? say(`Created Box ${created.box.name} (${created.box.id}) on port ${created.box.port}.`)
        : fail(created.reason);
    },
  };

  const execTool: ToolRegistration = {
    name: "box_exec",
    description:
      "Run a shell command inside a project Box's persistent container (changes persist in that Box's workspace across all sessions).",
    parameters: {
      type: "object",
      properties: {
        box: { type: "string", description: "Box name or id." },
        command: { type: "string", description: "Shell command to run in the Box." },
        cwd: { type: "string", description: "Optional working directory (default /workspace)." },
      },
      required: ["box", "command"],
      additionalProperties: false,
    },
    replay: "unsafe",
    execute: async (args) => {
      const parsed = execOf(args);

      if (Option.isNone(parsed)) {
        return fail("Provide box and command.");
      }

      const res = await host.exec(parsed.value.box, parsed.value.command, parsed.value.cwd);

      return res.ok
        ? {
            output: [
              { type: "text" as const, text: `${res.result.output}\n[exit ${res.result.exit}]` },
            ],
            isError: res.result.exit !== 0,
          }
        : fail(res.error);
    },
  };

  const serveTool: ToolRegistration = {
    name: "box_serve",
    description:
      "Start or restart a long-running server inside a project Box (auto-installs missing dependencies, polls until the port answers, and exposes it on the Box's live preview URL).",
    parameters: {
      type: "object",
      properties: {
        box: { type: "string", description: "Box name or id." },
        command: {
          type: "string",
          description: "Start command (defaults to the Box's saved command).",
        },
        port: {
          type: "number",
          description: "Port to listen on (defaults to the Box's saved port).",
        },
        setup: { type: "string", description: "Optional setup command or 'auto'." },
        cwd: { type: "string", description: "Optional working directory." },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional non-secret environment variables.",
        },
      },
      required: ["box"],
      additionalProperties: false,
    },
    replay: "unsafe",
    execute: async (args) => {
      const parsed = serveOf(args);

      if (Option.isNone(parsed)) {
        return fail("Provide box.");
      }

      const res = await host.serve(parsed.value.box, {
        command: parsed.value.command,
        port: parsed.value.port,
        setup: parsed.value.setup,
        cwd: parsed.value.cwd,
        env: parsed.value.env,
      });

      return res.ok ? say(res.detail) : fail(res.detail);
    },
  };

  const fetchTool: ToolRegistration = {
    name: "box_fetch",
    description:
      "Send an HTTP request directly to a running server port inside a project Box (e.g. call APIs, read state, or test endpoints you built on the Box).",
    parameters: {
      type: "object",
      properties: {
        box: { type: "string", description: "Box name or id." },
        port: { type: "number", description: "Target port on the Box." },
        path: { type: "string", description: "Request path and query, e.g. /api/items." },
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
        headers: { type: "object", additionalProperties: { type: "string" } },
        body: { type: "string", description: "Optional request body." },
      },
      required: ["box", "port", "path"],
      additionalProperties: false,
    },
    replay: "unsafe",
    execute: async (args) => {
      const parsed = fetchOf(args);

      if (Option.isNone(parsed)) {
        return fail("Provide box, port, and path.");
      }

      const res = await host.fetch(parsed.value.box, {
        port: parsed.value.port,
        path: parsed.value.path,
        method: parsed.value.method,
        headers: parsed.value.headers,
        body: parsed.value.body,
      });

      return res.ok ? say(`HTTP ${res.result.status}\n${res.result.body}`) : fail(res.error);
    },
  };

  const sqlTool: ToolRegistration = {
    name: "box_sql",
    description:
      "Execute a SQLite query against a project Box's persistent Durable Object SQLite database. Create any tables you want (boards, queues, state machines, app data) and share them across all sessions and Captains on this repo.",
    parameters: {
      type: "object",
      properties: {
        box: { type: "string", description: "Box name or id." },
        sql: {
          type: "string",
          description: "SQLite query (CREATE TABLE, INSERT, SELECT, UPDATE, DELETE).",
        },
        params: {
          type: "array",
          items: { type: ["string", "number", "null"] },
          description: "Optional positional SQL parameters.",
        },
      },
      required: ["box", "sql"],
      additionalProperties: false,
    },
    replay: "unsafe",
    execute: async (args) => {
      const parsed = sqlOf(args);

      if (Option.isNone(parsed)) {
        return fail("Provide box and sql.");
      }

      const res = await host.sql(parsed.value.box, parsed.value.sql, parsed.value.params ?? []);

      return res.ok
        ? say(
            `rowsRead=${res.result.rowsRead} rowsWritten=${res.result.rowsWritten}\n${JSON.stringify(res.result.rows, null, 2)}`,
          )
        : fail(res.error);
    },
  };

  return [
    listTool,
    createTool,
    execTool,
    serveTool,
    fetchTool,
    sqlTool,
  ] satisfies ReadonlyArray<ToolRegistration>;
};
