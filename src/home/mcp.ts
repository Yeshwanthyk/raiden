import { createHash } from "node:crypto";
import type { FeedSource } from "../protocol/feed.ts";
import { Option, Schema } from "effect";
import type { Client } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { connect, callTool, safeUrl, withClient, reflected } from "../mcp/client.ts";
import type { McpTarget, McpCalled, SessionHandle } from "../mcp/client.ts";
import { aliases } from "../mcp/operations.ts";
import {
  AddMcpServer,
  McpAccess,
  McpTool,
  runnerUrl,
  serverUrl,
  MCP_ANSWER,
  MCP_CALLBACK,
  MCP_SERVERS_PATH,
} from "../protocol/mcp.ts";
import type { SessionTool } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { Bridge } from "../runner/mcp.ts";
import { authorize, exchange, flows, secretsFor, putSecrets, refresh, revoke } from "./mcp-auth.ts";
import type { McpVault } from "./mcp-auth.ts";
import { requests } from "./mcp-requests.ts";

const accessOf = Schema.decodeUnknownSync(Schema.fromJsonString(McpAccess));
const defaultAccess: McpAccess = { agents: "all", external: true, tools: null };

type Audience = "main" | "subagent" | "external";

type Options = { local?: boolean; bridge?: Bridge; notify?: () => void };

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    url: Schema.String,
    tools: Schema.fromJsonString(Schema.Array(McpTool)),
    error: Schema.NullOr(Schema.String),
    updated: Schema.Number,
  }),
);

const addOf = Schema.decodeUnknownOption(Schema.fromJsonString(AddMcpServer));

const refuse = (error: string, status: number) => Response.json({ error }, { status });

export const openMcp = (sql: SqlStorage, options: Options = {}) => {
  const sessions = new Map<string, Promise<void>>();
  const updating = new Map<string, Promise<boolean>>();
  const notify = options.notify ?? (() => undefined);
  const prompts = requests(notify);
  sql.exec(
    "CREATE TABLE IF NOT EXISTS mcp_config(name TEXT PRIMARY KEY, revision TEXT NOT NULL, access TEXT NOT NULL, sse INTEGER NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS mcp_sessions(name TEXT, caller TEXT, id TEXT, version TEXT, expires INTEGER, PRIMARY KEY(name,caller))",
  );

  const config = (name: string) => {
    const row = sql.exec("SELECT * FROM mcp_config WHERE name=?", name).toArray()[0];

    return row
      ? { access: accessOf(row.access), revision: String(row.revision), sse: row.sse === 1 }
      : { access: defaultAccess, revision: "", sse: false };
  };

  const clear = (name: string) => {
    prompts.cancel(name);
    sql.exec("DELETE FROM mcp_sessions WHERE name=?", name);
    updating.delete(name);
  };

  sql.exec(
    "CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, tools TEXT NOT NULL, error TEXT, updated INTEGER NOT NULL)",
  );

  const select = (where: string, ...bindings: ReadonlyArray<string>) =>
    sql
      .exec(`SELECT name, url, tools, error, updated FROM mcp_servers ${where}`, ...bindings)
      .toArray()
      .flatMap((raw) => Option.toArray(rowOf(raw)));

  return {
    options,
    notify,
    prompts,
    config,
    pending: flows(sql),
    sessions,
    updating,
    configure: (name: string, access: McpAccess, sse: boolean) => {
      clear(name);
      sql.exec(
        "INSERT OR REPLACE INTO mcp_config VALUES (?,?,?,?)",
        name,
        crypto.randomUUID(),
        JSON.stringify(access),
        Number(sse),
      );
    },
    session: (name: string, caller: string) => {
      const row = sql
        .exec(
          "SELECT * FROM mcp_sessions WHERE name=? AND caller=? AND expires>?",
          name,
          caller,
          Date.now(),
        )
        .toArray()[0];

      return row ? { id: String(row.id), version: String(row.version) } : undefined;
    },
    remember: (name: string, caller: string, session: SessionHandle | undefined) => {
      sql.exec(
        "DELETE FROM mcp_sessions WHERE (name=? AND caller=?) OR expires<=?",
        name,
        caller,
        Date.now(),
      );

      if (session) {
        sql.exec(
          "INSERT INTO mcp_sessions VALUES (?,?,?,?,?)",
          name,
          caller,
          session.id,
          session.version,
          Date.now() + 3_600_000,
        );
      }
    },
    rows: () => select("ORDER BY name"),
    row: (name: string) => select("WHERE name = ?", name)[0],
    put: (name: string, url: string, tools: ReadonlyArray<McpTool>, at: number) => {
      sql.exec(
        "INSERT OR REPLACE INTO mcp_servers (name, url, tools, error, updated) VALUES (?, ?, ?, NULL, ?)",
        name,
        url,
        JSON.stringify(tools),
        at,
      );
    },
    fail: (name: string, error: string, at: number) => {
      sql.exec("UPDATE mcp_servers SET error = ?, updated = ? WHERE name = ?", error, at, name);
    },
    drop: (name: string) => {
      clear(name);
      sql.exec("DELETE FROM mcp_config WHERE name=?", name);
      sql.exec("DELETE FROM mcp_servers WHERE name = ?", name);
    },
  };
};

