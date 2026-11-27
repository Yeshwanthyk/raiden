import { SELF } from "cloudflare:test";
import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { PreviewLink, SandboxStatus } from "../protocol/session.ts";
import {
  LINK_LIFE,
  PREVIEW_COOKIE,
  PREVIEW_LIFE,
  PREVIEW_PARAM,
  exchange,
  labelOf,
  portOf,
  previewCookie,
  previewHost,
  previewLink,
  tokensOf,
  withoutToken,
} from "./preview.ts";

const APP = "https://raiden.test";

const ORIGIN = { suffix: ".preview.raiden.test", secret: "raiden-test-preview-secret" };

const linkOf = Schema.decodeUnknownOption(Schema.fromJsonString(PreviewLink));

const mint = async (session: string, port = 5173) => {
  const response = await SELF.fetch(`${APP}/api/sessions/${session}/preview-link/${port}`, {
    method: "POST",
  });

  return { status: response.status, link: linkOf(await response.text()) };
};

const minted = async (session: string, port = 5173) =>
  new URL(Option.getOrThrow((await mint(session, port)).link).url);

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

const pairOf = (header: string | null) => (header ?? "").split(";")[0] ?? "";

const traded = async (session: string) => {
  const url = await minted(session);

  const answer = await visit(url.href);

  return { origin: url.origin, cookie: pairOf(answer.cookie) };
};

const OFF = `{"error":"The sandbox is off; start the preview again."}`;

