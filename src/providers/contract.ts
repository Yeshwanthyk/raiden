import { Option, Schema } from "effect";
import { catalog } from "./models.ts";

export const WORKERS_AI = "cloudflare";

export const CHATGPT_BLOCKED = "ChatGPT blocked this request";

export const VERIFICATION_URL = "https://auth.openai.com/codex/device";

export const Vendor = Schema.Literals(["anthropic", "claude", "opencode-go", "bedrock", "ollama"]);

export type Vendor = typeof Vendor.Type;

export const Provider = Schema.Literals([WORKERS_AI, "chatgpt", ...Vendor.literals]);

export type Provider = typeof Provider.Type;

export const Effort = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);

export type Effort = typeof Effort.Type;

const EVERY = Effort.literals;

export const BedrockKey = Schema.Struct({
  region: Schema.String.check(Schema.isPattern(/^[a-z]{2}-[a-z]{2,12}-[1-9]$/u)),
  key: Schema.String.check(Schema.isPattern(/^[!-~]{1,8192}$/u)),
});

export const bedrockKeyOf = Schema.decodeUnknownOption(Schema.fromJsonString(BedrockKey));

export const OFFER = [
  { provider: WORKERS_AI, name: "Workers AI", models: catalog.cloudflare },
  { provider: "ollama", name: "Ollama", models: [{ id: "local", efforts: ["medium"] }] },
  { provider: "bedrock", name: "Amazon Bedrock", models: catalog.bedrock },
  { provider: "chatgpt", name: "ChatGPT", models: catalog.chatgpt },
  { provider: "opencode-go", name: "OpenCode Go", models: catalog.go },
  { provider: "anthropic", name: "Anthropic", models: catalog.anthropic },
  { provider: "claude", name: "Claude", models: catalog.anthropic },
] as const satisfies ReadonlyArray<{
  provider: Provider;
  name: string;
  models: ReadonlyArray<{ id: string; efforts: ReadonlyArray<Effort> }>;
}>;

export const nameOf = (provider: Provider) =>
  OFFER.find((entry) => entry.provider === provider)?.name ?? provider;

export const lockedOut = (provider: Provider) =>
  `${nameOf(provider)} isn't signed in. Add it in Settings first.`;

export const DEFAULT_MODEL = {
  provider: WORKERS_AI,
  id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
} as const;

export const DEFAULT_EFFORT = "medium" satisfies Effort;

export const MODELS = OFFER.flatMap((entry) =>
  entry.models.map((model) => ({ provider: entry.provider, model: model.id })),
);

const named = new Map<string, ReadonlyArray<Effort>>(
  OFFER.flatMap((entry) =>
    entry.models.map((model) => [`${entry.provider}/${model.id}`, model.efforts] as const),
  ),
);

const NONE: ReadonlyArray<Effort> = [];

export const effortsOf = (provider: string, id: string) => named.get(`${provider}/${id}`) ?? NONE;

export const offered = (provider: string, id: string) => named.has(`${provider}/${id}`);

export const effortFor = (provider: string, id: string, wanted: Effort = DEFAULT_EFFORT) => {
  const efforts = effortsOf(provider, id);

  const rank = EVERY.indexOf(wanted);

  return efforts.find((each) => EVERY.indexOf(each) >= rank) ?? efforts.at(-1) ?? wanted;
};

export const unmatched = ({ provider, model, effort }: ModelChoice) =>
  effort === undefined || effortsOf(provider, model).includes(effort)
    ? undefined
    : `${provider}/${model} has no effort ${effort}; it takes ${effortsOf(provider, model).join(", ")}.`;

export const modelNamed = (spec: string) => {
  const asked = spec.trim();

  const exact = MODELS.find((each) => `${each.provider}/${each.model}` === asked);

  const [only, ...more] =
    exact === undefined ? MODELS.filter((each) => each.model === asked) : [exact];

  if (only === undefined) {
    return { ok: false, reason: `Unknown model: ${asked}`, choices: [] } as const;
  }

  if (more.length > 0) {
    const choices = [only, ...more].map((each) => `${each.provider}/${each.model}`);

    return {
      ok: false,
      reason: `Ambiguous model ${asked}; specify provider: ${choices.join(", ")}`,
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
  local: Schema.optionalKey(Schema.Boolean),
  bedrock: Schema.optionalKey(KeyStatus),
  bedrockRegion: Schema.optionalKey(BedrockKey.fields.region),
  ollama: Schema.optionalKey(KeyStatus),
  ollamaModel: Schema.optionalKey(Schema.String),
});

export type ModelsStatus = typeof ModelsStatus.Type;

export const available = (status: ModelsStatus, provider: Provider) =>
  status.local ? provider !== WORKERS_AI && provider !== "claude" : provider !== "ollama";

export const unlocked = (status: ModelsStatus, provider: Provider) =>
  available(status, provider) &&
  (provider === WORKERS_AI ||
    (provider === "chatgpt" ? Login.guards.active(status.chatgpt) : status[provider] === "active"));

export const localDefault = (status: ModelsStatus) => {
  const choice = MODELS.find(({ provider }) => unlocked(status, provider));

  return choice ?? ({ provider: "ollama", model: "local" } as const);
};

export const FIRST_MODEL = {
  provider: DEFAULT_MODEL.provider,
  model: DEFAULT_MODEL.id,
  effort: effortFor(DEFAULT_MODEL.provider, DEFAULT_MODEL.id),
} satisfies ModelChoice;

export const startingModel = (choice: ModelChoice, status: ModelsStatus | undefined) =>
  status === undefined || unlocked(status, choice.provider)
    ? choice
    : status.local
      ? localDefault(status)
      : FIRST_MODEL;

export const KeyBody = Schema.Struct({
  key: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(512)),
});

export const ModelChoice = Schema.Struct({
  provider: Provider,
  model: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
  effort: Schema.optional(Effort),
});

export type ModelChoice = typeof ModelChoice.Type;

export const AgentDoc = Schema.Struct({
  model: Schema.Struct({ provider: Schema.String, modelId: Schema.String }),
  thinkingLevel: Schema.optional(Schema.String),
});

const agentOf = Schema.decodeUnknownOption(
  Schema.Struct({ docs: Schema.Struct({ "pi.agent": AgentDoc }) }),
);

const effortOf = Schema.decodeUnknownOption(Effort);

export const modelIn = (view: Parameters<typeof agentOf>[0]) =>
  Option.map(agentOf(view), (decoded) => decoded.docs["pi.agent"].model);

export const effortIn = (view: Parameters<typeof agentOf>[0]) =>
  agentOf(view).pipe(
    Option.flatMap((decoded) => effortOf(decoded.docs["pi.agent"].thinkingLevel)),
    Option.getOrUndefined,
  );

const choiceOf = Schema.decodeUnknownOption(ModelChoice);

export const choiceIn = (view: Parameters<typeof agentOf>[0]) =>
  modelIn(view).pipe(
    Option.flatMap((model) =>
      choiceOf({ provider: model.provider, model: model.modelId, effort: effortIn(view) }),
    ),
    Option.filter((choice) => offered(choice.provider, choice.model)),
  );
