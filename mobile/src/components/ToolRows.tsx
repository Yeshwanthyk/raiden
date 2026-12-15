import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { toolVerb } from "../../../src/protocol/conversation.ts";
import type { Line } from "../../../src/protocol/conversation.ts";
import { writeClipboard } from "../auth.ts";
import { hairlineRing, Pressable } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

const INITIAL_OUTPUT_LINES = 60;

export const ToolRow = ({
  line,
  highlighted = false,
  theme,
}: {
  line: Line;
  highlighted?: boolean;
  theme: Theme;
}) => {
  const [expanded, setExpanded] = useState(highlighted);
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const tool = line.tool;

  if (tool === undefined) {
    return null;
  }

  const dotColor = tool.running ? theme.working : tool.failed ? theme.danger : theme.success;

  const target = line.text.trim().replaceAll(/\s+/gu, " ");
  const summary = target.length > 56 ? `${target.slice(0, 55)}…` : target;
  const outputLines = tool.output.trim().split("\n");
  const clipped = !showAll && outputLines.length > INITIAL_OUTPUT_LINES;

  const shown = clipped
    ? outputLines.slice(-INITIAL_OUTPUT_LINES).join("\n")
    : outputLines.join("\n");

  return (
    <View
      layout={{
        gap: 6,
        paddingHorizontal: highlighted ? 8 : 0,
        paddingVertical: highlighted ? 6 : 0,
      }}
      style={
        highlighted
          ? {
              background: theme.accentBg,
              cornerRadius: 8,
              boxShadow: hairlineRing(theme.accent),
            }
          : undefined
      }
    >
      <Pressable
        onPress={() => setExpanded((value) => !value)}
        layout={{
          minHeight: 32,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <View
            layout={{ width: 5, height: 5 }}
            style={{ background: dotColor, cornerRadius: 3 }}
          />
          <Text fontSize={12.5} color={theme.quiet}>
            {toolVerb(tool)}
          </Text>
          <View
            layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
            style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
          >
            <Text fontSize={12} color={theme.muted}>
              {tool.name}
            </Text>
          </View>
          {summary !== "" && (
            <Text fontSize={12.5} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
              {summary}
            </Text>
          )}
        </View>
        {shown !== "" && (
          <Text fontSize={12} color={theme.quiet}>
            {expanded ? "▾" : "▸"}
          </Text>
        )}
      </Pressable>

      {expanded && shown !== "" && (
        <View
          layout={{ padding: 10, gap: 6 }}
          style={{
            background: theme.sunken,
            cornerRadius: 8,
            boxShadow: hairlineRing(theme.line),
          }}
        >
          <View
            layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
          >
            {clipped ? (
              <Pressable onPress={() => setShowAll(true)}>
                <Text fontSize={11.5} color={theme.link}>
                  {`Show all ${outputLines.length} lines`}
                </Text>
              </Pressable>
            ) : (
              <View />
            )}
            <Pressable
              onPress={() => {
                writeClipboard(tool.output);
                setCopied(true);
              }}
            >
              <Text fontSize={11.5} color={copied ? theme.success : theme.quiet}>
                {copied ? "Copied" : "Copy output"}
              </Text>
            </Pressable>
          </View>
          <Text fontSize={12} lineHeight={17} color={tool.failed ? theme.danger : theme.muted}>
            {shown}
          </Text>
        </View>
      )}
    </View>
  );
};

export const WorkGroup = ({
  lines,
  sourceCall,
  theme,
}: {
  lines: ReadonlyArray<Line>;
  sourceCall?: string;
  theme: Theme;
}) => {
  const hasMatch = sourceCall !== undefined && lines.some((line) => line.tool?.call === sourceCall);
  const anyRunning = lines.some((line) => line.tool?.running === true);
  const anyFailed = lines.some((line) => line.tool?.failed === true);
  const [open, setOpen] = useState(hasMatch || anyRunning || anyFailed || lines.length === 1);

  if (lines.length === 1) {
    const only = lines[0];

    return only === undefined ? null : <ToolRow line={only} highlighted={hasMatch} theme={theme} />;
  }

  return (
    <View
      layout={{ paddingHorizontal: 10, paddingVertical: 8, gap: 6 }}
      style={{
        background: theme.surface,
        cornerRadius: 10,
        boxShadow: hairlineRing(hasMatch ? theme.accent : theme.line),
      }}
    >
      <Pressable
        onPress={() => setOpen((v) => !v)}
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            layout={{ width: 6, height: 6 }}
            style={{
              background: anyRunning ? theme.working : anyFailed ? theme.danger : theme.success,
              cornerRadius: 3,
            }}
          />
          <Text fontSize={12.5} fontWeight="medium" color={theme.muted}>
            {anyRunning ? `Working (${lines.length} steps)` : `${lines.length} tool steps`}
          </Text>
        </View>
        <Text fontSize={12} color={theme.quiet}>
          {open ? "Hide" : "Show"}
        </Text>
      </Pressable>

      {open &&
        lines.map((line) => (
          <ToolRow
            key={line.id}
            line={line}
            highlighted={sourceCall !== undefined && line.tool?.call === sourceCall}
            theme={theme}
          />
        ))}
    </View>
  );
};