describe("preview origin", () => {
  it.each([
    { present: true, spent: false, held: false },
    { present: true, spent: false, held: true },
    { present: true, spent: true, held: false },
    { present: true, spent: true, held: true },
    { present: false, spent: false, held: true },
  ])(
    "exchanges a link with present=$present spent=$spent held=$held",
    async ({ present, spent, held }) => {
      const now = 1_800_000_000_000;
      const link = { nonce: "abcd", expires: now + LINK_LIFE };
      const session = "pv-unit";
      const target = 5173;
      const url = new URL(`https://${await previewHost(ORIGIN, session, target)}/nested?a=1&a=2`);
      const clean = url.href;
      url.searchParams.append(PREVIEW_PARAM, "one");
      url.searchParams.append(PREVIEW_PARAM, "two");
      const spends: Array<[string, number]> = [];
      const result = await exchange(
        ORIGIN,
        {
          kind: "admitted",
          session,
          target,
          held,
          link: present ? Option.some(link) : Option.none(),
        },
        url,
        now,
        (nonce, expires) => {
          spends.push([nonce, expires]);
          return !spent;
        },
      );
      expect(spends).toStrictEqual(present ? [[link.nonce, link.expires]] : []);
      if (!(result instanceof Response)) {
        expect({ spent, held }).toStrictEqual({ spent: true, held: false });
        expect(result).toMatchObject({
          status: 403,
          message: "This preview link was already used; open the preview from raiden again.",
        });
        return;
      }
      expect(!spent || held).toBe(true);
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe(clean);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
      expect(result.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(result.headers.get("Set-Cookie")).toBe(
        present && !spent ? await previewCookie(ORIGIN, session, target, now) : null,
      );
    },
  );

  it.each([
    "sessions/pv-parity/preview-link/5173",
    "boxes/box_0123456789ab/preview-link/5173",
    "boxes/box_0123456789ac/app-link",
  ])("preserves the same redirect and replay policy at %s", async (route) => {
    const mintResponse = await SELF.fetch(`${APP}/api/${route}`, { method: "POST" });
    expect(mintResponse.status).toBe(200);
    const decode = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }));
    const url = new URL(decode(await mintResponse.json()).url);
    url.pathname = "/nested/path";
    url.searchParams.append("page", "2");
    const first = await SELF.fetch(url.href, { redirect: "manual" });
    expect(first.status).toBe(302);
    const cookie = pairOf(first.headers.get("Set-Cookie"));
    expect(cookie).toMatch(/^__Host-raiden_preview=/u);
    const location = `${url.origin}/nested/path?page=2`;
    expect(first.headers.get("Location")).toBe(location);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(first.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await visit(url.href)).toMatchObject({
      status: 403,
      cookie: null,
      body: '{"error":"This preview link was already used; open the preview from raiden again."}',
    });
    expect(await visit(url.href, cookie)).toMatchObject({ status: 302, location, cookie: null });
    url.searchParams.set(PREVIEW_PARAM, "invalid");
    expect(await visit(url.href, cookie)).toMatchObject({ status: 302, location, cookie: null });
  });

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

  it("reads the preview cookie from a cookie header and strips it before the dev server", () => {
    const header = `a=1; ${PREVIEW_COOKIE}=t1; b=2; ${PREVIEW_COOKIE}=t2; raiden_preview=t3`;

    expect(tokensOf(header)).toStrictEqual(["t1", "t2"]);
    expect(withoutToken(header)).toBe("a=1; b=2; raiden_preview=t3");
    expect(tokensOf(null)).toStrictEqual([]);
  });

  it("reports the sandbox with no dev server before one is served", async () => {
    const response = await SELF.fetch(`${APP}/api/sessions/pv-status/sandbox`);

    expect(response.status).toBe(200);
    expect(Option.getOrThrow(statusOf(await response.text())).servers).toStrictEqual([]);
    expect(Option.getOrThrow((await mint("pv-status")).link).server).toBeUndefined();
  });

  it("reports no setup before one ran, and refuses to run one before the repository is ready", async () => {
    const status = await SELF.fetch(`${APP}/api/sessions/pv-setup/sandbox`);

    const run = await SELF.fetch(`${APP}/api/sessions/pv-setup/setup`, { method: "POST" });

    expect(Option.getOrThrow(statusOf(await status.text())).setup).toBeNull();
    expect({ status: run.status, body: await run.text() }).toStrictEqual({
      status: 409,
      body: '{"error":"Another command or a pull holds the workspace; try again when it ends."}',
    });
  });

  it("mints a link on an origin of its own for each session and port, and refuses the control port", async () => {
    const url = await minted("pv-mint");

    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe(`${await labelOf("pv-mint")}-5173.preview.raiden.test`);
    expect(url.pathname).toBe("/");
    expect(url.searchParams.get(PREVIEW_PARAM)).toMatch(
      /^pv-mint\.5173\.\d+\.[0-9a-f]{32}\.[0-9a-f]{64}$/u,
    );
    expect(
      new Set([
        url.origin,
        (await minted("pv-mint", 5174)).origin,
        (await minted("pv-mint-b")).origin,
      ]).size,
    ).toBe(3);
    expect((await mint("pv-mint", 8080)).status).toBe(400);
  });

  it("trades the link once for a host-only cookie, then serves past the gate", async () => {
    const url = await minted("pv-trade");

    url.searchParams.set("page", "2");
    const first = await visit(url.href);

    expect(first.status).toBe(302);
    expect(first.location).toBe(`${url.origin}/?page=2`);
    expect(first.cookie).toMatch(
      new RegExp(
        `^${PREVIEW_COOKIE}=pv-trade\\.5173\\.\\d+\\.[0-9a-f]{64}; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$`,
        "u",
      ),
    );

    const cookie = pairOf(first.cookie);

    expect(await visit(`${url.origin}/`, cookie)).toMatchObject({
      status: 503,
      body: OFF,
    });
    expect(await visit(url.href)).toMatchObject({
      status: 403,
      body: '{"error":"This preview link was already used; open the preview from raiden again."}',
    });
    expect(await visit(url.href, cookie)).toMatchObject({
      status: 302,
      location: `${url.origin}/?page=2`,
      cookie: null,
    });
  });

  it("sends every path on a preview origin to the dev server, never to the app", async () => {
    const at = await traded("pv-only");

    for (const path of ["/", "/api/health", "/api/vault", "/api/sessions/pv-only/ping"]) {
      expect(await visit(`${at.origin}${path}`, at.cookie), path).toMatchObject({
        status: 503,
        body: OFF,
      });
      expect((await visit(`${at.origin}${path}`)).status, path).toBe(403);
    }
  });

  it("answers another site's page only when it navigates to the preview", async () => {
    const at = await traded("pv-site");

    const ask = async (site: string, mode: string) => {
      const response = await SELF.fetch(`${at.origin}/`, {
        headers: { Cookie: at.cookie, "Sec-Fetch-Site": site, "Sec-Fetch-Mode": mode },
      });

      return `${site} ${mode} ${response.status}`;
    };

    expect([
      await ask("same-site", "cors"),
      await ask("same-site", "no-cors"),
      await ask("cross-site", "cors"),
      await ask("same-site", "navigate"),
      await ask("same-origin", "cors"),
      await ask("none", "navigate"),
    ]).toStrictEqual([
      "same-site cors 403",
      "same-site no-cors 403",
      "cross-site cors 403",
      "same-site navigate 503",
      "same-origin cors 503",
      "none navigate 503",
    ]);
  });

  it("refuses a missing, forged, expired or misplaced link or cookie", async () => {
    const url = await minted("pv-gate");

    const token = url.searchParams.get(PREVIEW_PARAM) ?? "";

    const other = await traded("pv-gate-other");

    const at = (path: string) => `${url.origin}${path}`;

    const stale = new URL(await previewLink(ORIGIN, "pv-gate", 5173, Date.now() - LINK_LIFE - 1));

    const wrong = new URL(
      await previewLink({ ...ORIGIN, secret: "another-secret" }, "pv-gate", 5173, Date.now()),
    );

    const elsewhere = await minted("pv-gate", 5174);

    const old = pairOf(await previewCookie(ORIGIN, "pv-gate", 5173, Date.now() - PREVIEW_LIFE - 1));

    const tries = {
      none: await visit(at("/")),
      forged: await visit(
        at(`/?${PREVIEW_PARAM}=${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`),
      ),
      stale: await visit(stale.href),
      wrong: await visit(wrong.href),
      port: await visit(
        at(`/?${PREVIEW_PARAM}=${elsewhere.searchParams.get(PREVIEW_PARAM) ?? ""}`),
      ),
      session: await visit(at("/"), other.cookie),
      cookie: await visit(at("/"), old),
      unknown: await visit(`https://0000000000000000-5173.preview.raiden.test/`),
      control: await visit(`https://${await labelOf("pv-gate")}-8080.preview.raiden.test/`),
    };

    expect(
      Object.fromEntries(Object.entries(tries).map(([name, answer]) => [name, answer.status])),
    ).toStrictEqual({
      none: 403,
      forged: 403,
      stale: 403,
      wrong: 403,
      port: 403,
      session: 403,
      cookie: 403,
      unknown: 403,
      control: 404,
    });
    expect((await visit(url.href)).status).toBe(302);
  });

  it("gives the app target a host no port can take, and a session refuses it", async () => {
    const id = "pv-app-target";

    const host = await previewHost(ORIGIN, id, "app");

    expect(host).toBe(`${await labelOf(id)}-app.preview.raiden.test`);
    expect(Option.isNone(portOf("app"))).toBe(true);

    const link = await previewLink(ORIGIN, id, "app", Date.now());

    const cookie = pairOf(await previewCookie(ORIGIN, id, "app", Date.now()));

    const port = pairOf(await previewCookie(ORIGIN, id, 5173, Date.now()));

    const refused = {
      status: 404,
      cookie: null,
      body: '{"error":"A session has no app preview."}',
    };

    expect(await visit(link)).toMatchObject(refused);
    expect(await visit(`https://${host}/`, cookie)).toMatchObject(refused);
    expect((await visit(`https://${host}/`, port)).status).toBe(403);
    expect((await visit(`https://${await previewHost(ORIGIN, id, 5173)}/`, cookie)).status).toBe(
      403,
    );
  });

  it("never serves a preview from the app host", async () => {
    const url = await minted("pv-app");

    const answer = await visit(
      `${APP}/?${PREVIEW_PARAM}=${url.searchParams.get(PREVIEW_PARAM) ?? ""}`,
    );

    expect(answer.cookie).toBeNull();
    expect(answer.body).not.toContain(OFF);
  });
});
