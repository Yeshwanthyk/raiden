import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { createAI } from "agents/models/pi-ai";
import { Effect, Fiber, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";
import { openEdge } from "../core/edge.ts";
import { OWNER } from "../home/object.ts";
import { devOnly } from "../access/contract.ts";
import { providers, reasonOf, refusedKey, testCall, viaCloudWhenTurnedAway } from "./catalog.ts";
import { afterRenew, ChatGptFailed, loginOf, poll, REACH_TIMEOUT_MS, renew } from "./chatgpt.ts";
import type { ChatGptLogin, Fetch } from "./chatgpt.ts";
import { Egress } from "./egress.ts";
import { waitForContainer } from "./readiness.ts";
import {
  DEFAULT_MODEL,
  Effort,
  effortFor,
  Login,
  modelNamed,
  offered,
  OFFER,
  Provider,
} from "./contract.ts";
import type { ModelChoice, ModelsStatus } from "./contract.ts";

const ORIGIN = "https://raiden.test";

const edge = openEdge(Layer.empty);

const settle = <A, E>(effect: Effect.Effect<A, E>) => edge.runPromise(Effect.result(effect));

type Claims = Readonly<Record<string, string | number | Readonly<Record<string, string>>>>;

const segment = (claims: Claims) =>
  btoa(JSON.stringify(claims)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

const jwt = (claims: Claims) => `${segment({ alg: "none" })}.${segment(claims)}.signature`;

const catalog = () => {
  const models = createModels();

  models.setProvider(createAI({ binding: env.AI }).provider);

  for (const provider of providers(async () => null)) {
    models.setProvider(provider);
  }

  return models;
};

const status = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/models`);

  const body: ModelsStatus = await response.json();

  return body;
};

const putKey = (vendor: string, body: string) =>
  SELF.fetch(`${ORIGIN}/api/models/keys/${vendor}`, { method: "PUT", body });

const LOGIN = {
  accessToken: "access-1",
  refreshToken: "refresh-1",
  idToken: "id-1",
  accountId: "acct-1",
  expiresAt: 2_000_000_000_000,
} satisfies ChatGptLogin;

const DEVICE = { deviceAuthId: "device-1", userCode: "ABCD-1234", intervalMs: 5000 };

const answering = (status: number, body: string) => {
  const fetch: Fetch = async () => new Response(body, { status });

  return fetch;
};

const refusal = (status: number, code: string) =>
  new ChatGptFailed({ step: "refresh", kind: "refused", reason: code, status, code });

const choose = async (choice: { provider: string; model: ModelChoice["model"] }) =>
  SELF.fetch(`${ORIGIN}/api/sessions/model-choice/model`, {
    method: "PUT",
    body: JSON.stringify(choice),
  });

const away = async () =>
  new Response("<html>Unable to load site</html>", {
    status: 403,
    headers: { "content-type": "text/html; charset=UTF-8" },
  });

const noImage = async () => {
  throw new Error("no image");
};

describe("models", () => {
  it("never reaches a real model or API host from a test", async () => {
    const hosts = [
      "https://chatgpt.com/backend-api/codex/responses",
      "https://api.openai.com/v1/responses",
      "https://opencode.ai/zen/go/v1/chat/completions",
      "https://api.github.com/user",
    ];

    const statuses = await Promise.all(
      hosts.map(async (url) => (await fetch(url, { method: "POST", body: "{}" })).status),
    );

    expect(statuses).toStrictEqual(hosts.map(() => 421));
  });

  it("reads the vendor's message out of a refusal body", () => {
    expect(
      reasonOf(
        '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_1"}',
      ),
    ).toBe("401 invalid x-api-key");
    expect(reasonOf('401: {"type":"authentication_error","message":"Invalid credential"}')).toBe(
      "401 Invalid credential",
    );
    expect(reasonOf("fetch failed")).toBe("fetch failed");
  });

  it("sends a request ChatGPT turned away over the backup route, and says when that failed", async () => {
    const rescued = await viaCloudWhenTurnedAway(away, async () => new Response("ok"))("https://x");

    expect(await rescued.text()).toBe("ok");

    const stuck = await viaCloudWhenTurnedAway(away, noImage)("https://x");

    expect(stuck.status).toBe(403);
    expect(await stuck.json()).toEqual({
      error: { message: "ChatGPT blocked this request, and the backup route failed: no image" },
    });
  });

  it("names a model by provider and id, or by id alone when only one provider has it", () => {
    expect(modelNamed(" gpt-6.2-sol ")).toEqual({
      ok: true,
      choice: { provider: "chatgpt", model: "gpt-6.2-sol" },
    });
    expect(modelNamed("claude/claude-opus-5-5")).toEqual({
      ok: true,
      choice: { provider: "claude", model: "claude-opus-5-5" },
    });
    expect(modelNamed("claude-opus-5-5")).toMatchObject({
      ok: false,
      choices: ["anthropic/claude-opus-5-5", "claude/claude-opus-5-5"],
    });
    expect(modelNamed("cloudflare/@cf/zai-org/glm-5.3")).toMatchObject({ ok: true });
    expect(modelNamed("chatgpt/gpt-1")).toMatchObject({
      ok: false,
      reason: "Unknown model: chatgpt/gpt-1",
    });
  });

  it("keeps the default available and includes current choices across providers", () => {
    expect(offered(DEFAULT_MODEL.provider, DEFAULT_MODEL.id)).toBe(true);
    expect(OFFER.map(({ provider }) => provider).toSorted()).toEqual(Provider.literals.toSorted());
    expect(modelNamed("gpt-6.3-astra")).toEqual({
      ok: true,
      choice: { provider: "chatgpt", model: "gpt-6.3-astra" },
    });
    expect(offered("opencode-go", "glm-5.4")).toBe(true);
    expect(offered("opencode-go", "kimi-k3.1-pro")).toBe(true);
    expect(offered("cloudflare", "@cf/zai-org/glm-5.3-flash")).toBe(false);

    for (const { models } of OFFER) {
      expect(models.length).toBeGreaterThan(0);
      expect(new Set(models.map(({ id }) => id)).size).toBe(models.length);

      for (const { id, efforts } of models) {
        expect(id).not.toMatch(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u);
        expect(efforts.length).toBeGreaterThan(0);
      }
    }
  });

  it("offers only models its provider catalogs carry", () => {
    const models = catalog();

    const missing = OFFER.flatMap(({ provider, models: ids }) =>
      ids
        .filter(({ id }) => models.getModel(provider, id) === undefined)
        .map(({ id }) => `${provider}/${id}`),
    );

    expect(missing).toEqual([]);
  });

  it("offers each model the efforts its catalog says it takes", () => {
    const models = catalog();

    const listed = OFFER.flatMap(({ provider, models: ids }) =>
      ids.map(({ id, efforts }) => [`${provider}/${id}`, efforts]),
    );

    const taken = OFFER.flatMap(({ provider, models: ids }) =>
      ids.map(({ id }) => {
        const model = models.getModel(provider, id);

        return [
          `${provider}/${id}`,
          model === undefined
            ? []
            : getSupportedThinkingLevels(model).filter((level) =>
                Effort.literals.some((each) => each === level),
              ),
        ];
      }),
    );

    expect(listed).toEqual(taken);
  });

  it("offers the newest of every Claude family the catalog carries", () => {
    const models = catalog();

    for (const provider of ["anthropic", "claude"] as const) {
      const newest = ["fable", "opus", "sonnet", "haiku"].map((family) =>
        models
          .getModels(provider)
          .map(({ id }) => id)
          .filter((id) => id.startsWith(`claude-${family}-`) && !/\d{8}$/u.test(id))
          .toSorted()
          .at(-1),
      );

      expect(newest.filter((id) => id === undefined || !offered(provider, id))).toEqual([]);
    }
  });

  it("runs a model on the asked effort, or the nearest it takes", () => {
    expect(effortFor("claude", "claude-fable-5-2", "xhigh")).toBe("xhigh");
    expect(effortFor("opencode-go", "kimi-k3", "low")).toBe("max");
    expect(effortFor("claude", "claude-haiku-4-5", "max")).toBe("high");
    expect(effortFor("cloudflare", "@cf/qwen/qwen3.8-27b", "high")).toBe("xhigh");
    expect(effortFor("chatgpt", "gpt-6.2-sol")).toBe("medium");
  });

  it("reads the account and expiry out of ChatGPT tokens", async () => {
    const tokens = {
      access_token: jwt({ exp: 2_000_000_000 }),
      id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } }),
      refresh_token: "refresh-1",
    };

    const login = await settle(loginOf("sign-in", tokens));

    expect(Result.isSuccess(login) && login.success).toMatchObject({
      accountId: "acct-1",
      expiresAt: 2_000_000_000_000,
      refreshToken: "refresh-1",
    });

    const bare = await settle(loginOf("sign-in", { ...tokens, id_token: jwt({}) }));

    expect(Result.isFailure(bare) && bare.failure.refusal).toBe(
      "ChatGPT sign-in failed: the tokens name no account or expiry.",
    );
  });

  it("uses one regional Bedrock key for Claude and GPT-OSS, keeps secrets private and supports removal", async () => {
    const body = {
      key: "bedrock-fixture-only",
      region: "us-west-2",
    };

    for (const region of ["us-west-2.example.com", "us-west-2@evil", "http://localhost"]) {
      expect((await putKey("bedrock", JSON.stringify({ ...body, region }))).status).toBe(400);
    }

    const connected = await putKey("bedrock", JSON.stringify(body));
    const response = await connected.text();
    expect(response).not.toContain(body.key);
    expect(connected.status, response).toBe(200);
    expect(await status()).toMatchObject({
      bedrock: "active",
      bedrockRegion: body.region,
    });
    const denied = await putKey("bedrock", JSON.stringify({ ...body, key: "other-secret" }));
    expect(denied.status).toBe(422);
    expect(await denied.text()).not.toContain("other-secret");
    const home = env.Home.getByName(OWNER);
    const configured = createModels();

    for (const provider of providers(async (id) => home.modelKey(id))) {
      configured.setProvider(provider);
    }

    const model = configured.getModel("bedrock", "global.anthropic.claude-sonnet-5");
    expect.assert(model !== undefined);

    const turn = await configured.completeSimple(model, {
      messages: [{ role: "user", content: "regional turn", timestamp: Date.now() }],
    });

    expect(turn.stopReason).toBe("stop");
    expect(turn.content).toMatchObject([{ type: "text", text: "Answer: regional turn" }]);
    const other = configured.getModel("bedrock", "openai.gpt-oss-20b-1:0");
    expect.assert(other !== undefined);

    const again = await configured.completeSimple(other, {
      messages: [{ role: "user", content: "another model", timestamp: Date.now() }],
    });

    expect(again.content).toMatchObject([{ type: "text", text: "Second model" }]);
    await SELF.fetch(`${ORIGIN}/api/models/keys/bedrock`, { method: "DELETE" });
    expect(await home.modelKey("bedrock")).toBeNull();
    expect((await status()).bedrockRegion).toBeUndefined();
  });

  it("keeps the host loopback out of deployed providers", async () => {
    expect((await putKey("ollama", JSON.stringify({ key: "qwen3" }))).status).toBe(409);
  });

  it("starts with every provider signed out", async () => {
    expect(await status()).toEqual({
      chatgpt: Login.cases.signed_out.make({}),
      anthropic: "signed_out",
      claude: "signed_out",
      "opencode-go": "signed_out",
    });
  });

  it("refuses a subscription token before any network call and stores nothing", async () => {
    const token = "sk-ant-oat01-not-a-real-token";

    const refused = await settle(testCall("anthropic", token));

    expect(Result.isFailure(refused) && refused.failure._tag).toBe("KeyRefused");

    const response = await putKey("anthropic", JSON.stringify({ key: token }));

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error:
        "Anthropic refused the key: that's a subscription token; paste an API key (sk-ant-api…)",
    });
    expect((await status()).anthropic).toBe("signed_out");

    const stored = await runInDurableObject(env.Home.getByName(OWNER), (_, state) =>
      state.storage.sql.exec("SELECT COUNT(*) AS n FROM vault_keys").one(),
    );

    expect(stored).toEqual({ n: 0 });
  });

  it("refuses a malformed key body and an unknown vendor", async () => {
    expect((await putKey("anthropic", "{}")).status).toBe(400);
    expect((await putKey("anthropic", JSON.stringify({ key: " padded " }))).status).toBe(400);
    expect((await putKey("openai", JSON.stringify({ key: "sk-x" }))).status).toBe(404);
  });

  it("refuses a model raiden doesn't offer and a provider that isn't signed in", async () => {
    expect((await choose({ provider: "cloudflare", model: "@cf/unknown/model" })).status).toBe(400);
    expect((await choose({ provider: "openai", model: "gpt-6-astra" })).status).toBe(400);

    const locked = await choose({ provider: "chatgpt", model: "gpt-6-astra" });

    expect(locked.status).toBe(409);
    expect(await locked.text()).toContain("ChatGPT isn't signed in.");
  });

  it("gives up on a ChatGPT request that never answers and aborts it", async () => {
    const aborted: Array<string> = [];

    const hanging: Fetch = async (input, init) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => {
            aborted.push(input);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });

    const renewed = await settle(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(renew(hanging, LOGIN));

        yield* TestClock.adjust(REACH_TIMEOUT_MS);

        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(Result.isFailure(renewed) && renewed.failure).toMatchObject({
      kind: "unreached",
      reason: "no answer in 15 seconds",
    });
    expect(Result.isFailure(renewed) && renewed.failure.transient).toBe(true);
    expect(aborted).toEqual(["https://auth.openai.com/oauth/token"]);
  });

  it("keeps polling a device flow through outages and stops on a definite refusal", async () => {
    const outcomes = await Promise.all(
      [
        answering(403, '{"error":{"code":"deviceauth_authorization_pending"}}'),
        answering(503, "{}"),
        answering(429, '{"error":"slow_down"}'),
        answering(400, '{"error":"slow_down"}'),
        async () => {
          throw new TypeError("fetch failed");
        },
        answering(400, '{"error":"expired_token"}'),
      ].map(async (fetch) => settle(poll(fetch, DEVICE))),
    );

    expect(
      outcomes.map((outcome) =>
        Result.isSuccess(outcome) ? outcome.success : outcome.failure.transient,
      ),
    ).toEqual(["pending", true, true, true, true, false]);
  });

  it("signs out only on a revoked refresh and keeps a re-login's token", () => {
    const now = 1000;
    const live = { value: LOGIN, status: "active" } as const;
    const fresh = { ...LOGIN, accessToken: "access-2", refreshToken: "refresh-2" };

    expect(afterRenew(LOGIN, Result.succeed(fresh), live, now)).toEqual({
      token: "access-2",
      store: fresh,
      revoke: false,
    });

    for (const failure of [
      refusal(500, "server_error"),
      refusal(429, "rate_limited"),
      new ChatGptFailed({ step: "refresh", kind: "unreached", reason: "fetch failed" }),
    ]) {
      expect(afterRenew(LOGIN, Result.fail(failure), live, now)).toEqual({
        token: "access-1",
        store: undefined,
        revoke: false,
      });
      expect(afterRenew({ ...LOGIN, expiresAt: 0 }, Result.fail(failure), live, now).revoke).toBe(
        false,
      );
    }

    for (const failure of [refusal(400, "invalid_grant"), refusal(401, "token_expired")]) {
      expect(afterRenew(LOGIN, Result.fail(failure), live, now)).toEqual({
        token: null,
        store: undefined,
        revoke: true,
      });
    }

    expect(refusal(400, "invalid_request").revoked).toBe(false);

    const relogged = { value: fresh, status: "active" } as const;

    expect(afterRenew(LOGIN, Result.fail(refusal(401, "x")), relogged, now)).toEqual({
      token: "access-2",
      store: undefined,
      revoke: false,
    });
    expect(afterRenew(LOGIN, Result.succeed(LOGIN), undefined, now).token).toBeNull();
  });

  it("calls a key refused only when the vendor answers 401 or 403", () => {
    expect(refusedKey("401 invalid x-api-key")).toBe(true);
    expect(refusedKey("403 Forbidden")).toBe(true);
    expect(refusedKey("fetch failed")).toBe(false);
    expect(refusedKey("Request was aborted.")).toBe(false);
    expect(refusedKey("429 rate limited")).toBe(false);
  });

  it("stores no setup token on a deploy without the Claude container", async () => {
    const response = await putKey("claude", JSON.stringify({ key: "sk-ant-oat01-untested" }));

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error:
        "Claude didn't finish the test call (501 This deploy has no Claude container.). Try again.",
    });
    expect((await status()).claude).toBe("signed_out");
  });

  it("opens the secrets scan only on local dev and the dev stage", () => {
    expect(devOnly({ RAIDEN_DEV: "1" })).toBe(true);
    expect(devOnly({ RAIDEN_STAGE: "dev" })).toBe(true);
    expect(devOnly({})).toBe(false);
    expect(devOnly({ RAIDEN_DEV: "0", RAIDEN_STAGE: "prod" })).toBe(false);
  });
});

const egressWith = (state: DurableObjectState, fetch: Fetcher["fetch"]) =>
  new Egress(state, env, {
    running: true,
    images: {},
    start: () => {
      throw new Error("The fixture port is already running.");
    },
    getTcpPort: () => ({ fetch }),
    setInactivityTimeout: () => Promise.resolve(),
  });

const egressId = (name: string) => {
  if (env.Egress === undefined) {
    throw new Error("The contract worker has no Egress binding.");
  }

  return env.Egress.getByName(name);
};

describe("Egress readiness", () => {
  it("waits 250 ms after each 503 before forwarding the request", async () => {
    await runInDurableObject(egressId("backoff"), async (_, state) => {
      vi.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });

      try {
        const calls: Array<[string, number]> = [];

        const egress = egressWith(state, async (input) => {
          const path = new URL(String(input)).pathname;

          calls.push([path, Date.now()]);

          return calls.length < 3 ? new Response(null, { status: 503 }) : new Response("ready");
        });

        const answer = egress.chatgpt({}, new ArrayBuffer(0));

        await vi.advanceTimersByTimeAsync(249);
        expect(calls).toEqual([["/health", 0]]);
        await vi.advanceTimersByTimeAsync(250);
        expect(calls).toEqual([
          ["/health", 0],
          ["/health", 250],
        ]);
        await vi.advanceTimersByTimeAsync(1);
        expect(calls).toEqual([
          ["/health", 0],
          ["/health", 250],
          ["/health", 500],
          ["/chatgpt", 500],
        ]);
        expect(await (await answer).text()).toBe("ready");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("bounds a silent probe by the startup deadline and recovers on the same instance", async () => {
    await runInDurableObject(egressId("recovery"), async (_, state) => {
      vi.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });

      try {
        const silent = Promise.withResolvers<Response>();
        const calls: Array<[string, number]> = [];
        let signal: AbortSignal | null | undefined;

        const egress = egressWith(state, async (input, init) => {
          calls.push([new URL(String(input)).pathname, Date.now()]);

          if (calls.length === 1) {
            return new Response(null, { status: 503 });
          }

          if (calls.length === 2) {
            signal = init?.signal;

            return silent.promise;
          }

          return new Response("recovered");
        });

        let failure: unknown;

        const first = (async () => {
          try {
            await egress.chatgpt({}, new ArrayBuffer(0));
          } catch (error) {
            failure = error;
          }
        })();

        await vi.advanceTimersByTimeAsync(29_999);
        expect(failure).toBeUndefined();
        expect(calls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(failure).toEqual(new Error("Egress container did not become ready in time."));
        expect(signal?.aborted).toBe(true);
        await first;

        const next = await egress.chatgpt({}, new ArrayBuffer(0));

        expect(await next.text()).toBe("recovered");
        expect(calls).toEqual([
          ["/health", 0],
          ["/health", 250],
          ["/health", 30_000],
          ["/chatgpt", 30_000],
        ]);
        silent.resolve(new Response("late"));
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("does not let the final 503 backoff outlive the startup deadline", async () => {
    await runInDurableObject(egressId("last-backoff"), async (_, state) => {
      vi.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });

      try {
        const health = Promise.withResolvers<Response>();

        const egress = egressWith(state, () => health.promise);

        const answer = egress.chatgpt({}, new ArrayBuffer(0)).then(
          () => 0,
          () => Date.now(),
        );

        await vi.advanceTimersByTimeAsync(29_900);
        health.resolve(new Response(null, { status: 503 }));
        await vi.advanceTimersByTimeAsync(350);
        expect(await answer).toBe(30_000);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

it("does not retry a non-Error probe rejection under Claude's policy", async () => {
  const refused = Promise.withResolvers<Response>();
  const failure = { reason: "port unavailable" };
  const port = { fetch: () => refused.promise };

  const pending = waitForContainer(port, "http://claude/health", 30_000);

  refused.reject(failure);
  await expect(pending).rejects.toBe(failure);
});
