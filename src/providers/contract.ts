import { Option, Schema } from "effect";

export const WORKERS_AI = "cloudflare";

export const CHATGPT_BLOCKED = "ChatGPT blocked this request";

export const VERIFICATION_URL = "https://auth.openai.com/codex/device";

export const Vendor = Schema.Literals(["anthropic", "claude", "opencode-go"]);

export type Vendor = typeof Vendor.Type;

export const Provider = Schema.Literals([WORKERS_AI, "chatgpt", ...Vendor.literals]);

export type Provider = typeof Provider.Type;

export const OFFER = [
  {
    provider: WORKERS_AI,
    name: "Workers AI",
    models: [
      "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      "@cf/zai-org/glm-5.3",
      "@cf/qwen/qwen3.8-27b",
      "@cf/openai/gpt-oss-120b",
    ],
  },
  {
    provider: "chatgpt",
    name: "ChatGPT",
    models: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna"],
  },
  {
    provider: "opencode-go",
    name: "OpenCode Go",
    models: ["deepseek-v4.1-flash", "kimi-k3", "glm-5.3"],
  },
  {
    provider: "anthropic",
    name: "Anthropic",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"],
  },
  {
    provider: "claude",
    name: "Claude",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"],
  },
] as const satisfies ReadonlyArray<{
  provider: Provider;
  name: string;
  models: ReadonlyArray<string>;
}>;

export const nameOf = (provider: Provider) =>
  OFFER.find((entry) => entry.provider === provider)?.name ?? provider;

export const lockedOut = (provider: Provider) =>
  `${nameOf(provider)} isn't signed in. Add it in Settings first.`;

export const DEFAULT_MODEL = { provider: WORKERS_AI, id: OFFER[0].models[0] } as const;

export const offered = (provider: string, id: string) =>
  OFFER.some((entry) => entry.provider === provider && entry.models.some((model) => model === id));

export const MODELS = OFFER.flatMap((entry) =>
  entry.models.map((model) => ({ provider: entry.provider, model })),
);

export const modelNamed = (spec: string) => {
  const named = spec.trim();

  const exact = MODELS.find((each) => `${each.provider}/${each.model}` === named);

  const [only, ...more] =
    exact === undefined ? MODELS.filter((each) => each.model === named) : [exact];

  if (only === undefined) {
    return { ok: false, reason: `Unknown model: ${named}`, choices: [] } as const;
  }

  if (more.length > 0) {
    const choices = [only, ...more].map((each) => `${each.provider}/${each.model}`);

    return {
      ok: false,
      reason: `Ambiguous model ${named}; specify provider: ${choices.join(", ")}`,
      choices,
    } as const;
  }

  return { ok: true, choice: only } as const;
};

export const Login = Schema.TaggedUnion({
  signed_out: { error: Schema.optional(Schema.String) },
  pending: { userCode: Schema.String, url: Schema.String, expiresAt: Schema.Number },
  active: {},
  needs_login: {},
});

export type Login = typeof Login.Type;

export const KeyStatus = Schema.Literals(["signed_out", "active"]);

export const ModelsStatus = Schema.Struct({
  chatgpt: Login,
  anthropic: KeyStatus,
  claude: KeyStatus,
  "opencode-go": KeyStatus,
});

export type ModelsStatus = typeof ModelsStatus.Type;

export const unlocked = (status: ModelsStatus, provider: Provider) =>
  provider === WORKERS_AI ||
  (provider === "chatgpt" ? Login.guards.active(status.chatgpt) : status[provider] === "active");

export const KeyBody = Schema.Struct({
  key: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(512)),
});

export const ModelChoice = Schema.Struct({
  provider: Provider,
  model: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
});

export type ModelChoice = typeof ModelChoice.Type;

export const AgentDoc = Schema.Struct({
  model: Schema.Struct({ provider: Schema.String, modelId: Schema.String }),
});

const agentOf = Schema.decodeUnknownOption(
  Schema.Struct({ docs: Schema.Struct({ "pi.agent": AgentDoc }) }),
);

export const modelIn = (view: Parameters<typeof agentOf>[0]) =>
  Option.map(agentOf(view), (decoded) => decoded.docs["pi.agent"].model);

const choiceOf = Schema.decodeUnknownOption(ModelChoice);

export const choiceIn = (view: Parameters<typeof agentOf>[0]) =>
  modelIn(view).pipe(
    Option.flatMap((model) => choiceOf({ provider: model.provider, model: model.modelId })),
    Option.filter((choice) => offered(choice.provider, choice.model)),
  );
