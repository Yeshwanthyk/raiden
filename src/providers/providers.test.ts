import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { createAI } from "agents/models/pi-ai";
import { Effect, Layer, Result } from "effect";
import { describe, expect, it } from "vitest";
import { openEdge } from "../core/edge.ts";
import { OWNER } from "../home/object.ts";
import { providers, reasonOf, testCall } from "./catalog.ts";
import { loginOf } from "./chatgpt.ts";
import { Login, OFFER } from "./contract.ts";
import type { ModelChoice, ModelsStatus } from "./contract.ts";

const ORIGIN = "https://raiden.test";

const edge = openEdge(Layer.empty);

const settle = <A, E>(effect: Effect.Effect<A, E>) => edge.runPromise(Effect.result(effect));

type Claims = Readonly<Record<string, string | number | Readonly<Record<string, string>>>>;

const segment = (claims: Claims) =>
  btoa(JSON.stringify(claims)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

const jwt = (claims: Claims) => `${segment({ alg: "none" })}.${segment(claims)}.signature`;

const status = async () => {
  const response = await SELF.fetch(`${ORIGIN}/api/models`);

  const body: ModelsStatus = await response.json();

  return body;
};

const putKey = (vendor: string, body: string) =>
  SELF.fetch(`${ORIGIN}/api/models/keys/${vendor}`, { method: "PUT", body });

const choose = async (choice: { provider: string; model: ModelChoice["model"] }) =>
  SELF.fetch(`${ORIGIN}/api/sessions/model-choice/model`, {
    method: "PUT",
    body: JSON.stringify(choice),
  });

describe("models", () => {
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

  it("offers only models its provider catalogs carry", () => {
    const models = createModels();

    models.setProvider(createAI({ binding: env.AI }).provider);

    for (const provider of providers(async () => null)) {
      models.setProvider(provider);
    }

    const missing = OFFER.flatMap(({ provider, models: ids }) =>
      ids
        .filter((id) => models.getModel(provider, id) === undefined)
        .map((id) => `${provider}/${id}`),
    );

    expect(missing).toEqual([]);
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

  it("starts with every provider signed out", async () => {
    expect(await status()).toEqual({
      chatgpt: Login.cases.signed_out.make({}),
      anthropic: "signed_out",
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
});