export type McpStore = ReturnType<typeof openMcp>;

const allowed = (access: McpAccess, audience: Audience, name: string) =>
  (audience === "external"
    ? access.external
    : access.agents === "all" || access.agents === audience) &&
  (access.tools === null || access.tools.includes(name));

const usable = (store: McpStore, vault: McpVault, name: string) => {
  const grant = secretsFor(vault, name).grant;

  return !grant || grant.status === "ready" || store.updating.has(name);
};

export const listServers = (store: McpStore, vault: McpVault) => ({
  servers: store.rows().map((row) => ({
    ...row,
    tools: row.tools.map(({ name, description }) => ({ name, description })),
    hasToken: vault.mcpToken(row.name) !== null,
    oauth: !!secretsFor(vault, row.name).grant,
    needsAuth: !usable(store, vault, row.name),
    access: store.config(row.name).access,
  })),
  requests: store.prompts.list(),
});

const loadCatalog = async (network: Fetch, store: McpStore, name: string, target: McpTarget) => {
  const [, runner, server] = runnerUrl.exec(target.url) ?? [];

  if (runner && server) {
    const reply = await store.options.bridge?.(runner, server);

    if (!reply || !("tools" in reply)) {
      return {
        ok: false,
        reason: reply && !reply.ok ? reply.reason : "Runner unavailable.",
      } as const;
    }

    return { ok: true, tools: await aliases(name, reply.tools) } as const;
  }

  const answer = await connect(network, target);

  if (!answer.ok) {
    return answer;
  }

  const tools = await aliases(name, answer.tools);

  return { ok: true, tools } as const;
};

const discover = async (...args: Parameters<typeof loadCatalog>) =>
  loadCatalog(...args).catch(
    () => ({ ok: false, reason: "Invalid or unavailable MCP catalog." }) as const,
  );

const validHeaders = (body: AddMcpServer) =>
  Object.keys(body.headers ?? {}).every(
    (key) =>
      /^[a-z0-9_-]{1,100}$/iu.test(key) &&
      !/^(?:authorization|host|cookie|origin|referer|proxy-.*|content-.*|connection|transfer-encoding|upgrade|cf-.*forwarded.*|mcp-.*|sec-.*)$/iu.test(
        key,
      ),
  );

const targetOf = (body: AddMcpServer, local = false) => ({
  url: body.url,
  token: body.token ?? null,
  local,
  sse: body.sse ?? false,
  headers: body.headers ?? {},
});

