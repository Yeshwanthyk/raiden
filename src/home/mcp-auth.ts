import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
  checkResourceAllowed,
} from "@modelcontextprotocol/client";
import type { OAuthTokens } from "@modelcontextprotocol/client";
import { Schema } from "effect";
import { sha256 } from "../core/sha256.ts";
import { guarded, safeUrl } from "../mcp/client.ts";
import type { Challenge } from "../mcp/client.ts";
import { AddMcpServer, MCP_CALLBACK, MCP_METADATA, McpHeaders } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { openVault } from "./vault.ts";

const Registration = Schema.Struct({
  issuer: Schema.String,
  resource: Schema.String,
  localOrigin: Schema.optional(Schema.String),
  metadataUrl: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  endpoint: Schema.String,
  redirect: Schema.String,
  revoke: Schema.optional(Schema.String),
  authMethods: Schema.optional(Schema.Array(Schema.String)),
  checkIssuer: Schema.Boolean,
  client_id: Schema.String,
  client_secret: Schema.optional(Schema.String),
});

type Registration = typeof Registration.Type;

const Grant = Schema.Struct({
  registration: Registration,
  refresh: Schema.optional(Schema.String),
  expires: Schema.Number,
  status: Schema.Literals(["ready", "refreshing", "reconnect"]),
  revision: Schema.String,
});

export const McpSecrets = Schema.Struct({
  headers: Schema.optional(McpHeaders),
  grant: Schema.optional(Grant),
});

export type McpSecrets = typeof McpSecrets.Type;

const Flow = Schema.Struct({
  registration: Registration,
  body: AddMcpServer,
  verifier: Schema.String,
  binding: Schema.String,
  previous: Schema.optional(Schema.String),
});

type Flow = typeof Flow.Type;

const readFlow = Schema.decodeUnknownSync(Schema.fromJsonString(Flow));
const readSecrets = Schema.decodeUnknownSync(Schema.fromJsonString(McpSecrets));

export type McpVault = Pick<
  ReturnType<typeof openVault>,
  "mcpToken" | "putMcpToken" | "dropMcpToken"
>;

export const secretsFor = (vault: McpVault, name: string) =>
  readSecrets(vault.mcpToken("@" + name) ?? "{}");

export const putSecrets = (vault: McpVault, name: string, data: McpSecrets) =>
  vault.putMcpToken("@" + name, JSON.stringify(data));

export const secretValues = (kind: string, value: string) => {
  if (!kind.startsWith("mcp:@")) {
    return [value];
  }

  const { headers, grant } = readSecrets(value);

  return [
    ...Object.values(headers ?? {}),
    grant?.refresh,
    grant?.registration.client_secret,
  ].flatMap((v) => (v ? [v] : []));
};

export const clientDocument = (origin: string) => ({
  client_name: "Raiden",
  client_id: origin + MCP_METADATA,
  redirect_uris: [origin + MCP_CALLBACK],
  response_types: ["code"],
  grant_types: ["authorization_code", "refresh_token"],
  token_endpoint_auth_method: "none",
});

const cookie = (state: string) => "raiden_mcp_" + state;

export const flows = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS vault_mcp_pending(state TEXT PRIMARY KEY, name TEXT UNIQUE, value TEXT NOT NULL, expires INTEGER NOT NULL)",
  );
  const purge = () => sql.exec("DELETE FROM vault_mcp_pending WHERE expires<=?", Date.now());

  return {
    start: (state: string, flow: Flow) => {
      purge();
      sql.exec(
        "INSERT OR REPLACE INTO vault_mcp_pending VALUES (?,?,?,?)",
        state,
        flow.body.name,
        JSON.stringify(flow),
        Date.now() + 600_000,
      );
    },
    drop: (name: string) => sql.exec("DELETE FROM vault_mcp_pending WHERE name=?", name),
    consume: async (request: Request) => {
      const url = new URL(request.url);
      const state = url.searchParams.get("state") ?? "";

      if (!/^[a-f0-9-]{36}$/u.test(state)) {
        return undefined;
      }

      const bound = request.headers
        .get("cookie")
        ?.split(/;\s*/u)
        .find((v) => v.startsWith(cookie(state) + "="))
        ?.split("=")[1];

      if (!bound) {
        return undefined;
      }

      const hash = await sha256(bound);
      purge();
      const row = sql.exec("SELECT value FROM vault_mcp_pending WHERE state=?", state).toArray()[0];

      if (!row) {
        return undefined;
      }

      const value = readFlow(row.value);

      if (value.binding !== hash || value.registration.redirect !== url.origin + url.pathname) {
        return undefined;
      }

      sql.exec("DELETE FROM vault_mcp_pending WHERE state=?", state);

      return value;
    },
  };
};

