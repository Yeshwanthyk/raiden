import { openAICodexResponsesApi } from "@earendil-works/pi-ai/api/openai-codex-responses.lazy";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import type { Provider } from "@earendil-works/pi-ai/models";
import type { FetchFunction, ProviderStreams } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { OPENAI_CODEX_MODELS } from "@earendil-works/pi-ai/providers/openai-codex.models";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { Effect, Option, Schema } from "effect";
import type { Bridges } from "./bridges.ts";
import { claudeVendor } from "./claude/vendor.ts";
import { bedrockAuth, bedrockProvider, checkBedrock, ollamaProvider } from "./inference.ts";
import { CHATGPT_BLOCKED, Vendor } from "./contract.ts";

type Resolve = () => Promise<string | null>;

export const refusedKey = (reason: string) => /^(?:401|403)\b/u.test(reason);

const VENDORS = {
  anthropic: {
    name: "Anthropic",
    credential: "Anthropic API key",
    provider: () => anthropicProvider(),
    test: "claude-haiku-4-5",
    timeoutMs: 20_000,
    mistaken: (key: string) =>
      key.includes("sk-ant-oat")
        ? "that's a subscription token; paste an API key (sk-ant-api…)"
        : undefined,
    refused: refusedKey,
  },
  claude: claudeVendor,
  bedrock: {
    name: "Amazon Bedrock",
    credential: "Bedrock API key",
    provider: bedrockProvider,
    test: checkBedrock,
    timeoutMs: 30_000,
    mistaken: () => undefined,
    refused: refusedKey,
  },
  ollama: {
    name: "Ollama",
    credential: "Ollama model",
    provider: ollamaProvider,
    test: "local",
    timeoutMs: 90_000,
    mistaken: (key: string) =>
      /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/u.test(key)
        ? undefined
        : "Enter an installed Ollama model tag.",
    refused: refusedKey,
  },
  "opencode-go": {
    name: "OpenCode Go",
    credential: "OpenCode Go API key",
    provider: opencodeGoProvider,
    test: "deepseek-v4.1-flash",
    timeoutMs: 20_000,
    mistaken: () => undefined,
    refused: refusedKey,
  },
} as const satisfies Record<
  Vendor,
  {
    name: string;
    credential: string;
    provider: (bridges: Bridges) => Provider;
    test: string | typeof checkBedrock;
    timeoutMs: number;
    mistaken: (key: string) => string | undefined;
    refused: (reason: string) => boolean;
  }
>;

const TEST_MAX_TOKENS = 16;

export class KeyRefused extends Schema.TaggedError<KeyRefused>()("KeyRefused", {
  vendor: Schema.String,
  reason: Schema.String,
}) {
  get refusal() {
    return `${this.vendor} refused the key: ${this.reason}`;
  }
}

export class TestUnfinished extends Schema.TaggedError<TestUnfinished>()("TestUnfinished", {
  vendor: Schema.String,
  reason: Schema.String,
}) {
  get refusal() {
    return `${this.vendor} didn't finish the test call (${this.reason}). Try again.`;
  }
}

const vendorMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
      Schema.Struct({ message: Schema.String }),
    ]),
  ),
);

export const reasonOf = (raw: string) => {
  const start = raw.indexOf("{");

  return Option.match(vendorMessage(raw.slice(start)), {
    onNone: () => raw,
    onSome: (body) =>
      [
        raw.slice(0, start).replace(/[:\s]+$/u, ""),
        "error" in body ? body.error.message : body.message,
      ]
        .filter((part) => part !== "")
        .join(" "),
  });
};

const keyed = (provider: Provider, name: string, resolve: Resolve) =>
  ({
    ...provider,
    auth: {
      apiKey: {
        name,
        resolve: async () => {
          const key = await resolve();

          if (key === null) {
            return undefined;
          }

          const auth = provider.id === "bedrock" ? bedrockAuth(key) : { apiKey: key };

          return auth === undefined ? undefined : { auth, source: "the raiden vault" };
        },
      },
    },
  }) satisfies Provider;