const save = (
  store: McpStore,
  vault: McpVault,
  body: AddMcpServer,
  tools: ReadonlyArray<McpTool>,
  grant?: Awaited<ReturnType<typeof exchange>>["grant"],
) => {
  const { name, url, token, headers } = body;
  store.configure(name, body.access ?? defaultAccess, body.sse ?? false);
  store.put(name, url, tools, Date.now());

  if (token) {
    vault.putMcpToken(name, token);
  } else {
    vault.dropMcpToken(name);
  }

  if (headers || grant) {
    putSecrets(vault, name, { headers, grant });
  } else {
    vault.dropMcpToken("@" + name);
  }

  store.pending.drop(name);
  store.notify();

  return Response.json(listServers(store, vault));
};

const signIn = async (
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  origin: string,
  body: AddMcpServer,
  challenge?: Parameters<typeof authorize>[4],
) => {
  try {
    return await authorize(
      network,
      store.pending,
      origin,
      body,
      challenge,
      secretsFor(vault, body.name).grant,
      store.options.local,
    );
  } catch {
    return refuse(
      "OAuth discovery or registration failed. Check the server URL or provide a registered OAuth client under Advanced.",
      422,
    );
  }
};

export const addServer = async (
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  text: string,
  origin?: string,
) => {
  const parsed = addOf(text);

  if (Option.isNone(parsed)) {
    return refuse("Check the MCP name, URL and credentials.", 400);
  }

  const { name, token, client } = parsed.value;
  const url = serverUrl(parsed.value.url);

  if (
    Option.isNone(url) ||
    name.includes("__") ||
    name.endsWith("_") ||
    !validHeaders(parsed.value) ||
    (token && client)
  ) {
    return refuse("Invalid MCP server name, URL or headers.", 400);
  }

  const body = { ...parsed.value, url: url.value };

  if (
    runnerUrl.test(body.url)
      ? !!(client || token || body.headers || body.sse)
      : !safeUrl(new URL(body.url), store.options.local)
  ) {
    return refuse("Use a public HTTPS URL or a paired runner without remote credentials.", 400);
  }

  const remote = new URL(body.url);

  if (
    [...remote.searchParams.keys()].some((key) =>
      /^(?:access_token|api[_-]?key|token|password|client_secret)$/iu.test(key),
    )
  ) {
    return refuse("Use a token or custom header instead of embedding credentials in a URL.", 400);
  }

  if (token && remote.hostname === "mcp.executor.sh" && remote.searchParams.has("connection")) {
    return refuse("Scoped Executor connections require OAuth. Clear the token to sign in.", 400);
  }

  if (store.row(name)) {
    return refuse("This MCP server name is already in use.", 409);
  }

  const answer = await discover(network, store, name, targetOf(body, store.options.local));

  if (!answer.ok) {
    if (
      origin &&
      !token &&
      "status" in answer &&
      (answer.status === 401 || answer.challenge?.error === "insufficient_scope")
    ) {
      return signIn(network, store, vault, origin, body, answer.challenge);
    }

    return refuse(answer.reason, 422);
  }

  if (store.row(name)) {
    return refuse("The MCP server changed while connecting.", 409);
  }

  return save(store, vault, body, answer.tools);
};

const renew = async (
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  name: string,
  force = false,
) => {
  const current = store.updating.get(name);

  if (current) {
    return current;
  }

  const next = refresh(network, vault, name, force);
  store.updating.set(name, next);

  try {
    const result = await next;

    if (!result) {
      store.notify();
    }

    return result;
  } finally {
    if (store.updating.get(name) === next) {
      store.updating.delete(name);
    }
  }
};

const targetForRow = (store: McpStore, vault: McpVault, name: string, url: string) => {
  const { headers } = secretsFor(vault, name);

  return {
    url,
    token: vault.mcpToken(name),
    ...(headers && { headers }),
    ...(store.config(name).sse && { sse: true }),
    ...(store.options.local && { local: true }),
  };
};

const same = (store: McpStore, name: string, revision: string) =>
  store.row(name) !== undefined && store.config(name).revision === revision;

