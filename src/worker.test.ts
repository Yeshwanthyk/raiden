import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import raiden from "./worker.ts";

const ORIGIN = "https://raiden.test";

const OWNER = "owner@raiden.test";

const ASSERTION = "Cf-Access-Jwt-Assertion";

const PROD = {
  ACCESS_TEAM_DOMAIN: "raiden.cloudflareaccess.com",
  ACCESS_AUD: "0123456789abcdef",
  ACCESS_EMAILS: OWNER,
};

const PATHS = [
  ["/", "GET"],
  ["/api/health", "GET"],
  ["/api/sessions/a/ping", "POST"],
  ["/api/sessions/a/pr", "POST"],
  ["/api/sessions/a/live", "GET"],
] as const;

const principalOf = async (email: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email));

  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const fetchWith = async (vars: Record<string, string>, path: string, init: RequestInit = {}) => {
  const response = await raiden.fetch(new Request(`${ORIGIN}${path}`, init), {
    CF_VERSION_METADATA: env.CF_VERSION_METADATA,
    ASSETS: env.ASSETS,
    Session: env.Session,
    Home: env.Home,
    Box: env.Box,
    Claude: env.Claude,
    AI: env.AI,
    LOADER: env.LOADER,
    FILES: env.FILES,
    BROWSER: env.BROWSER,
    ...vars,
  });

  return { status: response.status, body: await response.text() };
};

describe("Access", () => {
  it("refuses every path when the dev var is set beside a real ACCESS_AUD", async () => {
    for (const [path, method] of PATHS) {
      const answer = await fetchWith({ ...PROD, RAIDEN_DEV: "1", RAIDEN_DEV_EMAIL: OWNER }, path, {
        method,
      });

      expect(answer, path).toStrictEqual({
        status: 500,
        body: "raiden refuses every request: RAIDEN_DEV is set on a Worker that has a real ACCESS_AUD.",
      });
    }
  });

  it("refuses every path when Access isn't set up", async () => {
    for (const vars of [
      {},
      { ACCESS_EMAILS: OWNER },
      { ACCESS_EMAILS: OWNER, ACCESS_AUD: PROD.ACCESS_AUD },
    ]) {
      for (const [path, method] of PATHS) {
        const answer = await fetchWith(vars, path, { method });

        expect(answer.status, `${path} with ${Object.keys(vars).join(",")}`).toBe(500);
        expect(answer.body).toContain("Access isn't set up");
      }
    }
  });

  it("refuses requests with no JWT, a malformed JWT or only the forged email header", async () => {
    const tries = [
      {},
      { [ASSERTION]: "not-a-jwt" },
      { [ASSERTION]: "a.b.c" },
      { "Cf-Access-Authenticated-User-Email": OWNER },
    ];

    for (const headers of tries) {
      for (const [path, method] of PATHS) {
        const answer = await fetchWith(PROD, path, { method, headers });

        expect(answer, `${path} with ${JSON.stringify(headers)}`).toStrictEqual({
          status: 401,
          body: "Sign in to raiden through Cloudflare Access.",
        });
      }
    }
  });

  it("refuses a dev email that isn't allowed", async () => {
    const answer = await fetchWith(
      { RAIDEN_DEV: "1", RAIDEN_DEV_EMAIL: "someone@else.test", ACCESS_EMAILS: OWNER },
      "/api/health",
    );

    expect(answer.status).toBe(401);
  });

  it("admits the dev email and answers health with the version metadata", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/health`);

    expect(response.status).toBe(200);
    const version = env.CF_VERSION_METADATA;

    expect(await response.json()).toStrictEqual({
      name: "raiden",
      version: { id: version.id, tag: version.tag, timestamp: version.timestamp },
      principal: await principalOf(OWNER),
    });
  });

  it("names the signed-in account on health so saved copies bind to it", async () => {
    const dev = await fetchWith(
      { RAIDEN_DEV: "1", RAIDEN_DEV_EMAIL: OWNER, ACCESS_EMAILS: OWNER },
      "/api/health",
    );

    const health = Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Struct({ principal: Schema.optionalKey(Schema.String) })),
    )(dev.body);

    expect(Option.getOrUndefined(health)?.principal).toBe(await principalOf(OWNER));
  });

  it("refuses any API request a page on another origin or site sends", async () => {
    const tries = [
      { method: "GET", path: "/api/vault", headers: { "Sec-Fetch-Site": "same-site" } },
      { method: "GET", path: "/api/vault", headers: { "Sec-Fetch-Site": "cross-site" } },
      { method: "GET", path: "/api/vault", headers: { Origin: "https://preview.raiden.test" } },
      { method: "POST", path: "/api/sessions/a/pr", headers: { "Sec-Fetch-Site": "same-site" } },
      { method: "POST", path: "/api/sessions/a/ship", headers: { "Sec-Fetch-Site": "same-site" } },
      {
        method: "GET",
        path: "/api/sessions/a/pr?all=1",
        headers: { "Sec-Fetch-Site": "same-site" },
      },
      {
        method: "GET",
        path: "/api/sessions/a/changes",
        headers: { "Sec-Fetch-Site": "same-site" },
      },
    ];

    for (const { method, path, headers } of tries) {
      const response = await SELF.fetch(`${ORIGIN}${path}`, { method, headers });

      expect(response.status, `${method} ${path} ${JSON.stringify(headers)}`).toBe(403);
    }
  });

  it("admits the app's own requests and typed navigation", async () => {
    for (const headers of [
      { "Sec-Fetch-Site": "same-origin", Origin: ORIGIN },
      { "Sec-Fetch-Site": "none" },
      {},
    ]) {
      const response = await SELF.fetch(`${ORIGIN}/api/health`, { headers });

      expect(response.status, JSON.stringify(headers)).toBe(200);
    }
  });

  it("refuses an MCP request with no JWT and a cross-site one", async () => {
    const vars = { ...PROD, MCP_ACCESS_AUD: "fedcba9876543210" };

    expect((await fetchWith(vars, "/mcp", { method: "POST", body: "{}" })).status).toBe(401);

    const response = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
      body: "{}",
    });

    expect(response.status).toBe(403);
  });

  it("refuses a cross-site write to the API", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/sessions/a/ping`, {
      method: "POST",
      headers: { Origin: "https://elsewhere.test" },
    });

    expect(response.status).toBe(403);
  });

  it("exposes session debug only on dev stages", async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/sessions/debug-check/debug`);

    expect(response.status).toBe(200);

    const body = await response.json();

    expect(body).toMatchObject({
      session: "debug-check",
      parent: null,
      sandbox: { running: false, servers: [] },
      events: [],
    });
  });
});
