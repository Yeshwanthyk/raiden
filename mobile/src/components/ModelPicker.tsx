import { useEffect, useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import {
  DEFAULT_MODEL,
  effortFor,
  effortsOf,
  nameOf,
  OFFER,
  WORKERS_AI,
  unlocked,
} from "../../../src/providers/contract.ts";
import type {
  Effort,
  ModelChoice,
  ModelsStatus,
  Provider,
} from "../../../src/providers/contract.ts";
import { modelsStatus } from "../../../src/protocol/client.ts";
import type { Origin } from "../../../src/protocol/client.ts";
import { isUnauthorized } from "../auth.ts";
import { hairlineRing, Pressable } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

export const providerReady = (provider: Provider, status: ModelsStatus | undefined) =>
  status === undefined ? provider === WORKERS_AI : unlocked(status, provider);

export const shortModelName = (id: string) => id.split("/").at(-1) ?? id;

export const useModelsStatus = (origin: Origin, onUnauthorized: () => void) => {
  const [status, setStatus] = useState<ModelsStatus>();

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const next = await modelsStatus(origin);

        if (active) {
          setStatus(next);
        }
      } catch (error) {
        if (active && isUnauthorized(error)) {
          onUnauthorized();
        }
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [origin, onUnauthorized]);

  return status;
};

export const ModelPickerSheet = ({
  status,
  choice,
  onSelect,
  onOpenSettings,
  onClose,
  theme,
}: {
  status: ModelsStatus | undefined;
  choice: ModelChoice;
  onSelect: (next: ModelChoice) => void;
  onOpenSettings?: () => void;
  onClose: () => void;
  theme: Theme;
}) => {
  const efforts = effortsOf(choice.provider, choice.model);
  const activeEffort = choice.effort ?? effortFor(choice.provider, choice.model);

  return (
    <View
      layout={{ padding: 14, gap: 12 }}
      style={{
        background: theme.surface,
        cornerRadius: 12,
        boxShadow: hairlineRing(theme.lineStrong),
      }}
    >
      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text fontSize={14.5} fontWeight="semibold" color={theme.text}>
          Model & effort
        </Text>
        <Pressable onPress={onClose} layout={{ paddingHorizontal: 8, paddingVertical: 4 }}>
          <Text fontSize={13} color={theme.muted}>
            Done
          </Text>
        </Pressable>
      </View>

      {efforts.length > 0 && (
        <View layout={{ gap: 6 }}>
          <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
            Reasoning effort
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {efforts.map((effort) => {
              const selected = activeEffort === effort;

              return (
                <Pressable
                  key={effort}
                  onPress={() => onSelect({ ...choice, effort })}
                  layout={{ paddingHorizontal: 10, height: 32, justifyContent: "center" }}
                  style={{
                    background: selected ? theme.accentBg : theme.surfaceAlt,
                    cornerRadius: 8,
                    boxShadow: hairlineRing(selected ? theme.accent : theme.line),
                  }}
                >
                  <Text
                    fontSize={12.5}
                    fontWeight="medium"
                    color={selected ? theme.accent : theme.muted}
                  >
                    {effort}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ maxHeight: 280 }}>
        <ScrollViewContent layout={{ gap: 12 }}>
          {OFFER.map((group) => {
            const ready = providerReady(group.provider, status);

            return (
              <View key={group.provider} layout={{ gap: 6 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                    {group.name}
                  </Text>
                  {!ready && (
                    <Pressable
                      onPress={() => {
                        onClose();
                        onOpenSettings?.();
                      }}
                    >
                      <Text fontSize={11.5} color={theme.link}>
                        Sign in in Settings →
                      </Text>
                    </Pressable>
                  )}
                </View>

                <View layout={{ gap: 4 }}>
                  {group.models.map((model) => {
                    const selected =
                      choice.provider === group.provider && choice.model === model.id;

                    return (
                      <Pressable
                        key={`${group.provider}/${model.id}`}
                        disabled={!ready}
                        onPress={() => {
                          const nextEffort: Effort = effortFor(
                            group.provider,
                            model.id,
                            choice.effort,
                          );

                          onSelect({
                            provider: group.provider,
                            model: model.id,
                            effort: nextEffort,
                          });
                        }}
                        layout={{
                          minHeight: 38,
                          paddingHorizontal: 10,
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                        style={{
                          background: selected ? theme.accentBg : theme.bg,
                          cornerRadius: 8,
                          boxShadow: hairlineRing(selected ? theme.accent : theme.line),
                        }}
                      >
                        <Text
                          fontSize={13.5}
                          fontWeight={selected ? "semibold" : "regular"}
                          color={ready ? (selected ? theme.accent : theme.text) : theme.quiet}
                          numberOfLines={1}
                        >
                          {shortModelName(model.id)}
                        </Text>
                        {selected && (
                          <Text fontSize={12} color={theme.accent}>
                            Active
                          </Text>
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};

export const LostLoginNotice = ({
  provider,
  status,
  onOpenSettings,
  theme,
}: {
  provider: Provider | undefined;
  status: ModelsStatus | undefined;
  onOpenSettings: () => void;
  theme: Theme;
}) => {
  if (provider === undefined || status === undefined || providerReady(provider, status)) {
    return null;
  }

  return (
    <Pressable
      onPress={onOpenSettings}
      layout={{ paddingHorizontal: 12, paddingVertical: 10, gap: 3 }}
      style={{
        background: theme.warningBg,
        cornerRadius: 10,
        boxShadow: hairlineRing(theme.warning),
      }}
    >
      <Text fontSize={13} fontWeight="semibold" color={theme.warning}>
        {`${nameOf(provider)} login expired or missing`}
      </Text>
      <Text fontSize={12.5} color={theme.text}>
        Tap to sign in again in Settings, or switch models.
      </Text>
    </Pressable>
  );
};

export const fallbackChoice: () => ModelChoice = () => ({
  provider: DEFAULT_MODEL.provider,
  model: DEFAULT_MODEL.id,
  effort: effortFor(DEFAULT_MODEL.provider, DEFAULT_MODEL.id),
});