export const syncServer = async (
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  name: string,
) => {
  const row = store.row(name);

  if (!row) {
    return refuse("Unknown MCP server.", 404);
  }

  const { revision } = store.config(name);

  if (!(await renew(network, store, vault, name))) {
    return refuse("Reconnect the MCP server.", 401);
  }

  if (!same(store, name, revision)) {
    return refuse("MCP server changed.", 409);
  }

  const load = async () =>
    discover(network, store, name, targetForRow(store, vault, name, row.url));

  let grant = secretsFor(vault, name).grant;
  let answer = await load();

  if (
    !answer.ok &&
    "status" in answer &&
    answer.status === 401 &&
    grant &&
    same(store, name, revision)
  ) {
    const changed = secretsFor(vault, name).grant?.revision !== grant.revision;

    if (
      (changed || (await renew(network, store, vault, name, true))) &&
      same(store, name, revision)
    ) {
      grant = secretsFor(vault, name).grant;
      answer = await load();
    }
  }

  if (!same(store, name, revision)) {
    return refuse("MCP server changed.", 409);
  }

  if (!answer.ok) {
    store.fail(name, answer.reason, Date.now());

    if (
      "status" in answer &&
      answer.status === 401 &&
      grant &&
      secretsFor(vault, name).grant?.revision === grant.revision
    ) {
      putSecrets(vault, name, {
        ...secretsFor(vault, name),
        grant: { ...grant, status: "reconnect" },
      });
    }

    store.notify();

    return refuse(answer.reason, 502);
  }

  store.put(name, row.url, answer.tools, Date.now());
  store.notify();

  return Response.json(listServers(store, vault));
};

export const removeServer = (store: McpStore, vault: McpVault, name: string) => {
  store.pending.drop(name);
  store.drop(name);
  vault.dropMcpToken(name);
  vault.dropMcpToken("@" + name);
  store.notify();

  return Response.json(listServers(store, vault));
};

const catalog = (
  store: McpStore,
  audience: Audience,
  vault?: McpVault,
  source?: FeedSource,
  server = source?.server,
) => {
  const rows = server ? [store.row(server)] : store.rows();

  return rows.flatMap((row) => {
    if (!row || (vault && !usable(store, vault, row.name))) {
      return [];
    }

    const { access, revision } = store.config(row.name);

    return row.tools.flatMap((tool) => {
      if (
        (source && tool.name !== source.read && tool.name !== source.action?.tool) ||
        !allowed(access, audience, tool.name)
      ) {
        return [];
      }

      const item = {
        server: row.name,
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      } satisfies SessionTool;

      return [{ item, tool, revision }];
    });
  });
};

export const sessionTools = (store: McpStore, audience: Audience = "main", vault?: McpVault) =>
  catalog(store, audience, vault).map((entry) => entry.item);

export const feedTools = (
  store: McpStore,
  vault: McpVault,
  {
    source,
    server,
    audience = "main",
  }: { source?: FeedSource; server?: string | undefined; audience?: Audience } = {},
) =>
  catalog(store, source?.audience ?? audience, vault, source, server).map(
    ({ item, tool, revision }) => ({
      ...item,
      revision: revision + "." + createHash("sha256").update(JSON.stringify(tool)).digest("hex"),
      readable:
        tool.readOnly === true || tool.operation === "resource" || tool.operation === "resources",
    }),
  );

const targetFor = (
  store: McpStore,
  vault: McpVault,
  server: string,
  tool: string,
  audience: Audience = "main",
) => {
  const row = store.row(server);

  if (
    !row ||
    !row.tools.some((entry) => entry.name === tool) ||
    !allowed(store.config(server).access, audience, tool) ||
    !usable(store, vault, server)
  ) {
    return null;
  }

  return targetForRow(store, vault, server, row.url);
};

