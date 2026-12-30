import type { Models } from "@earendil-works/pi-ai/models";
import type { HarnessSettings } from "@earendil-works/pi-durable";

export const COMPACT_AT_TOKENS = 150_000;

const PI_BACKGROUND_TOKENS = 32_768;

const PI_RESERVE_TOKENS = 16_384;

export const compactionSettings = (models: Pick<Models, "getModels">) => {
  const modelOverrides: Record<string, { readonly reserveTokens: number }> = {};

  for (const { provider, id, contextWindow } of models.getModels()) {
    const reserveTokens = contextWindow - PI_BACKGROUND_TOKENS - COMPACT_AT_TOKENS;

    if (reserveTokens > PI_RESERVE_TOKENS) {
      modelOverrides[`${provider}/${id}`] = { reserveTokens };
    }
  }

  return {
    compaction: {
      reserveTokens: PI_RESERVE_TOKENS,
      backgroundTokens: PI_BACKGROUND_TOKENS,
      modelOverrides,
    },
  } satisfies HarnessSettings;
};
