import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { AMAZON_BEDROCK_MODELS } from "@earendil-works/pi-ai/providers/amazon-bedrock.models";
import type { Api, Model } from "@earendil-works/pi-ai";
import { Option } from "effect";
import { catalog } from "./models.ts";
import { bedrockKeyOf } from "./contract.ts";

const auth = { apiKey: { name: "Raiden", resolve: async () => undefined } };

export const bedrockAuth = (value: string) =>
  Option.match(bedrockKeyOf(value), {
    onNone: () => undefined,
    onSome: ({ key, region }) => ({
      apiKey: key,
      baseUrl: `https://bedrock-runtime.${region}.amazonaws.com`,
    }),
  });

export const checkBedrock = async (value: string, signal: AbortSignal) => {
  const credential = bedrockKeyOf(value);

  if (Option.isNone(credential)) {
    return false;
  }

  const { key, region } = credential.value;

  const response = await fetch(`https://bedrock.${region}.amazonaws.com/foundation-models`, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "manual",
    signal,
  });

  await response.body?.cancel();

  return response.ok;
};

const endpoint = (model: Model<Api>) => ({
  ...model,
  baseUrl: model.baseUrl + (model.api === "anthropic-messages" ? "/anthropic" : "/openai/v1"),
});

export const bedrockProvider = () => {
  const anthropic = anthropicMessagesApi();
  const openai = openAICompletionsApi();

  const transport = (model: Model<Api>) =>
    model.api === "anthropic-messages" ? anthropic : openai;

  return createProvider({
    id: "bedrock",
    name: "Amazon Bedrock",
    auth,
    models: catalog.bedrock.map(({ id }) => {
      const { compat: _compat, ...model } = AMAZON_BEDROCK_MODELS[id];
      const shared = { ...model, provider: "bedrock", baseUrl: "bedrock:" };

      return id.startsWith("global.anthropic.")
        ? {
            ...shared,
            api: "anthropic-messages" as const,
            compat: { supportsMessageThreads: false },
          }
        : {
            ...shared,
            api: "openai-completions" as const,
            compat: {
              supportsDeveloperRole: false,
              supportsStore: false,
              maxTokensField: "max_tokens" as const,
            },
          };
    }),
    api: {
      stream: (model, context, options) =>
        transport(model).stream(endpoint(model), context, options),
      streamSimple: (model, context, options) =>
        transport(model).streamSimple(endpoint(model), context, options),
    },
  });
};

export const ollamaProvider = () => {
  const api = openAICompletionsApi();

  return createProvider({
    id: "ollama",
    name: "Ollama",
    auth,
    models: [
      {
        provider: "ollama",
        id: "local",
        name: "Local model",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        reasoning: true,
        thinkingLevelMap: { low: null, high: null },
        input: ["text"],
        contextWindow: 32_768,
        maxTokens: 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: {
          supportsDeveloperRole: false,
          supportsStore: false,
          supportsReasoningEffort: false,
          maxTokensField: "max_tokens",
        },
      },
    ],
    api: {
      stream: (model, context, options) =>
        api.stream({ ...model, id: options?.apiKey ?? model.id }, context, {
          ...options,
          apiKey: "ollama",
        }),
      streamSimple: (model, context, options) =>
        api.streamSimple({ ...model, id: options?.apiKey ?? model.id }, context, {
          ...options,
          apiKey: "ollama",
        }),
    },
  });
};
