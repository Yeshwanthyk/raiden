import { Option, Schema } from "effect";
import { AccessVars, devOnly, MCP_PATH, stageOf } from "./access/contract.ts";
import { Access } from "./access/wiring.ts";
import { files } from "./files/store.ts";
import { OWNER } from "./home/object.ts";
import { RUNNER_PATH, RUNNERS_PATH } from "./home/runners.ts";
import { ownerCall } from "./mcp/proxy.ts";
import { mcp } from "./mcp/server.ts";
import { homeApi, SECRETS_SCAN } from "./protocol/home.ts";
import { clientDocument } from "./home/mcp-auth.ts";
import { MCP_SERVERS_PATH, MCP_ANSWER, MCP_CALLBACK, MCP_METADATA } from "./protocol/mcp.ts";
import { Vendor } from "./providers/contract.ts";
import type { Origin } from "./session/preview.ts";
import { admit, onPreview, previewOrigin } from "./session/preview.ts";

export { Home } from "./home/object.ts";

export { Session } from "./session/object.ts";

export { GithubProxy } from "./github/proxy.ts";

export { Egress } from "./providers/egress.ts";

export { Claude } from "./providers/claude/container.ts";

export { McpProxy } from "./mcp/proxy.ts";

export { Box } from "./box/object.ts";

export { WorkspaceProxy, WorkspaceServiceProxy } from "@cloudflare/computer";

const SESSION_PATH =
  /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})\/(?:ping|live|history|messages|answer|changes|snapshot|pr|retry|rerun|model|sandbox|interrupt|queue|preview-start|browser|setup|preview-stop\/\d{1,5}|preview-link\/\d{1,5}|visuals\/\d{1,12}|html\/\d{1,12})$/u;

const HOME_BOX_PATH = /^\/api\/boxes\/(box_[A-Za-z0-9_-]{1,56})$/u;

const BOX_OP_PATH =
  /^\/api\/boxes\/(box_[A-Za-z0-9_-]{1,56})\/(?:status|exec|serve|fetch|sql|sandbox|tty|live|app-link|followers(?:\/[A-Za-z0-9_-]{1,64})?|stop\/\d{1,5}|preview-link\/\d{1,5})$/u;

const HOME_SESSION_PATH = /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})(?:\/(?:settle|unsettle))?$/u;

const SESSION_DEBUG_PATH = /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})\/debug$/u;

const FILES_PATH = /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})\/files(?:\/([0-9a-f]{32}))?$/u;

const PAIR_PATH = "/api/runners/pair";

const HOME_PATHS = new Set([
  "/api/live",
  ...Object.values(homeApi).map(([path]) => path),
  ...Vendor.literals.map((vendor) => `/api/models/keys/${vendor}`),
  "/api/runners",
  "/api/runners/codes",
  PAIR_PATH,
]);

const runnerEntry = (pathname: string) => pathname === PAIR_PATH || RUNNER_PATH.test(pathname);

const accessVarsOf = Schema.decodeUnknownOption(AccessVars);

const devWithAccess = (env: Env) =>
  Option.match(accessVarsOf(env), {
    onNone: () => true,
    onSome: (vars) => vars.RAIDEN_DEV === "1" && Boolean(vars.ACCESS_AUD),
  });

const principalOf = async (email: string | undefined) => {
  if (email === undefined) {
    return undefined;
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email));

  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const CROSS = new Set(["same-site", "cross-site"]);

const foreign = (request: Request, url: URL) => {
  const origin = request.headers.get("Origin");

  return (
    (url.pathname.startsWith("/api/") || url.pathname === MCP_PATH) &&
    (CROSS.has(request.headers.get("Sec-Fetch-Site") ?? "") ||
      (origin !== null && origin !== url.origin))
  );
};

