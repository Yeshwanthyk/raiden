import type { PromptSection } from "@earendil-works/pi-durable";
import { available, OFFER, unlocked } from "../providers/contract.ts";
import type { ModelChoice, ModelsStatus } from "../providers/contract.ts";

export type ModelsHost = {
  readonly own: () => ModelChoice;
  readonly status: () => Promise<ModelsStatus>;
};

export const modelsText = (own: ModelChoice, status: ModelsStatus) => {
  const signedIn = OFFER.filter((entry) => unlocked(status, entry.provider));

  const signedOut = OFFER.filter(
    (entry) => available(status, entry.provider) && !unlocked(status, entry.provider),
  );

  return [
    `You run on ${own.provider}/${own.model}${own.effort === undefined ? "" : ` at effort ${own.effort}`}. Children inherit your model and effort unless a signed-in Subagent default applies or subagent_spawn overrides them. These are all the models you can start a child on, each with the efforts it takes. When the owner names a model loosely, such as Fable or Sol, use the one here that matches; when none does, say so and name these.`,
    "",
    ...signedIn.flatMap((entry) =>
      entry.models.map((model) => `- ${entry.provider}/${model.id}: ${model.efforts.join(", ")}`),
    ),
    ...(signedOut.length === 0
      ? []
      : [
          "",
          `Not signed in, so not available: ${signedOut.map((entry) => entry.name).join(", ")}. The owner signs in under Settings.`,
        ]),
  ].join("\n");
};

export const createModelsSection = (host: ModelsHost) =>
  ({
    key: "models",
    render: async () => modelsText(host.own(), await host.status()),
  }) satisfies PromptSection;
