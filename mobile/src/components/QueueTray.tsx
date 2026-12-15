import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { Queued } from "../../../src/protocol/conversation.ts";
import { changeQueue } from "../../../src/protocol/client.ts";
import type { Endpoint } from "../../../src/protocol/client.ts";
import { reportFailure } from "../auth.ts";
import { hairlineRing, Pressable } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

export const QueueTray = ({
  endpoint,
  items,
  theme,
  onEditToComposer,
  onUnauthorized,
}: {
  endpoint: Endpoint;
  items: ReadonlyArray<Queued>;
  theme: Theme;
  onEditToComposer: (text: string) => void;
  onUnauthorized: () => void;
}) => {
  const [busyId, setBusyId] = useState<number>();
  const [error, setError] = useState<string>();

  if (items.length === 0) {
    return null;
  }

  const steers = items.filter((item) => item.mode === "steer");
  const followUps = items.filter((item) => item.mode !== "steer");
  const ordered = [...steers, ...followUps];

  const runChange = async (item: Queued, action: () => ReturnType<typeof changeQueue>) => {
    if (busyId !== undefined) {
      return;
    }

    setBusyId(item.id);
    setError(undefined);

    try {
      await action();
    } catch (error_) {
      reportFailure(error_, onUnauthorized, setError);
    } finally {
      setBusyId(undefined);
    }
  };

  return (
    <View
      layout={{ paddingHorizontal: 12, paddingVertical: 8, gap: 6 }}
      style={{ background: theme.tray, boxShadow: hairlineRing(theme.line) }}
    >
      <Text fontSize={11.5} fontWeight="semibold" color={theme.quiet}>
        {`Queued (${ordered.length})`}
      </Text>

      {error !== undefined && (
        <Text fontSize={12} color={theme.danger}>
          {error}
        </Text>
      )}

      {ordered.map((item) => {
        const sameKind = ordered.filter((each) => each.mode === item.mode);
        const indexInKind = sameKind.findIndex((each) => each.id === item.id);
        const prevSame = indexInKind > 0 ? sameKind[indexInKind - 1] : undefined;

        const nextSame =
          indexInKind >= 0 && indexInKind + 1 < sameKind.length
            ? sameKind[indexInKind + 1]
            : undefined;

        const nextAfterNext =
          indexInKind >= 0 && indexInKind + 2 < sameKind.length
            ? sameKind[indexInKind + 2]
            : undefined;

        const isOwner = item.origin === "user";
        const busy = busyId === item.id;

        return (
          <View
            key={item.id}
            layout={{ padding: 10, gap: 6 }}
            style={{
              background: theme.surface,
              cornerRadius: 8,
              boxShadow: hairlineRing(theme.line),
            }}
          >
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Text
                fontSize={11.5}
                fontWeight="semibold"
                color={item.mode === "steer" ? theme.accent : theme.muted}
              >
                {item.mode === "steer" ? "Steer next step" : "After turn"}
              </Text>
              {!isOwner && (
                <Text fontSize={11} color={theme.quiet}>
                  {item.origin === "child" ? "Crew report" : "Parent"}
                </Text>
              )}
            </View>

            <Text fontSize={13} lineHeight={18.5} color={theme.text} numberOfLines={3}>
              {item.text}
            </Text>

            {isOwner && (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Pressable
                  disabled={busy}
                  onPress={() => {
                    void runChange(item, () =>
                      changeQueue(endpoint, {
                        action: "mode",
                        id: item.id,
                        mode: item.mode === "steer" ? "followUp" : "steer",
                      }),
                    );
                  }}
                  layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                  style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                >
                  <Text fontSize={11.5} color={theme.text}>
                    {item.mode === "steer" ? "Move to after turn" : "Steer"}
                  </Text>
                </Pressable>

                {prevSame !== undefined && (
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      void runChange(item, () =>
                        changeQueue(endpoint, {
                          action: "move",
                          id: item.id,
                          before: prevSame.id,
                        }),
                      );
                    }}
                    layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                  >
                    <Text fontSize={11.5} color={theme.muted}>
                      ↑
                    </Text>
                  </Pressable>
                )}

                {nextSame !== undefined && (
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      void runChange(item, () =>
                        changeQueue(endpoint, {
                          action: "move",
                          id: item.id,
                          before: nextAfterNext?.id ?? null,
                        }),
                      );
                    }}
                    layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                  >
                    <Text fontSize={11.5} color={theme.muted}>
                      ↓
                    </Text>
                  </Pressable>
                )}

                <Pressable
                  disabled={busy}
                  onPress={() => {
                    onEditToComposer(item.text);
                    void runChange(item, () =>
                      changeQueue(endpoint, { action: "remove", id: item.id }),
                    );
                  }}
                  layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                  style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                >
                  <Text fontSize={11.5} color={theme.link}>
                    Edit
                  </Text>
                </Pressable>

                <Pressable
                  disabled={busy}
                  onPress={() => {
                    void runChange(item, () =>
                      changeQueue(endpoint, { action: "remove", id: item.id }),
                    );
                  }}
                  layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                  style={{ background: theme.dangerBg, cornerRadius: 6 }}
                >
                  <Text fontSize={11.5} color={theme.danger}>
                    Remove
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
};