export const eventRequest = async <T>(
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  name: string,
  run: (client: Client, events: EventsClientExtension) => Promise<T>,
) => {
  const row = store.row(name);
  const { revision, sse } = store.config(name);

  if (
    !row ||
    sse ||
    runnerUrl.test(row.url) ||
    !usable(store, vault, name) ||
    !(await renew(network, store, vault, name)) ||
    !same(store, name, revision)
  ) {
    throw new Error("Events unavailable");
  }

  const target = targetForRow(store, vault, name, row.url);
  const events = new EventsClientExtension();

  const answer = await withClient(
    network,
    target,
    undefined,
    async (client) => {
      if (!events.supported) {
        throw new Error("Events unavailable");
      }

      return run(client, events);
    },
    { extensions: [events] },
  );

  if (
    !answer.ok ||
    !same(store, name, revision) ||
    reflected(target, JSON.stringify(answer.value))
  ) {
    throw new Error("Event connection changed");
  }

  return answer.value;
};

const failed = (reason: string) => ({ ok: false, reason }) as const;

export const executeMcp = async (
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  caller: string,
  audience: Audience,
  name: string,
  alias: string,
  args: Schema.Json,
  expectedRevision?: string,
  authorized: () => boolean = () => true,
) => {
  const { revision } = store.config(name);
  const key = JSON.stringify([name, revision, caller]);
  const row = store.row(name);
  const tool = row?.tools.find((entry) => entry.name === alias);

  const pinned = () =>
    !expectedRevision ||
    feedTools(store, vault, { server: name, audience }).some(
      (item) => item.name === alias && item.revision === expectedRevision,
    );

  if (
    !row ||
    !tool ||
    !authorized() ||
    !pinned() ||
    !same(store, name, revision) ||
    !targetFor(store, vault, name, alias, audience)
  ) {
    return failed("raiden has no MCP tool named " + alias + ".");
  }

  const [, runner, server] = runnerUrl.exec(row.url) ?? [];

  if (runner && server) {
    const reply = await store.options.bridge?.(runner, server, { tool, args });

    return reply && !("tools" in reply) ? reply : failed("MCP runner unavailable.");
  }

  if (!(await renew(network, store, vault, name))) {
    return failed("Reconnect " + name + " in Settings.");
  }

  const initializing = store.sessions.get(key);

  if (initializing) {
    await initializing;
  }

  const target = targetFor(store, vault, name, alias, audience);

  if (!target || !same(store, name, revision) || !pinned() || !authorized()) {
    return failed("MCP permissions changed.");
  }

  const session = store.session(name, caller);
  const first = Promise.withResolvers<void>();

  if (!initializing && !session && !target.sse) {
    store.sessions.set(key, first.promise);
  }

  const release = () => {
    if (store.sessions.get(key) === first.promise) {
      store.sessions.delete(key);
    }

    first.resolve();
  };

  let dirty = false;
  const grant = secretsFor(vault, name).grant;

  try {
    const answer = await callTool(
      network,
      { ...target, ...(session && { session }) },
      alias,
      args,
      tool,
      {
        connected: (handle) => {
          if (
            !authorized() ||
            !pinned() ||
            !same(store, name, revision) ||
            !targetFor(store, vault, name, alias, audience)
          ) {
            throw new Error("MCP permissions changed.");
          }

          if (handle && !session) {
            store.remember(name, caller, handle);
          }

          release();
        },
        ask: async (params) =>
          same(store, name, revision)
            ? store.prompts.prompt(name, alias)(params)
            : { action: "cancel" },
        changed: () => {
          dirty = true;
        },
      },
    );

    if (!same(store, name, revision)) {
      return failed("The connection changed during this call. Check the result before retrying.");
    }

    if (dirty) {
      await syncServer(network, store, vault, name).catch(() => undefined);
    }

    if (!answer.ok) {
      if ("status" in answer) {
        if (answer.status === 404) {
          store.remember(name, caller, undefined);
        }

        if (grant && secretsFor(vault, name).grant?.revision === grant.revision) {
          if (answer.status === 401) {
            await renew(network, store, vault, name, true);
          }

          if (answer.status === 403 && answer.challenge?.error === "insufficient_scope") {
            putSecrets(vault, name, {
              ...secretsFor(vault, name),
              grant: {
                ...grant,
                status: "reconnect",
                registration: {
                  ...grant.registration,
                  scope: answer.challenge.scope ?? grant.registration.scope,
                },
              },
            });
            store.notify();
          }
        }
      }

      return failed(answer.reason + " The call was not replayed.");
    }

    if (
      answer.session &&
      same(store, name, revision) &&
      store.session(name, caller)?.id === answer.session.id
    ) {
      store.remember(name, caller, answer.session);
    }

    return { ok: true, text: answer.text, isError: answer.isError } satisfies McpCalled;
  } finally {
    release();
  }
};

