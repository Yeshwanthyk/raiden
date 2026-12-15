import { useMemo, useState } from "react";
import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from "nitro-ui-renderer";
import type { BoxRow } from "../../../src/protocol/box.ts";
import { blockersOf } from "../../../src/protocol/desk.ts";
import type { Row } from "../../../src/protocol/home.ts";
import {
  captainsOf,
  captainSubtitle,
  displayName,
  groups,
  orphaned,
  settledRoots,
  subagentsOf,
  threadsOf,
} from "../../../src/protocol/list.ts";
import type { Rows } from "../../../src/protocol/list.ts";
import { Ui } from "../../../src/session/state.ts";
import { deleteSession, settle } from "../../../src/protocol/client.ts";
import { reportFailure } from "../auth.ts";
import { CaptainAvatar, CaptainIdentityEditor } from "../components/CaptainIdentity.tsx";
import { ago, seenRev, useAppSessions, useNow, useSeenVersion } from "../live.ts";
import { Hairline, hairlineRing, Pressable, useTheme } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

const FAILURES = {
  clone: "Clone failed",
  sign_in: "Sign in again",
  blocked: "Blocked",
  run: "Turn failed",
  ship: "Hand-off failed",
} as const;

const markColorOf = (row: Row, now: number, theme: Theme) => {
  if (orphaned(row, now) || Ui.guards.error(row.ui)) {
    return theme.danger;
  }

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

  if (Ui.guards.settled(row.ui) && row.rev > seenRev(row.id)) {
    return theme.signal;
  }

  return undefined;
};

const trailingFactOf = (row: Row, now: number, theme: Theme) => {
  if (orphaned(row, now)) {
    return { text: "Not started", color: theme.danger } as const;
  }

  if (Ui.guards.waiting(row.ui)) {
    return { text: "Asked you", color: theme.warning } as const;
  }

  if (Ui.guards.running_command(row.ui)) {
    const cmd = row.ui.command.trim();

    return {
      text: cmd.length > 20 ? `${cmd.slice(0, 19)}…` : cmd,
      color: theme.muted,
    } as const;
  }

  if (Ui.guards.pr_open(row.ui)) {
    return { text: `#${row.ui.number}`, color: theme.success } as const;
  }

  if (Ui.guards.error(row.ui)) {
    const cause = row.ui.cause;
    const label = cause !== undefined && cause in FAILURES ? FAILURES[cause] : "Failed";

    return { text: label, color: theme.danger } as const;
  }

  if (Ui.guards.pulled(row.ui)) {
    return { text: "Pulled", color: theme.muted } as const;
  }

  return { text: ago(row.updated, now), color: theme.quiet } as const;
};

const SessionRow = ({
  row,
  rows,
  depth,
  now,
  theme,
  onSelect,
  onMenu,
}: {
  row: Row;
  rows: Rows;
  depth: number;
  now: number;
  theme: Theme;
  onSelect: (row: Row) => void;
  onMenu: (row: Row) => void;
}) => {
  const markColor = markColorOf(row, now, theme);
  const trailing = trailingFactOf(row, now, theme);
  const threads = row.kind === "captain" ? threadsOf(rows, row.id) : [];
  const subagents = subagentsOf(rows, row.id);
  const subtitle = row.kind === "captain" ? captainSubtitle(row, [...threads, ...subagents]) : "";
  const leftPad = depth * 18;

  return (
    <View>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: leftPad,
          gap: 4,
        }}
      >
        <Pressable onPress={() => onSelect(row)} layout={{ flex: 1, paddingVertical: 13, gap: 3 }}>
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              {row.kind === "captain" && (
                <CaptainAvatar id={row.id} avatar={row.avatar} name={displayName(row)} size={22} />
              )}
              {markColor !== undefined && (
                <View
                  layout={{ width: 7, height: 7 }}
                  style={{ background: markColor, cornerRadius: 4 }}
                />
              )}
              <Text
                fontSize={15}
                fontWeight={row.kind === "captain" ? "semibold" : "medium"}
                color={row.settled ? theme.quiet : theme.text}
                numberOfLines={1}
                layout={{ flex: 1 }}
              >
                {displayName(row) || row.id}
              </Text>
            </View>
            <Text fontSize={12} color={trailing.color}>
              {trailing.text}
            </Text>
          </View>

          {subtitle !== "" && (
            <Text fontSize={12.5} lineHeight={17.5} color={theme.quiet} numberOfLines={1}>
              {subtitle}
            </Text>
          )}
        </Pressable>

        {depth === 0 && (
          <Pressable
            onPress={() => onMenu(row)}
            layout={{ width: 32, height: 36, justifyContent: "center", alignItems: "center" }}
          >
            <Text fontSize={16} color={theme.quiet}>
              ⋯
            </Text>
          </Pressable>
        )}
      </View>
      <Hairline color={theme.line} marginLeft={leftPad} />

      {threads.map((thread) => (
        <SessionRow
          key={thread.id}
          row={thread}
          rows={rows}
          depth={depth + 1}
          now={now}
          theme={theme}
          onSelect={onSelect}
          onMenu={onMenu}
        />
      ))}

      {subagents.map((sub) => (
        <SessionRow
          key={sub.id}
          row={sub}
          rows={rows}
          depth={depth + 1}
          now={now}
          theme={theme}
          onSelect={onSelect}
          onMenu={onMenu}
        />
      ))}
    </View>
  );
};

