import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { Row } from "../../../src/protocol/home.ts";
import {
  crewOf,
  crewSpend,
  displayName,
  spentLabel,
  tokensLabel,
} from "../../../src/protocol/list.ts";
import type { Rows } from "../../../src/protocol/list.ts";
import { reportsIn } from "../../../src/protocol/report.ts";
import { Ui } from "../../../src/session/state.ts";
import { ago } from "../live.ts";
import { hairlineRing, Pressable } from "../theme.tsx";
import type { Theme } from "../theme.tsx";
import { CaptainAvatar, TierBadge } from "./CaptainIdentity.tsx";

const dotColorFor = (row: Row, theme: Theme) => {
  if (
    Ui.guards.running_turn(row.ui) ||
    Ui.guards.running_command(row.ui) ||
    Ui.guards.shipping(row.ui) ||
    Ui.guards.resuming(row.ui) ||
    Ui.guards.cloning(row.ui) ||
    Ui.guards.new(row.ui)
  ) {
    return theme.working;
  }

  if (Ui.guards.waiting(row.ui)) {
    return theme.warning;
  }

  if (Ui.guards.error(row.ui)) {
    return theme.danger;
  }

  return theme.quiet;
};

export const CrewBar = ({
  rows,
  sessionId,
  now,
  theme,
  onSelectSession,
}: {
  rows: Rows;
  sessionId: string;
  now: number;
  theme: Theme;
  onSelectSession: (row: Row) => void;
}) => {
  const [open, setOpen] = useState(false);
  const current = rows.get(sessionId);

  const parent =
    current?.parent !== undefined && current.parent !== null ? rows.get(current.parent) : undefined;

  const crew = crewOf(rows, sessionId).filter((row) => row.settled !== true);
  const settledCrew = crewOf(rows, sessionId).filter((row) => row.settled === true);
  const spend = crewSpend(rows, sessionId);

  if (parent === undefined && crew.length === 0 && settledCrew.length === 0) {
    return null;
  }

  const workingCount = crew.filter(
    (row) => Ui.guards.running_turn(row.ui) || Ui.guards.running_command(row.ui),
  ).length;

  const waitingCount = crew.filter((row) => Ui.guards.waiting(row.ui)).length;

  return (
    <View
      layout={{ paddingHorizontal: 14, paddingVertical: 8, gap: 8 }}
      style={{ background: theme.surface, boxShadow: hairlineRing(theme.line) }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        {parent !== undefined ? (
          <Pressable
            onPress={() => onSelectSession(parent)}
            layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}
          >
            {parent.kind === "captain" && (
              <CaptainAvatar
                id={parent.id}
                avatar={parent.avatar}
                name={displayName(parent)}
                size={18}
              />
            )}
            <Text fontSize={12.5} color={theme.link} numberOfLines={1} layout={{ flex: 1 }}>
              {`↑ ${displayName(parent) || parent.id}`}
            </Text>
          </Pressable>
        ) : (
          <View layout={{ flex: 1 }} />
        )}

        {(crew.length > 0 || settledCrew.length > 0) && (
          <Pressable
            onPress={() => setOpen((value) => !value)}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 4,
            }}
            style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.text}>
              {`Crew ${crew.length}`}
            </Text>
            {workingCount > 0 && (
              <Text fontSize={11.5} color={theme.working}>
                {`${workingCount} working`}
              </Text>
            )}
            {waitingCount > 0 && (
              <Text fontSize={11.5} color={theme.warning}>
                {`${waitingCount} asking`}
              </Text>
            )}
            <Text fontSize={11.5} color={theme.quiet}>
              {open ? "▾" : "▸"}
            </Text>
          </Pressable>
        )}
      </View>

      {open && (
        <View layout={{ gap: 6, paddingTop: 4 }}>
          {spend !== null && (
            <Text fontSize={11.5} color={theme.quiet}>
              {`Crew spend: ${spentLabel(spend)} · ${tokensLabel(spend.tokens)} tokens`}
            </Text>
          )}
          {[...crew, ...settledCrew].map((member) => (
            <Pressable
              key={member.id}
              onPress={() => onSelectSession(member)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
              }}
              style={{
                background: theme.bg,
                cornerRadius: 8,
                boxShadow: hairlineRing(theme.line),
              }}
            >
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                <View
                  layout={{ width: 6, height: 6 }}
                  style={{ background: dotColorFor(member, theme), cornerRadius: 3 }}
                />
                <Text
                  fontSize={13}
                  color={member.settled ? theme.quiet : theme.text}
                  numberOfLines={1}
                  layout={{ flex: 1 }}
                >
                  {displayName(member) || member.id}
                </Text>
                <TierBadge kind={member.kind} theme={theme} />
              </View>
              <Text fontSize={11.5} color={theme.quiet}>
                {member.settled ? "Settled" : ago(member.updated, now)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
};

export const CrewEventCard = ({ text, theme }: { text: string; theme: Theme }) => {
  const [expanded, setExpanded] = useState(false);
  const reports = reportsIn(text);
  const first = reports[0];
  const body = first !== undefined ? first.body : text.trim();

  const statusColor =
    new Map([
      ["done", theme.success],
      ["blocked", theme.warning],
      ["failed", theme.danger],
    ]).get(first?.state ?? "") ?? theme.muted;

  return (
    <View
      layout={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6 }}
      style={{
        background: theme.surface,
        cornerRadius: 10,
        boxShadow: hairlineRing(theme.line),
      }}
    >
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <View
            layout={{ width: 6, height: 6 }}
            style={{ background: statusColor, cornerRadius: 3 }}
          />
          <Text
            fontSize={12.5}
            fontWeight="semibold"
            color={theme.text}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {first !== undefined
              ? `${first.label || first.child} · ${first.state}${reports.length > 1 ? ` (+${reports.length - 1})` : ""}`
              : "Crew report"}
          </Text>
        </View>
        <Text fontSize={12} color={theme.quiet}>
          {expanded ? "Hide" : "Show"}
        </Text>
      </Pressable>
      <Text
        fontSize={13.5}
        lineHeight={19.5}
        color={theme.muted}
        numberOfLines={expanded ? undefined : 3}
      >
        {body || text.trim()}
      </Text>
    </View>
  );
};

export const BoxEventCard = ({ text, theme }: { text: string; theme: Theme }) => {
  const [expanded, setExpanded] = useState(false);

  const lines = text
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "");

  return (
    <View
      layout={{ paddingHorizontal: 12, paddingVertical: 9, gap: 6 }}
      style={{
        background: theme.surfaceAlt,
        cornerRadius: 10,
        boxShadow: hairlineRing(theme.line),
      }}
    >
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text fontSize={12.5} fontWeight="medium" color={theme.signal}>
          {`Box event (${lines.length})`}
        </Text>
        <Text fontSize={12} color={theme.quiet}>
          {expanded ? "Hide" : "Show"}
        </Text>
      </Pressable>
      {expanded && (
        <Text fontSize={12.5} lineHeight={18} color={theme.muted}>
          {text.trim()}
        </Text>
      )}
    </View>
  );
};