const finish = async (network: Fetch, store: McpStore, vault: McpVault, request: Request) => {
  const url = new URL(request.url);

  const redirect = (status: string) =>
    new Response(null, {
      status: 303,
      headers: {
        location: url.origin + "/settings?mcp=" + status + "#mcp",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });

  try {
    const flow = await store.pending.consume(request);

    if (!flow) {
      return redirect("expired");
    }

    const { name } = flow.body;

    const active = () =>
      flow.previous === undefined
        ? !store.row(name)
        : secretsFor(vault, name).grant?.revision === flow.previous;

    if (!active()) {
      return redirect("expired");
    }

    const { token, grant } = await exchange(network, flow, url);
    const body = { ...flow.body, token };
    const answer = await discover(network, store, name, targetOf(body, store.options.local));

    if (!answer.ok || !active()) {
      return redirect("failed");
    }

    save(
      store,
      vault,
      { ...body, access: flow.previous ? store.config(name).access : body.access },
      answer.tools,
      grant,
    );

    return redirect("connected");
  } catch {
    return redirect("failed");
  }
};

export const mcpRoute = async (
  network: Fetch,
  store: McpStore,
  vault: McpVault,
  request: Request,
) => {
  const { pathname, origin } = new URL(request.url);
  const method = request.method;

  if (pathname === MCP_CALLBACK && method === "GET") {
    return finish(network, store, vault, request);
  }

  if (pathname === MCP_ANSWER && method === "POST") {
    return store.prompts.answer(await request.text())
      ? Response.json(listServers(store, vault))
      : refuse("This request expired or was already answered.", 409);
  }

  const [, name, action] = MCP_SERVERS_PATH.exec(pathname) ?? [];

  if (!name && pathname === "/api/mcp/servers") {
    if (method === "GET") {
      return Response.json(listServers(store, vault));
    }

    if (method === "POST") {
      return addServer(network, store, vault, await request.text(), origin);
    }
  }

  if (!name) {
    return refuse("Unknown MCP route.", 404);
  }

  const row = store.row(name);

  if (!row) {
    return refuse("Unknown MCP server.", 404);
  }

  const config = store.config(name);
  const { grant, headers } = secretsFor(vault, name);

  if (action === "/sync" && method === "POST") {
    return syncServer(network, store, vault, name);
  }

  if (action === "/access" && method === "PUT") {
    const value = Schema.decodeUnknownOption(Schema.fromJsonString(McpAccess))(
      await request.text(),
    );

    if (Option.isNone(value) || !same(store, name, config.revision)) {
      return refuse("Invalid or stale permissions.", 400);
    }

    store.configure(name, value.value, config.sse);
    store.notify();

    return Response.json(listServers(store, vault));
  }

  if (action === "/authorize" && method === "POST" && grant) {
    return signIn(
      network,
      store,
      vault,
      origin,
      { name, url: row.url, headers, sse: config.sse },
      undefined,
    );
  }

  if (!action && method === "DELETE") {
    const access = vault.mcpToken(name);
    const response = removeServer(store, vault, name);

    if (grant) {
      await revoke(network, grant, access).catch(() => undefined);
    }

    return response;
  }

  return refuse("Unknown MCP operation.", 404);
};