export const SessionsScreen = ({
  onSelectSession,
  onSelectBox,
  onNewSession,
  onNewBox,
  onOpenSearch,
  onOpenDesk,
  onOpenSettings,
}: {
  onSelectSession: (row: Row) => void;
  onSelectBox: (box: BoxRow) => void;
  onNewSession: (opts?: { repo?: string; kind?: "session" | "captain" }) => void;
  onNewBox: (repo?: string) => void;
  onOpenSearch: () => void;
  onOpenDesk: (item?: string) => void;
  onOpenSettings: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow();
  const seenVersion = useSeenVersion();

  const {
    origin,
    rows,
    boxes,
    projects,
    loaded,
    connection,
    error,
    refresh,
    onUnauthorized,
    onSignOut,
  } = useAppSessions();

  const [showSettled, setShowSettled] = useState(false);
  const [menuRow, setMenuRow] = useState<Row>();
  const [editingRow, setEditingRow] = useState<Row>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const captains = useMemo(() => captainsOf(rows), [rows]);

  const sortedBoxes = useMemo(
    () => [...boxes.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    [boxes],
  );

  const grouped = useMemo(
    () =>
      groups(rows, projects)
        .map((group) => ({
          repo: group.repo,
          rows: group.rows.filter((row) => row.kind !== "captain"),
        }))
        .filter((group) => group.rows.length > 0 || projects.includes(group.repo)),
    [rows, projects],
  );

  const settled = useMemo(() => settledRoots(rows), [rows]);

  const blockers = useMemo(() => blockersOf(rows), [rows]);
  const firstBlocker = blockers[0];

  const handleSettleToggle = async (row: Row) => {
    setActionBusy(true);
    setActionError(undefined);

    try {
      await settle({ ...origin, session: row.id }, row.settled !== true);
      setMenuRow(undefined);
      refresh();
    } catch (error_) {
      reportFailure(error_, onUnauthorized, setActionError);
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (row: Row) => {
    setActionBusy(true);
    setActionError(undefined);

    try {
      await deleteSession({ ...origin, session: row.id });
      setMenuRow(undefined);
      setConfirmDelete(false);
      refresh();
    } catch (error_) {
      reportFailure(error_, onUnauthorized, setActionError);
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingTop: insets.top + 10,
            paddingBottom: insets.bottom + 28,
            paddingHorizontal: 16,
            gap: 16,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text fontSize={30} fontWeight="bold" color={theme.text}>
                Sessions
              </Text>
              {connection !== "open" && (
                <View
                  layout={{ width: 7, height: 7 }}
                  style={{
                    background: connection === "reconnecting" ? theme.warning : theme.quiet,
                    cornerRadius: 4,
                  }}
                />
              )}
            </View>

            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                onPress={onOpenSearch}
                layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
                style={{
                  background: theme.surface,
                  cornerRadius: 17,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <Text fontSize={13} color={theme.muted}>
                  Search
                </Text>
              </Pressable>

              <Pressable
                onPress={() => onOpenDesk()}
                layout={{
                  height: 34,
                  paddingHorizontal: 10,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                }}
                style={{
                  background: blockers.length > 0 ? theme.warningBg : theme.surface,
                  cornerRadius: 17,
                  boxShadow: hairlineRing(blockers.length > 0 ? theme.warning : theme.lineStrong),
                }}
              >
                <Text
                  fontSize={13}
                  fontWeight="medium"
                  color={blockers.length > 0 ? theme.warning : theme.text}
                >
                  Desk
                </Text>
                {blockers.length > 0 && (
                  <Text fontSize={12} fontWeight="bold" color={theme.warning}>
                    {String(blockers.length)}
                  </Text>
                )}
              </Pressable>

              <Pressable
                onPress={onOpenSettings}
                layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
                style={{
                  background: theme.surface,
                  cornerRadius: 17,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <Text fontSize={13} color={theme.muted}>
                  Settings
                </Text>
              </Pressable>

              <Pressable
                onPress={() => onNewSession()}
                layout={{ width: 34, height: 34, justifyContent: "center", alignItems: "center" }}
                style={{
                  background: theme.primaryBg,
                  cornerRadius: 17,
                }}
              >
                <Text fontSize={19} fontWeight="semibold" color={theme.primaryInk}>
                  +
                </Text>
              </Pressable>
            </View>
          </View>

          {firstBlocker !== undefined && (
            <Pressable
              onPress={() => onOpenDesk(firstBlocker.id)}
              layout={{ paddingHorizontal: 14, paddingVertical: 12, gap: 4 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.warning),
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text fontSize={12.5} fontWeight="semibold" color={theme.warning}>
                  {blockers.length > 1
                    ? `${blockers.length} items on Desk`
                    : firstBlocker.kind === "ask"
                      ? "Waiting on you"
                      : "Needs attention"}
                </Text>
                <Text fontSize={12.5} fontWeight="medium" color={theme.accent}>
                  Open Desk →
                </Text>
              </View>
              <Text fontSize={14} lineHeight={20} color={theme.text} numberOfLines={2}>
                {firstBlocker.kind === "ask" ? firstBlocker.ask.question : firstBlocker.detail}
              </Text>
            </Pressable>
          )}

          {menuRow !== undefined && editingRow === undefined && (
            <View
              layout={{ padding: 14, gap: 10 }}
              style={{
                background: theme.surface,
                cornerRadius: 12,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text
                  fontSize={14}
                  fontWeight="semibold"
                  color={theme.text}
                  numberOfLines={1}
                  layout={{ flex: 1 }}
                >
                  {displayName(menuRow) || menuRow.id}
                </Text>
                <Pressable
                  onPress={() => {
                    setMenuRow(undefined);
                    setConfirmDelete(false);
                    setActionError(undefined);
                  }}
                >
                  <Text fontSize={13} color={theme.muted}>
                    Close
                  </Text>
                </Pressable>
              </View>

              {actionError !== undefined && (
                <Text fontSize={12.5} color={theme.danger}>
                  {actionError}
                </Text>
              )}

              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  disabled={actionBusy}
                  onPress={() => {
                    setEditingRow(menuRow);
                    setMenuRow(undefined);
                  }}
                  layout={{ paddingHorizontal: 12, height: 36, justifyContent: "center" }}
                  style={{
                    background: theme.surfaceAlt,
                    cornerRadius: 8,
                    boxShadow: hairlineRing(theme.line),
                  }}
                >
                  <Text fontSize={13} color={theme.text}>
                    {menuRow.kind === "captain" ? "Rename / Portrait" : "Rename"}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={actionBusy}
                  onPress={() => {
                    void handleSettleToggle(menuRow);
                  }}
                  layout={{ paddingHorizontal: 12, height: 36, justifyContent: "center" }}
                  style={{
                    background: theme.surfaceAlt,
                    cornerRadius: 8,
                    boxShadow: hairlineRing(theme.line),
                  }}
                >
                  <Text fontSize={13} color={theme.text}>
                    {menuRow.settled ? "Unsettle" : "Settle"}
                  </Text>
                </Pressable>

                {!confirmDelete ? (
                  <Pressable
                    disabled={actionBusy}
                    onPress={() => setConfirmDelete(true)}
                    layout={{ paddingHorizontal: 12, height: 36, justifyContent: "center" }}
                    style={{
                      background: theme.dangerBg,
                      cornerRadius: 8,
                    }}
                  >
                    <Text fontSize={13} color={theme.danger}>
                      Delete
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    disabled={actionBusy}
                    onPress={() => {
                      void handleDelete(menuRow);
                    }}
                    layout={{ paddingHorizontal: 12, height: 36, justifyContent: "center" }}
                    style={{
                      background: theme.danger,
                      cornerRadius: 8,
                    }}
                  >
                    <Text fontSize={13} fontWeight="semibold" color="#ffffff">
                      {actionBusy ? "Deleting…" : "Confirm delete"}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}

          {editingRow !== undefined && (
            <CaptainIdentityEditor
              origin={origin}
              row={editingRow}
              onClose={() => setEditingRow(undefined)}
              onSaved={() => refresh()}
              onUnauthorized={onUnauthorized}
            />
          )}

          {error !== undefined && (
            <View layout={{ padding: 12 }} style={{ background: theme.dangerBg, cornerRadius: 10 }}>
              <Text fontSize={13.5} lineHeight={20} color={theme.danger}>
                {error}
              </Text>
            </View>
          )}

          {!loaded && (
            <Text fontSize={14} color={theme.quiet}>
              Loading sessions…
            </Text>
          )}

          {captains.length > 0 && (
            <View key={`captains-${seenVersion}`} layout={{ gap: 2 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingBottom: 4,
                }}
              >
                <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                  Captains
                </Text>
                <Pressable
                  onPress={() => onNewSession({ kind: "captain" })}
                  layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
                >
                  <Text fontSize={14} fontWeight="semibold" color={theme.muted}>
                    +
                  </Text>
                </Pressable>
              </View>
              <Hairline color={theme.line} />
              {captains.map((row) => (
                <SessionRow
                  key={row.id}
                  row={row}
                  rows={rows}
                  depth={0}
                  now={now}
                  theme={theme}
                  onSelect={onSelectSession}
                  onMenu={(target) => {
                    setMenuRow(target);
                    setConfirmDelete(false);
                    setActionError(undefined);
                  }}
                />
              ))}
            </View>
          )}

          <View layout={{ gap: 2 }}>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                paddingBottom: 4,
              }}
            >
              <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                Boxes
              </Text>
              <Pressable
                onPress={() => onNewBox()}
                layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
              >
                <Text fontSize={14} fontWeight="semibold" color={theme.muted}>
                  +
                </Text>
              </Pressable>
            </View>
            <Hairline color={theme.line} />
            {sortedBoxes.length === 0 ? (
              <Text fontSize={13} color={theme.quiet} layout={{ paddingVertical: 10 }}>
                No Boxes yet. Tap + to build one.
              </Text>
            ) : (
              sortedBoxes.map((box) => (
                <View key={box.id}>
                  <Pressable
                    onPress={() => onSelectBox(box)}
                    layout={{
                      paddingVertical: 12,
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text fontSize={15} fontWeight="medium" color={theme.text} numberOfLines={1}>
                        {box.name}
                      </Text>
                      <Text fontSize={12} color={theme.quiet} numberOfLines={1}>
                        {`${box.repo}${box.projects.length > 0 ? ` +${box.projects.length}` : ""}`}
                      </Text>
                    </View>
                    {box.kind === "linux" && (
                      <View
                        layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
                        style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                      >
                        <Text fontSize={11} color={theme.muted}>
                          Linux
                        </Text>
                      </View>
                    )}
                  </Pressable>
                  <Hairline color={theme.line} />
                </View>
              ))
            )}
          </View>

          {loaded && captains.length === 0 && grouped.length === 0 && settled.length === 0 && (
            <View layout={{ paddingVertical: 24, gap: 6 }}>
              <Text fontSize={16} fontWeight="semibold" color={theme.text}>
                No sessions yet
              </Text>
              <Text fontSize={14} lineHeight={21} color={theme.muted}>
                Tap + to start a Thread or Captain on a repository.
              </Text>
            </View>
          )}

          {grouped.map((group) => (
            <View key={`${group.repo}-${seenVersion}`} layout={{ gap: 2 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingBottom: 4,
                }}
              >
                <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                  {group.repo}
                </Text>
                <Pressable
                  onPress={() => onNewSession({ repo: group.repo, kind: "session" })}
                  layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
                >
                  <Text fontSize={14} fontWeight="semibold" color={theme.muted}>
                    +
                  </Text>
                </Pressable>
              </View>
              <Hairline color={theme.line} />
              {group.rows.length === 0 ? (
                <Text fontSize={13} color={theme.quiet} layout={{ paddingVertical: 10 }}>
                  No active threads
                </Text>
              ) : (
                group.rows.map((row) => (
                  <SessionRow
                    key={row.id}
                    row={row}
                    rows={rows}
                    depth={0}
                    now={now}
                    theme={theme}
                    onSelect={onSelectSession}
                    onMenu={(target) => {
                      setMenuRow(target);
                      setConfirmDelete(false);
                      setActionError(undefined);
                    }}
                  />
                ))
              )}
            </View>
          ))}

          {settled.length > 0 && (
            <View layout={{ gap: 2 }}>
              <Pressable
                onPress={() => setShowSettled((value) => !value)}
                layout={{
                  minHeight: 44,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text fontSize={13} fontWeight="medium" color={theme.quiet}>
                  {`Settled (${settled.length})`}
                </Text>
                <Text fontSize={13} color={theme.muted}>
                  {showSettled ? "Hide" : "Show"}
                </Text>
              </Pressable>

              {showSettled &&
                settled.map((row) => (
                  <SessionRow
                    key={row.id}
                    row={row}
                    rows={rows}
                    depth={0}
                    now={now}
                    theme={theme}
                    onSelect={onSelectSession}
                    onMenu={(target) => {
                      setMenuRow(target);
                      setConfirmDelete(false);
                      setActionError(undefined);
                    }}
                  />
                ))}
            </View>
          )}

          <View layout={{ paddingTop: 12 }}>
            <Hairline color={theme.line} />
            <Pressable onPress={onSignOut} layout={{ height: 44, justifyContent: "center" }}>
              <Text fontSize={14} color={theme.quiet}>
                Sign out
              </Text>
            </Pressable>
          </View>
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
