import { SELF } from "cloudflare:test";
import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { PreviewLink, SandboxStatus } from "../protocol/session.ts";
import { portOf, PREVIEW_PARAM, tokensOf, withoutToken } from "./preview.ts";

const APP = "https://raiden.test";

const PREVIEW = "https://preview.raiden.test";

const linkOf = Schema.decodeUnknownOption(Schema.fromJsonString(PreviewLink));

const mint = async (session: string, port = 5173) => {
  const response = await SELF.fetch(`${APP}/api/sessions/${session}/preview-link/${port}`, {
    method: "POST",
  });

  return { status: response.status, link: linkOf(await response.text()) };
};

const statusOf = Schema.decodeUnknownOption(Schema.fromJsonString(SandboxStatus));

const visit = async (url: string, cookie?: string) => {
  const response = await SELF.fetch(url, {
    redirect: "manual",
    headers: cookie === undefined ? {} : { Cookie: cookie },
  });

  return {
    status: response.status,
    location: response.headers.get("Location"),
    cookie: response.headers.get("Set-Cookie"),
    body: await response.text(),
  };
};

describe("preview origin", () => {
  it("allows ports 1024 to 65535 except the container's control port", () => {
    expect(
      ["80", "1023", "1024", "5173", "8080", "65535", "65536", "5173.5", ""].map((port) =>
        Option.getOrUndefined(portOf(port)),
      ),
    ).toStrictEqual([
      undefined,
      undefined,
      1024,
      5173,
      undefined,
      65_535,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("reads the preview token from a cookie header and strips it before the dev server", () => {
    const header = `a=1; ${PREVIEW_PARAM}=t1; b=2; ${PREVIEW_PARAM}=t2`;

    expect(tokensOf(header)).toStrictEqual(["t1", "t2"]);
    expect(withoutToken(header)).toBe("a=1; b=2");
    expect(tokensOf(null)).toStrictEqual([]);
  });

  it("reports the sandbox with no dev server before one is served", async () => {
    const response = await SELF.fetch(`${APP}/api/sessions/pv-status/sandbox`);

    expect(response.status).toBe(200);
    expect(Option.getOrThrow(statusOf(await response.text())).servers).toStrictEqual([]);
    expect(Option.getOrThrow((await mint("pv-status")).link).server).toBeUndefined();
  });

  it("mints a link on the preview host and refuses the control port", async () => {
    const minted = await mint("pv-mint");

    expect(minted.status).toBe(200);
    const url = new URL(Option.getOrThrow(minted.link).url);

    expect(url.origin).toBe(PREVIEW);
    expect(url.pathname).toBe("/api/sessions/pv-mint/preview/5173/");
    expect(url.searchParams.get(PREVIEW_PARAM)).toMatch(/^[0-9a-f]{64}$/u);
    expect((await mint("pv-mint", 8080)).status).toBe(400);
  });

  it("trades the link's token for a cookie scoped to the session, then serves past the gate", async () => {
    const url = new URL(Option.getOrThrow((await mint("pv-trade")).link).url);

    url.searchParams.set("page", "2");
    const traded = await visit(url.href);

    expect(traded.status).toBe(302);
    expect(traded.location).toBe("/api/sessions/pv-trade/preview/5173/?page=2");
    expect(traded.cookie).toContain("Path=/api/sessions/pv-trade/;");
    expect(traded.cookie).toContain("HttpOnly; Secure; SameSite=Lax");

    const cookie = (traded.cookie ?? "").split(";")[0] ?? "";

    const served = await visit(`${PREVIEW}/api/sessions/pv-trade/preview/5173/`, cookie);

    expect(served).toMatchObject({
      status: 404,
      body: '{"error":"This stage has no containers."}',
    });
  });

  it("refuses a preview with no token, a forged token or another session's token", async () => {
    const other = new URL(Option.getOrThrow((await mint("pv-other")).link).url);

    const token = other.searchParams.get(PREVIEW_PARAM) ?? "";

    const tries = [
      await visit(`${PREVIEW}/api/sessions/pv-gate/preview/5173/`),
      await visit(
        `${PREVIEW}/api/sessions/pv-gate/preview/5173/?${PREVIEW_PARAM}=${"0".repeat(64)}`,
      ),
      await visit(`${PREVIEW}/api/sessions/pv-gate/preview/5173/`, `${PREVIEW_PARAM}=${token}`),
      await visit(`${PREVIEW}/api/sessions/pv-gate/preview/5173/?${PREVIEW_PARAM}=${token}`),
    ];

    expect(tries.map((answer) => answer.status)).toStrictEqual([403, 403, 403, 403]);
  });

  it("answers only preview paths on the preview host", async () => {
    for (const path of ["/", "/api/health", "/api/vault", "/api/sessions/pv-only/ping"]) {
      expect((await visit(`${PREVIEW}${path}`)).status, path).toBe(404);
    }

    expect((await visit(`${PREVIEW}/api/sessions/pv-only/preview/8080/`)).status).toBe(404);
  });

  it("never serves a preview from the app host", async () => {
    expect((await visit(`${APP}/api/sessions/pv-app/preview/5173/`)).status).toBe(404);
  });
});