export const authorize = async (
  network: Fetch,
  pending: ReturnType<typeof flows>,
  origin: string,
  body: AddMcpServer,
  challenge: Challenge | undefined,
  prior?: typeof Grant.Type,
  local = false,
) => {
  const localOrigin = local ? new URL(body.url).origin : undefined;

  const endpoint = (value: string) => {
    const url = new URL(value);

    return safeUrl(url, url.origin === localOrigin);
  };

  const fetchFn = guarded(network, localOrigin);

  const metadataUrl = challenge?.resourceMetadataUrl?.href ?? prior?.registration.metadataUrl;

  const info = await discoverOAuthServerInfo(body.url, {
    fetchFn,
    ...(metadataUrl && { resourceMetadataUrl: new URL(metadataUrl) }),
  });

  const metadata = info.authorizationServerMetadata;
  const resource = info.resourceMetadata?.resource ?? body.url;
  const selected = new URL(body.url).searchParams.getAll("connection");
  const offered = new URL(resource).searchParams.getAll("connection");

  if (
    !metadata ||
    selected.length !== offered.length ||
    selected.some((id, i) => id !== offered[i]) ||
    (prior &&
      (resource !== prior.registration.resource ||
        metadata.issuer !== prior.registration.issuer)) ||
    !metadata.code_challenge_methods_supported?.includes("S256") ||
    !checkResourceAllowed({ requestedResource: body.url, configuredResource: resource }) ||
    !endpoint(metadata.authorization_endpoint) ||
    !endpoint(metadata.token_endpoint)
  ) {
    throw new Error("Invalid OAuth metadata");
  }

  const issuer = metadata.issuer;

  if (body.client && body.client.issuer !== issuer) {
    throw new Error("Unexpected OAuth issuer");
  }

  const redirect = origin + MCP_CALLBACK;
  const supported = info.resourceMetadata?.scopes_supported;
  const requested = challenge?.scope ?? prior?.registration.scope;

  const scopes = requested
    ? requested
        .split(/\s+/u)
        .filter((scope) => !supported?.length || supported.includes(scope))
        .join(" ")
    : supported?.join(" ");

  if (requested && !scopes) {
    throw new Error("The server requested unsupported scopes");
  }

  const registration = async () => {
    if (body.client) {
      return { client_id: body.client.id, client_secret: body.client.secret };
    }

    if (prior && prior.registration.issuer === issuer && prior.registration.redirect === redirect) {
      return prior.registration;
    }

    if (
      !metadata.registration_endpoint &&
      metadata.client_id_metadata_document_supported &&
      origin.startsWith("https://")
    ) {
      return { client_id: origin + MCP_METADATA, client_secret: undefined };
    }

    if (!metadata.registration_endpoint) {
      throw new Error("Client registration required");
    }

    const registered = await registerClient(issuer, {
      metadata,
      fetchFn,
      clientMetadata: {
        client_name: "Raiden",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    });

    return { client_id: registered.client_id, client_secret: registered.client_secret };
  };

  const client = await registration();
  const state = crypto.randomUUID();
  const binding = crypto.randomUUID();

  const options = {
    metadata,
    clientInformation: client,
    redirectUrl: redirect,
    state,
    resource,
    ...(scopes && { scope: scopes }),
  };

  const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, options);
  pending.start(state, {
    body,
    registration: {
      client_id: client.client_id,
      client_secret: client.client_secret,
      localOrigin,
      metadataUrl,
      scope: scopes,
      issuer,
      resource,
      endpoint: metadata.token_endpoint,
      redirect,
      authMethods: metadata.token_endpoint_auth_methods_supported,
      revoke: "revocation_endpoint" in metadata ? metadata.revocation_endpoint : undefined,
      checkIssuer: metadata.authorization_response_iss_parameter_supported === true,
    },
    verifier: codeVerifier,
    binding: await sha256(binding),
    previous: prior?.revision,
  });

  return Response.json(
    { servers: [], authorizationUrl: authorizationUrl.href },
    {
      status: 202,
      headers: {
        "cache-control": "no-store",
        "set-cookie":
          cookie(state) +
          "=" +
          binding +
          "; HttpOnly; SameSite=Lax; Path=" +
          MCP_CALLBACK +
          "; Max-Age=600" +
          (origin.startsWith("https:") ? "; Secure" : ""),
      },
    },
  );
};

