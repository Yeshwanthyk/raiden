import { useCallback, useMemo, useRef, useState } from "react";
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
import type { Row } from "../../../src/protocol/home.ts";
import { crewOf, displayName } from "../../../src/protocol/list.ts";
import { changes, submit } from "../../../src/protocol/client.ts";
import { errorMessage, nextIdempotencyKey, reportFailure } from "../auth.ts";
import { feedbackMessage } from "../../../src/ui/review.ts";
import { parseDiff } from "../diff.ts";
import type { DiffFile, DiffReviewComment, ParsedDiffLine } from "../diff.ts";
import { useAppSessions, useLiveLoad } from "../live.ts";
import { RetryKeys } from "../retry.ts";
import { diffColors, Hairline, hairlineRing, Pressable, useTheme } from "../theme.tsx";

const INITIAL_DIFF_LINES = 150;

type CrewDiff = {
  readonly row: Row;
  readonly files: ReadonlyArray<DiffFile>;
  readonly error?: string;
};

export const ChangesScreen = ({
  sessionId,
  repo,
  kind,
  onSelectSession,
  onSentToChat,
}: {
  sessionId: string;
  repo: string;
  kind?: "session" | "captain" | "subagent";
  onSelectSession: (row: Row) => void;
  onSentToChat: () => void;
}) => {
  const theme = useTheme();
  const colors = diffColors(theme);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const { origin, rows, onUnauthorized } = useAppSessions();
  const endpoint = useMemo(() => ({ ...origin, session: sessionId }), [origin, sessionId]);
  const liveRev = rows.get(sessionId)?.rev ?? 0;

  const [diff, setDiff] = useState("");
  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(new Set());
  const [fullFiles, setFullFiles] = useState<ReadonlySet<string>>(new Set());
  const [expandedCrew, setExpandedCrew] = useState<ReadonlySet<string>>(new Set());

  const [draftTarget, setDraftTarget] = useState<{
    readonly file: string;
    readonly line: number;
    readonly side: "additions" | "deletions";
    readonly code: string;
  }>();

  const [draftNote, setDraftNote] = useState("");
  const [comments, setComments] = useState<ReadonlyArray<DiffReviewComment>>([]);
  const [sending, setSending] = useState(false);
  const [crewDiffs, setCrewDiffs] = useState<ReadonlyArray<CrewDiff>>([]);
  const keysRef = useRef<RetryKeys>(new RetryKeys(nextIdempotencyKey));

  const crew = useMemo(
    () => (kind === "captain" ? crewOf(rows, sessionId).filter((r) => r.settled !== true) : []),
    [kind, rows, sessionId],
  );

  const read = useCallback(
    async (current: () => boolean) => {
      const result = await changes(endpoint, "session");

      if (!current()) {
        return;
      }

      setDiff(result.diff);

      const parsed = parseDiff(result.diff);

      if (parsed.length <= 3) {
        setExpandedFiles(new Set(parsed.map((f) => f.path)));
      }

      const crewResults = await Promise.all(
        crew.map(async (member) => {
          try {
            const res = await changes({ ...origin, session: member.id }, "session");

            return { row: member, files: parseDiff(res.diff) } satisfies CrewDiff;
          } catch (error) {
            return {
              row: member,
              files: [],
              error: errorMessage(error),
            } satisfies CrewDiff;
          }
        }),
      );

      if (current()) {
        setCrewDiffs(crewResults);
      }
    },
    [endpoint, crew, origin],
  );

  const { error, setError, loading, reload: load } = useLiveLoad(read, liveRev, onUnauthorized);

  const files = useMemo(() => parseDiff(diff), [diff]);

  const toggleFile = (path: string) => {
    setExpandedFiles((current) => {
      const next = new Set(current);

      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });
  };

  const selectLine = (path: string, line: ParsedDiffLine) => {
    if (line.kind === "del" && line.oldLine !== undefined) {
      setDraftTarget({ file: path, line: line.oldLine, side: "deletions", code: line.text });
    } else if ((line.kind === "add" || line.kind === "ctx") && line.newLine !== undefined) {
      setDraftTarget({ file: path, line: line.newLine, side: "additions", code: line.text });
    }
  };

  const addComment = () => {
    if (draftTarget === undefined || draftNote.trim() === "") {
      return;
    }

    setComments((current) => [
      ...current,
      {
        id: nextIdempotencyKey("rc"),
        file: draftTarget.file,
        line: draftTarget.line,
        side: draftTarget.side,
        code: draftTarget.code,
        text: draftNote.trim(),
      },
    ]);
    setDraftTarget(undefined);
    setDraftNote("");
  };

  const sendReviewComments = async () => {
    if (comments.length === 0 || sending) {
      return;
    }

    void Keyboard.dismiss();
    setSending(true);
    setError(undefined);

    const body = feedbackMessage(comments);
    const key = keysRef.current.keyFor("review", body, "review");

    try {
      await submit(endpoint, body, key);
      keysRef.current.clear("review");
      setComments([]);
      onSentToChat();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setSending(false);
    }
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingVertical: 10,
        }}
        style={{ background: theme.surface, boxShadow: hairlineRing(theme.line) }}
      >
        <Text fontSize={13} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
          {`${repo} · ${files.length} changed file${files.length === 1 ? "" : "s"}`}
        </Text>
        <Pressable
          onPress={() => {
            void load();
          }}
          layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
          style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
        >
          <Text fontSize={12.5} color={theme.text}>
            Refresh
          </Text>
        </Pressable>
      </View>

      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 14,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, keyboard) + 28,
            gap: 12,
          }}
        >
          {error !== undefined && (
            <View layout={{ padding: 12 }} style={{ background: theme.dangerBg, cornerRadius: 10 }}>
              <Text fontSize={13} color={theme.danger}>
                {error}
              </Text>
            </View>
          )}

          {loading && (
            <Text fontSize={14} color={theme.quiet}>
              Loading diff…
            </Text>
          )}

          {!loading && files.length === 0 && crewDiffs.length === 0 && (
            <View layout={{ paddingVertical: 24, gap: 4 }}>
              <Text fontSize={15} fontWeight="semibold" color={theme.text}>
                Working tree is clean
              </Text>
              <Text fontSize={13.5} color={theme.muted}>
                No uncommitted or unmerged changes against base.
              </Text>
            </View>
          )}

          {crewDiffs.length > 0 && (
            <View layout={{ gap: 8 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                Crew changes
              </Text>
              {crewDiffs.map((item) => {
                const open = expandedCrew.has(item.row.id);

                return (
                  <View
                    key={item.row.id}
                    layout={{ padding: 12, gap: 8 }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.line),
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
                      <Pressable
                        onPress={() =>
                          setExpandedCrew((cur) => {
                            const next = new Set(cur);

                            if (next.has(item.row.id)) {
                              next.delete(item.row.id);
                            } else {
                              next.add(item.row.id);
                            }

                            return next;
                          })
                        }
                        layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}
                      >
                        <Text
                          fontSize={14}
                          fontWeight="medium"
                          color={theme.text}
                          numberOfLines={1}
                          layout={{ flex: 1 }}
                        >
                          {displayName(item.row) || item.row.id}
                        </Text>
                        <Text fontSize={12} color={item.error ? theme.danger : theme.muted}>
                          {item.error ??
                            `${item.files.length} file${item.files.length === 1 ? "" : "s"}`}
                        </Text>
                      </Pressable>
                      <Pressable onPress={() => onSelectSession(item.row)}>
                        <Text fontSize={12} color={theme.link}>
                          Open →
                        </Text>
                      </Pressable>
                    </View>

                    {open && item.files.length > 0 && (
                      <View layout={{ gap: 4 }}>
                        <Hairline color={theme.line} />
                        {item.files.map((f) => (
                          <View
                            key={f.path}
                            layout={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              paddingVertical: 3,
                            }}
                          >
                            <Text
                              fontSize={12.5}
                              color={theme.muted}
                              numberOfLines={1}
                              layout={{ flex: 1 }}
                            >
                              {f.path}
                            </Text>
                            <Text fontSize={12} color={theme.quiet}>
                              {`+${f.additions} -${f.deletions}`}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )}

          {draftTarget !== undefined && (
            <View
              layout={{ padding: 12, gap: 8 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.accent),
              }}
            >
              <Text fontSize={12} fontWeight="semibold" color={theme.accent}>
                {`Comment on ${draftTarget.file}:${draftTarget.line}${draftTarget.side === "deletions" ? " (removed line)" : ""}`}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={2}>
                {draftTarget.code}
              </Text>
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
                style={{
                  background: theme.bg,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  multiline
                  placeholder="Write review comment…"
                  onTextChanged={(change) => setDraftNote(change.text)}
                  layout={{ minHeight: 40 }}
                />
              </View>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  onPress={addComment}
                  disabled={draftNote.trim() === ""}
                  layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                  style={{ background: theme.primaryBg, cornerRadius: 8 }}
                >
                  <Text fontSize={13} fontWeight="semibold" color={theme.primaryInk}>
                    Add comment
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setDraftTarget(undefined);
                    setDraftNote("");
                  }}
                  layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
                >
                  <Text fontSize={13} color={theme.muted}>
                    Cancel
                  </Text>
                </Pressable>
              </View>
            </View>
          )}

          {comments.length > 0 && (
            <View
              layout={{ padding: 12, gap: 8 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <Text fontSize={12.5} fontWeight="semibold" color={theme.text}>
                {`Pending review comments (${comments.length})`}
              </Text>
              {comments.map((c) => (
                <View
                  key={c.id}
                  layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}
                >
                  <Text fontSize={12.5} color={theme.muted} layout={{ flex: 1 }}>
                    {`${c.file}:${c.line}: ${c.text}`}
                  </Text>
                  <Pressable onPress={() => setComments((cur) => cur.filter((x) => x.id !== c.id))}>
                    <Text fontSize={12} color={theme.danger}>
                      Remove
                    </Text>
                  </Pressable>
                </View>
              ))}
              <Pressable
                disabled={sending}
                onPress={() => {
                  void sendReviewComments();
                }}
                layout={{ height: 40, justifyContent: "center", alignItems: "center" }}
                style={{ background: theme.primaryBg, cornerRadius: 8 }}
              >
                <Text fontSize={13.5} fontWeight="semibold" color={theme.primaryInk}>
                  {sending ? "Sending…" : "Send review comments to thread"}
                </Text>
              </Pressable>
            </View>
          )}

          {files.map((file) => {
            const expanded = expandedFiles.has(file.path);
            const showFull = fullFiles.has(file.path);
            const clipped = !showFull && file.lines.length > INITIAL_DIFF_LINES;
            const visibleLines = clipped ? file.lines.slice(0, INITIAL_DIFF_LINES) : file.lines;

            return (
              <View
                key={file.path}
                layout={{ gap: 6 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 10,
                  boxShadow: hairlineRing(theme.line),
                }}
              >
                <Pressable
                  onPress={() => toggleFile(file.path)}
                  layout={{
                    paddingHorizontal: 12,
                    paddingVertical: 11,
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Text
                    fontSize={13.5}
                    fontWeight="medium"
                    color={theme.text}
                    numberOfLines={1}
                    layout={{ flex: 1 }}
                  >
                    {file.path}
                  </Text>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text fontSize={12} color={theme.success}>
                      {`+${file.additions}`}
                    </Text>
                    <Text fontSize={12} color={theme.danger}>
                      {`-${file.deletions}`}
                    </Text>
                    <Text fontSize={12} color={theme.quiet}>
                      {expanded ? "▾" : "▸"}
                    </Text>
                  </View>
                </Pressable>

                {expanded && (
                  <View layout={{ paddingHorizontal: 8, paddingBottom: 10, gap: 1 }}>
                    <Hairline color={theme.line} />
                    {visibleLines.map((line, idx) => {
                      const lineNo = line.kind === "del" ? line.oldLine : line.newLine;

                      return (
                        <Pressable
                          key={idx}
                          onPress={() => selectLine(file.path, line)}
                          layout={{
                            flexDirection: "row",
                            gap: 6,
                            paddingHorizontal: 4,
                            paddingVertical: 2,
                          }}
                          style={{
                            background: colors[line.kind].background,
                            cornerRadius: 3,
                          }}
                        >
                          <Text fontSize={10.5} color={theme.quiet} layout={{ width: 30 }}>
                            {lineNo !== undefined ? String(lineNo) : ""}
                          </Text>
                          <Text
                            fontSize={11.5}
                            lineHeight={16.5}
                            color={colors[line.kind].color}
                            layout={{ flex: 1 }}
                          >
                            {line.text || " "}
                          </Text>
                        </Pressable>
                      );
                    })}

                    {clipped && (
                      <Pressable
                        onPress={() => setFullFiles((cur) => new Set(cur).add(file.path))}
                        layout={{ paddingVertical: 6, paddingHorizontal: 6 }}
                      >
                        <Text fontSize={12} color={theme.link}>
                          {`Show all ${file.lines.length} lines`}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
