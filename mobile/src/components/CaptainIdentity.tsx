import { useEffect, useRef, useState } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import type { TextInputRef } from "nitro-ui-renderer";
import { PORTRAITS, portraitAt } from "../../../src/protocol/home.ts";
import type { Row } from "../../../src/protocol/home.ts";
import { displayName } from "../../../src/protocol/list.ts";
import { patchSessionIdentity } from "../../../src/protocol/client.ts";
import type { Origin } from "../../../src/protocol/client.ts";
import { reportFailure } from "../auth.ts";
import { hairlineRing, Pressable, useTheme } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

export type Portrait = (typeof PORTRAITS)[number];

const PORTRAIT_COLORS: Readonly<
  Record<Portrait, { readonly bg: string; readonly ink: string; readonly label: string }>
> = {
  cyan: { bg: "#1c5a73", ink: "#d6f4ff", label: "CY" },
  amber: { bg: "#784c13", ink: "#ffe8bd", label: "AM" },
  emerald: { bg: "#1c5d41", ink: "#d3fae5", label: "EM" },
  valkyrie: { bg: "#5a2f6e", ink: "#f0d9ff", label: "VK" },
  blaze: { bg: "#87321d", ink: "#ffddd2", label: "BZ" },
  kitsune: { bg: "#8c421e", ink: "#ffe1ce", label: "KT" },
  owl: { bg: "#3a4559", ink: "#dde6f5", label: "OW" },
  wolf: { bg: "#42474e", ink: "#e4e7ec", label: "WF" },
  panther: { bg: "#2b2938", ink: "#dcd8f0", label: "PN" },
  ronin: { bg: "#6c242b", ink: "#ffd8dc", label: "RN" },
  tiger: { bg: "#854a12", ink: "#ffebd1", label: "TG" },
  falcon: { bg: "#274c6b", ink: "#d7ecff", label: "FL" },
  witch: { bg: "#4b2c63", ink: "#ebd9ff", label: "WT" },
  panda: { bg: "#33383b", ink: "#eceff1", label: "PD" },
  mecha: { bg: "#23535b", ink: "#d5f5fa", label: "MC" },
};

export const avatarOf = (id: string, avatar?: Portrait | null) => {
  if (avatar !== undefined && avatar !== null) {
    return avatar;
  }

  let hash = 0;

  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }

  return portraitAt(hash);
};

export const CaptainAvatar = ({
  id,
  avatar,
  name,
  size = 24,
}: {
  id: string;
  avatar?: Portrait | null;
  name?: string;
  size?: number;
}) => {
  const preset = avatarOf(id, avatar);
  const spec = PORTRAIT_COLORS[preset];
  const initial = (name?.trim().slice(0, 2) || spec.label).toUpperCase();

  return (
    <View
      layout={{ width: size, height: size, justifyContent: "center", alignItems: "center" }}
      style={{ background: spec.bg, cornerRadius: Math.round(size * 0.28) }}
    >
      <Text fontSize={Math.max(9, Math.round(size * 0.4))} fontWeight="bold" color={spec.ink}>
        {initial}
      </Text>
    </View>
  );
};

export const TierBadge = ({
  kind = "session",
  theme,
}: {
  kind?: "session" | "captain" | "subagent" | undefined;
  theme: Theme;
}) => {
  const label = { captain: "Captain", subagent: "Subagent", session: "Thread" }[kind];

  return (
    <View
      layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
      style={{
        background: kind === "captain" ? theme.accentBg : theme.surfaceAlt,
        cornerRadius: 6,
      }}
    >
      <Text
        fontSize={11}
        fontWeight="medium"
        color={kind === "captain" ? theme.accent : theme.muted}
      >
        {label}
      </Text>
    </View>
  );
};

export const CaptainIdentityEditor = ({
  origin,
  row,
  onClose,
  onSaved,
  onUnauthorized,
}: {
  origin: Origin;
  row: Row;
  onClose: () => void;
  onSaved: () => void;
  onUnauthorized: () => void;
}) => {
  const theme = useTheme();
  const [title, setTitle] = useState(displayName(row));
  const [avatar, setAvatar] = useState<Portrait | null>(row.avatar ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleRef = useRef<TextInputRef>(null);

  useEffect(() => {
    const next = displayName(row);

    titleRef.current?.setText(next);
  }, [row]);

  const handleSave = async () => {
    const clean = title.trim();

    if (clean === "" || busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    try {
      await patchSessionIdentity(origin, row.id, {
        title: clean,
        avatar,
      });
      onSaved();
      onClose();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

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
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <CaptainAvatar id={row.id} avatar={avatar} name={title} size={26} />
          <Text fontSize={14.5} fontWeight="semibold" color={theme.text}>
            Edit identity
          </Text>
        </View>
        <Pressable onPress={onClose} layout={{ paddingHorizontal: 8, paddingVertical: 4 }}>
          <Text fontSize={13} color={theme.muted}>
            Cancel
          </Text>
        </Pressable>
      </View>

      <View
        layout={{ paddingHorizontal: 12, paddingVertical: 9 }}
        style={{
          background: theme.bg,
          cornerRadius: 8,
          boxShadow: hairlineRing(theme.lineStrong),
        }}
      >
        <TextInput
          ref={titleRef}
          defaultValue={title}
          placeholder="Name"
          onTextChanged={(change) => setTitle(change.text)}
          layout={{ minHeight: 22 }}
        />
      </View>

      {row.kind === "captain" && (
        <View layout={{ gap: 6 }}>
          <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
            Portrait
          </Text>
          <ScrollView contentInsetAdjustmentBehavior="never" layout={{ maxHeight: 112 }}>
            <ScrollViewContent layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Pressable
                onPress={() => setAvatar(null)}
                layout={{ paddingHorizontal: 10, height: 34, justifyContent: "center" }}
                style={{
                  background: avatar === null ? theme.accentBg : theme.surfaceAlt,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(avatar === null ? theme.accent : theme.line),
                }}
              >
                <Text fontSize={12} color={avatar === null ? theme.accent : theme.muted}>
                  Default
                </Text>
              </Pressable>
              {PORTRAITS.map((preset) => {
                const selected = avatar === preset;

                return (
                  <Pressable
                    key={preset}
                    onPress={() => setAvatar(preset)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: 8,
                      height: 34,
                    }}
                    style={{
                      background: selected ? theme.accentBg : theme.surfaceAlt,
                      cornerRadius: 8,
                      boxShadow: hairlineRing(selected ? theme.accent : theme.line),
                    }}
                  >
                    <CaptainAvatar id={row.id} avatar={preset} size={20} />
                    <Text fontSize={12} color={selected ? theme.accent : theme.muted}>
                      {preset}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollViewContent>
          </ScrollView>
        </View>
      )}

      {error !== undefined && (
        <Text fontSize={12.5} color={theme.danger}>
          {error}
        </Text>
      )}

      <Pressable
        disabled={busy || title.trim() === ""}
        onPress={() => {
          void handleSave();
        }}
        layout={{ height: 40, justifyContent: "center", alignItems: "center" }}
        style={{
          background: title.trim() !== "" && !busy ? theme.primaryBg : theme.surfaceAlt,
          cornerRadius: 8,
        }}
      >
        <Text
          fontSize={14}
          fontWeight="semibold"
          color={title.trim() !== "" && !busy ? theme.primaryInk : theme.quiet}
        >
          {busy ? "Saving…" : "Save"}
        </Text>
      </Pressable>
    </View>
  );
};