const tokenOptions = (network: Fetch, r: Registration) => ({
  metadata: {
    issuer: r.issuer,
    token_endpoint: r.endpoint,
    authorization_endpoint: r.issuer,
    response_types_supported: ["code"],
    authorization_response_iss_parameter_supported: r.checkIssuer,
    ...(r.authMethods && { token_endpoint_auth_methods_supported: [...r.authMethods] }),
  },
  clientInformation: {
    client_id: r.client_id,
    ...(r.client_secret && { client_secret: r.client_secret }),
  },
  resource: r.resource,
  fetchFn: guarded(network, r.localOrigin),
});

const granted = (registration: Registration, tokens: OAuthTokens) => {
  if (tokens.token_type.toLowerCase() !== "bearer" || !tokens.access_token) {
    throw new Error("Expected bearer token");
  }

  return {
    token: tokens.access_token,
    grant: {
      registration: { ...registration, scope: tokens.scope ?? registration.scope },
      refresh: tokens.refresh_token,
      expires:
        tokens.expires_in === undefined
          ? Number.MAX_SAFE_INTEGER
          : Date.now() + tokens.expires_in * 1000,
      status: "ready",
      revision: crypto.randomUUID(),
    } satisfies typeof Grant.Type,
  };
};

export const exchange = async (network: Fetch, flow: Flow, url: URL) => {
  const code = url.searchParams.get("code");
  const iss = url.searchParams.get("iss");
  const r = flow.registration;

  if (!code || url.searchParams.has("error") || (iss !== null && iss !== r.issuer)) {
    throw new Error("Sign-in cancelled or issuer changed");
  }

  const tokens = await exchangeAuthorization(r.issuer, {
    ...tokenOptions(network, r),
    codeVerifier: flow.verifier,
    authorizationCode: code,
    redirectUri: r.redirect,
    ...(iss && { iss }),
  });

  return granted(r, tokens);
};

export const refresh = async (network: Fetch, vault: McpVault, name: string, force = false) => {
  const data = secretsFor(vault, name);
  const grant = data.grant;

  if (!grant) {
    return true;
  }

  if (grant.status !== "ready") {
    return false;
  }

  if (!force && grant.expires > Date.now() + 30_000) {
    return true;
  }

  const current = () => secretsFor(vault, name).grant?.revision === grant.revision;
  putSecrets(vault, name, { ...data, grant: { ...grant, status: "refreshing" } });

  try {
    if (!grant.refresh) {
      throw new Error("Reconnect required");
    }

    const r = grant.registration;

    const next = granted(
      r,
      await refreshAuthorization(r.issuer, {
        ...tokenOptions(network, r),
        refreshToken: grant.refresh,
      }),
    );

    if (!current()) {
      return false;
    }

    vault.putMcpToken(name, next.token);
    putSecrets(vault, name, { ...data, grant: next.grant });

    return true;
  } catch {
    if (current()) {
      putSecrets(vault, name, { ...data, grant: { ...grant, status: "reconnect" } });
    }

    return false;
  }
};

export const revoke = async (network: Fetch, grant: typeof Grant.Type, access: string | null) => {
  const r = grant.registration;
  const token = grant.refresh ?? access;

  if (!r.revoke || !token) {
    return;
  }

  const body = new URLSearchParams({ token, client_id: r.client_id });

  if (r.client_secret) {
    body.set("client_secret", r.client_secret);
  }

  const result = await guarded(network, r.localOrigin)(r.revoke, {
    method: "POST",
    body,
    signal: AbortSignal.timeout(5000),
  });

  await result.body?.cancel();
};