export const viaCloudWhenTurnedAway = (direct: FetchFunction, cloud: FetchFunction | undefined) => {
  if (cloud === undefined) {
    return direct;
  }

  return (async (input, init) => {
    const first = await direct(input, init);

    const html = first.headers.get("content-type")?.includes("text/html") === true;

    if (first.status !== 403 || !html) {
      return first;
    }

    await first.body?.cancel();

    try {
      return await cloud(input, init);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      return Response.json(
        { error: { message: `${CHATGPT_BLOCKED}, and the backup route failed: ${reason}` } },
        { status: 403 },
      );
    }
  }) satisfies FetchFunction;
};

const sse = (api: ProviderStreams, customFetch: FetchFunction) =>
  ({
    ...api,
    stream: (model, context, given) =>
      api.stream(model, context, { ...given, transport: "sse", fetch: customFetch }),
    streamSimple: (model, context, given) =>
      api.streamSimple(model, context, { ...given, transport: "sse", fetch: customFetch }),
  }) satisfies ProviderStreams;

export const chatgpt = (resolve: Resolve, cloud?: FetchFunction) =>
  keyed(
    createProvider({
      id: "chatgpt",
      name: "ChatGPT",
      baseUrl: "https://chatgpt.com/backend-api",
      auth: { apiKey: { name: "ChatGPT sign-in", resolve: async () => undefined } },
      models: Object.values(OPENAI_CODEX_MODELS).map((model) => ({
        ...model,
        provider: "chatgpt",
      })),
      api: sse(
        openAICodexResponsesApi(),
        viaCloudWhenTurnedAway((input, init) => fetch(input, init), cloud),
      ),
    }),
    "ChatGPT sign-in",
    resolve,
  );

export const vendor = (id: Vendor, resolve: Resolve, bridges: Bridges = {}) =>
  keyed(VENDORS[id].provider(bridges), VENDORS[id].credential, resolve);

export const providers = (
  resolve: (provider: string) => Promise<string | null>,
  cloud?: FetchFunction,
  bridges?: Bridges,
) => [
  chatgpt(async () => resolve("chatgpt"), cloud),
  ...Vendor.literals.map((id) => vendor(id, async () => resolve(id), bridges)),
];

export const testCall = Effect.fnUntraced(function* (id: Vendor, key: string, bridges?: Bridges) {
  const { name, test, timeoutMs, mistaken, refused } = VENDORS[id];

  const mistake = mistaken(key);

  if (mistake !== undefined) {
    return yield* new KeyRefused({ vendor: name, reason: mistake });
  }

  if (!Schema.is(Schema.String)(test)) {
    const verified = yield* Effect.tryPromise({
      try: () => test(key, AbortSignal.timeout(timeoutMs)),
      catch: () =>
        new TestUnfinished({ vendor: name, reason: "check the AWS region and connection" }),
    });

    if (!verified) {
      return yield* new KeyRefused({
        vendor: name,
        reason: "check the region, API key and bedrock:ListFoundationModels permission",
      });
    }

    return key;
  }

  const answer = yield* probeModel(id, key, test, bridges);

  const reason = reasonOf(answer.errorMessage ?? answer.stopReason);

  if (answer.stopReason === "error" && refused(reason)) {
    return yield* new KeyRefused({ vendor: name, reason });
  }

  if (answer.stopReason !== "stop" && answer.stopReason !== "length") {
    return yield* new TestUnfinished({ vendor: name, reason });
  }

  return key;
});

export const probeModel = Effect.fnUntraced(function* (
  id: Vendor,
  key: string,
  test: string,
  bridges?: Bridges,
) {
  const { name, timeoutMs } = VENDORS[id];
  const trial = createModels();

  trial.setProvider(vendor(id, async () => key, bridges));

  const model = trial.getModel(id, test);

  if (model === undefined) {
    return yield* new TestUnfinished({ vendor: name, reason: `no ${test} model` });
  }

  return yield* Effect.promise(async () =>
    trial.completeSimple(
      model,
      { messages: [{ role: "user", content: "Say hi.", timestamp: Date.now() }] },
      {
        maxTokens: TEST_MAX_TOKENS,
        signal: AbortSignal.timeout(timeoutMs),
        sessionId: crypto.randomUUID(),
      },
    ),
  );
});