const previewRoute = async (request: Request, env: Env, origin: Origin) => {
  const admission = await admit(origin, request, Date.now());

  if (admission.kind === "refused") {
    return Response.json({ error: admission.message }, { status: admission.status });
  }

  return admission.session.startsWith("box_")
    ? env.Box.getByName(admission.session).fetch(request)
    : env.Session.getByName(admission.session).fetch(request);
};

type Route = (
  request: Request,
  env: Env,
  url: URL,
  codemodeInterruptBudget?: number,
) => Promise<Response>;

const route: Route = async (request, env, url, codemodeInterruptBudget) => {
  if (url.pathname === MCP_PATH) {
    return mcp(
      request,
      async (inner) => route(inner, env, new URL(inner.url), codemodeInterruptBudget),
      { tools: async () => env.Home.getByName(OWNER).mcpTools(), call: ownerCall(env) },
      codemodeInterruptBudget,
    );
  }

  if (
    HOME_PATHS.has(url.pathname) ||
    HOME_SESSION_PATH.test(url.pathname) ||
    HOME_BOX_PATH.test(url.pathname) ||
    RUNNER_PATH.test(url.pathname) ||
    RUNNERS_PATH.test(url.pathname) ||
    MCP_SERVERS_PATH.test(url.pathname) ||
    url.pathname === MCP_CALLBACK ||
    url.pathname === MCP_ANSWER ||
    (url.pathname === SECRETS_SCAN && Option.exists(stageOf(env), devOnly))
  ) {
    return env.Home.getByName(OWNER).fetch(request);
  }

  const boxOp = BOX_OP_PATH.exec(url.pathname)?.[1];

  if (boxOp !== undefined) {
    return env.Box.getByName(boxOp).fetch(request);
  }

  const file = FILES_PATH.exec(url.pathname);

  if (file !== null) {
    return files(request, env.FILES, file[1] ?? "", file[2]);
  }

  const session = SESSION_PATH.exec(url.pathname)?.[1];

  if (session !== undefined) {
    return env.Session.getByName(session).fetch(request);
  }

  const debugSession = Option.exists(stageOf(env), devOnly)
    ? SESSION_DEBUG_PATH.exec(url.pathname)?.[1]
    : undefined;

  if (debugSession !== undefined) {
    return env.Session.getByName(debugSession).fetch(request);
  }

  if (url.pathname.startsWith("/api/")) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  return env.ASSETS.fetch(request);
};

export const worker = (access: Access, codemodeInterruptBudget?: number) =>
  ({
    async fetch(request: Request, env: Env) {
      const url = new URL(request.url);

      try {
        const origin = previewOrigin(env);

        if (Option.isSome(origin) && onPreview(origin.value, url.hostname)) {
          return await previewRoute(request, env, origin.value);
        }

        const hook = /^\/hooks\/events\/([0-9a-f-]{36})\/([1-9]\d{0,9})$/u.exec(url.pathname);

        if (hook?.[1] && request.method === "POST") {
          return await env.Home.getByName(OWNER)
            .receiveEvent(hook[1], Number(hook[2]), request)
            .catch(() => new Response(null, { status: 503 }));
        }

        if (runnerEntry(url.pathname) && !devWithAccess(env)) {
          return await env.Home.getByName(OWNER).fetch(request);
        }

        if (url.pathname === MCP_METADATA && request.method === "GET") {
          return Response.json(clientDocument(url.origin));
        }

        const refused = await access.refuse(request, env);

        if (refused) {
          return refused;
        }

        if (foreign(request, url)) {
          return new Response("Forbidden.", { status: 403 });
        }

        if (url.pathname === "/api/health") {
          return Response.json({
            name: "raiden",
            version: env.CF_VERSION_METADATA,
            principal: await principalOf(await access.principal(request, env)),
          });
        }

        return await route(request, env, url, codemodeInterruptBudget);
      } catch (error) {
        return Response.json({ error: String(error) }, { status: 500 });
      }
    },
  }) satisfies ExportedHandler<Env>;

export default worker(new Access());
