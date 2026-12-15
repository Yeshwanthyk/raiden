import { useMemo, useState } from "react";
import {
  Keyboard,
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useKeyboardInset,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import type { BoxRow } from "../../../src/protocol/box.ts";
import type { Row } from "../../../src/protocol/home.ts";
import { displayName } from "../../../src/protocol/list.ts";
import { Ui } from "../../../src/session/state.ts";
import { CaptainAvatar, TierBadge } from "../components/CaptainIdentity.tsx";
import { ago, useAppSessions, useNow } from "../live.ts";
import { Hairline, hairlineRing, Pressable, useTheme } from "../theme.tsx";

export const SearchScreen = ({
  onSelectSession,
  onSelectBox,
  onOpenDesk,
  onOpenSettings,
  onNewThread,
  onNewCaptain,
  onNewBox,
  onClose,
}: {
  onSelectSession: (row: Row) => void;
  onSelectBox: (box: BoxRow) => void;
  onOpenDesk: () => void;
  onOpenSettings: () => void;
  onNewThread: () => void;
  onNewCaptain: () => void;
  onNewBox: () => void;
  onClose: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const now = useNow();
  const { rows, boxes } = useAppSessions();
  const [query, setQuery] = useState("");

  const needle = query.trim().toLowerCase();

  const actions = useMemo(() => {
    const all = [
      {
        id: "desk",
        label: "Open Desk",
        detail: "Questions, reviews, and activity",
        onPress: onOpenDesk,
      },
      {
        id: "new-thread",
        label: "New Thread",
        detail: "Start a new coding thread",
        onPress: onNewThread,
      },
      {
        id: "new-captain",
        label: "New Captain",
        detail: "Start a project orchestrator",
        onPress: onNewCaptain,
      },
      {
        id: "new-box",
        label: "New Box",
        detail: "Build a persistent Box with an agent",
        onPress: onNewBox,
      },
      {
        id: "settings",
        label: "Settings",
        detail: "Models, GitHub, skills, runners, MCP, theme",
        onPress: onOpenSettings,
      },
    ];

    if (needle === "") {
      return all;
    }

    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(needle) || item.detail.toLowerCase().includes(needle),
    );
  }, [needle, onNewBox, onNewCaptain, onNewThread, onOpenDesk, onOpenSettings]);

  const matchingBoxes = useMemo(() => {
    const all = [...boxes.values()].toSorted((a, b) => a.name.localeCompare(b.name));

    if (needle === "") {
      return all.slice(0, 6);
    }

    return all.filter(
      (box) =>
        box.name.toLowerCase().includes(needle) ||
        box.repo.toLowerCase().includes(needle) ||
        box.description.toLowerCase().includes(needle),
    );
  }, [boxes, needle]);

  const matchingSessions = useMemo(() => {
    const all = [...rows.values()]
      .filter((row) => !Ui.guards.deleted(row.ui))
      .toSorted((a, b) => b.updated - a.updated);

    if (needle === "") {
      return all.slice(0, 20);
    }

    return all.filter((row) => {
      const name = displayName(row).toLowerCase();

      return (
        name.includes(needle) ||
        row.repo.toLowerCase().includes(needle) ||
        row.prompt.toLowerCase().includes(needle) ||
        row.id.toLowerCase().includes(needle)
      );
    });
  }, [rows, needle]);

  return (
    <View layout={{ flex: 1, paddingTop: insets.top }} style={{ background: theme.bg }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 16,
          paddingVertical: 10,
        }}
      >
        <View
          layout={{ flex: 1, paddingHorizontal: 12, paddingVertical: 9 }}
          style={{
            background: theme.surface,
            cornerRadius: 10,
            boxShadow: hairlineRing(theme.lineStrong),
          }}
        >
          <TextInput
            placeholder="Search sessions, boxes, actions…"
            onTextChanged={(change) => setQuery(change.text)}
            layout={{ minHeight: 22 }}
          />
        </View>
        <Pressable
          onPress={() => {
            void Keyboard.dismiss();
            onClose();
          }}
          layout={{ height: 40, justifyContent: "center", paddingHorizontal: 4 }}
        >
          <Text fontSize={15} color={theme.muted}>
            Cancel
          </Text>
        </Pressable>
      </View>

      <Hairline color={theme.line} />

      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, keyboard) + 24,
            gap: 18,
          }}
        >
          {actions.length > 0 && (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                Destinations
              </Text>
              {actions.map((action) => (
                <Pressable
                  key={action.id}
                  onPress={() => {
                    void Keyboard.dismiss();
                    action.onPress();
                  }}
                  layout={{ paddingVertical: 11, gap: 2 }}
                >
                  <Text fontSize={15} fontWeight="medium" color={theme.text}>
                    {action.label}
                  </Text>
                  <Text fontSize={12.5} color={theme.quiet}>
                    {action.detail}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {matchingBoxes.length > 0 && (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                Boxes
              </Text>
              {matchingBoxes.map((box) => (
                <Pressable
                  key={box.id}
                  onPress={() => {
                    void Keyboard.dismiss();
                    onSelectBox(box);
                  }}
                  layout={{
                    paddingVertical: 11,
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text fontSize={15} fontWeight="medium" color={theme.text} numberOfLines={1}>
                      {box.name}
                    </Text>
                    <Text fontSize={12.5} color={theme.quiet} numberOfLines={1}>
                      {`${box.repo}${box.projects.length > 0 ? ` +${box.projects.length}` : ""}`}
                    </Text>
                  </View>
                  <Text fontSize={12} color={theme.muted}>
                    {box.kind === "linux" ? "Linux" : "Box"}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {matchingSessions.length > 0 && (
            <View layout={{ gap: 4 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                Sessions
              </Text>
              {matchingSessions.map((row) => (
                <Pressable
                  key={row.id}
                  onPress={() => {
                    void Keyboard.dismiss();
                    onSelectSession(row);
                  }}
                  layout={{
                    paddingVertical: 11,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    {row.kind === "captain" && (
                      <CaptainAvatar
                        id={row.id}
                        avatar={row.avatar}
                        name={displayName(row)}
                        size={22}
                      />
                    )}
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text
                        fontSize={15}
                        fontWeight="medium"
                        color={row.settled ? theme.quiet : theme.text}
                        numberOfLines={1}
                      >
                        {displayName(row) || row.id}
                      </Text>
                      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <TierBadge kind={row.kind} theme={theme} />
                        <Text
                          fontSize={12}
                          color={theme.quiet}
                          numberOfLines={1}
                          layout={{ flex: 1 }}
                        >
                          {row.repo}
                        </Text>
                      </View>
                    </View>
                  </View>
                  <Text fontSize={12} color={theme.quiet}>
                    {row.settled ? "Settled" : ago(row.updated, now)}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {actions.length === 0 && matchingBoxes.length === 0 && matchingSessions.length === 0 && (
            <Text fontSize={14} color={theme.quiet} layout={{ paddingVertical: 24 }}>
              No matching sessions, boxes, or actions.
            </Text>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
