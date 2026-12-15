import { useCallback, useMemo, useRef, useState } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useKeyboardInset,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { PrEntry } from "../../../src/protocol/session.ts";
import type { PrList, PrStatus, PrThread } from "../../../src/protocol/session.ts";
import { quoteThreads } from "../../../src/ui/review-quote.ts";
import {
  attachToPr,
  changes,
  prAction,
  pullRequests,
  submit,
  uploadBytes,
} from "../../../src/protocol/client.ts";
import {
  base64ToBytes,
  reportFailure,
  nextIdempotencyKey,
  openExternalUrl,
  pickAttachment,
} from "../auth.ts";
import { RichMessage } from "../components/RichMessage.tsx";
import { parseDiff } from "../diff.ts";
import { useAppSessions, useLiveLoad } from "../live.ts";
import { RetryKeys } from "../retry.ts";
import {
  diffColors,
  Hairline,
  hairlineRing,
  Pressable,
  SegmentedControl,
  useTheme,
} from "../theme.tsx";

type PrTab = "summary" | "timeline" | "files";

export const PrScreen = ({
  sessionId,
  repo,
  onSentToChat,
}: {
  sessionId: string;
  repo: string;
  onSentToChat: () => void;
}) => {
  const theme = useTheme();
  const colors = diffColors(theme);

  const checkColors = new Map([
    ["SUCCESS", theme.success],
    ["FAILURE", theme.danger],
  ]);

  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const { origin, rows, onUnauthorized } = useAppSessions();
  const endpoint = useMemo(() => ({ ...origin, session: sessionId }), [origin, sessionId]);
  const liveRev = rows.get(sessionId)?.rev ?? 0;

  const [tab, setTab] = useState<PrTab>("summary");
  const [list, setList] = useState<PrList>();
  const [prDiff, setPrDiff] = useState("");
  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [linkNumber, setLinkNumber] = useState("");
  const [attachComment, setAttachComment] = useState("");
  const [notice, setNotice] = useState<string>();
  const keysRef = useRef<RetryKeys>(new RetryKeys(nextIdempotencyKey));

  const read = useCallback(
    async (current: () => boolean) => {
      const [prs, diffRes] = await Promise.all([
        pullRequests(endpoint),
        changes(endpoint, "pr").catch(() => ({ diff: "" })),
      ]);

      if (!current()) {
        return;
      }

      setList(prs);
      setPrDiff(diffRes.diff);
    },
    [endpoint],
  );

  const { error, setError, loading, reload: load } = useLiveLoad(read, liveRev, onUnauthorized);

  const handleLinkPr = async () => {
    const parsed = Number.parseInt(linkNumber.trim(), 10);

    if (!Number.isInteger(parsed) || parsed <= 0 || busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    const key = keysRef.current.keyFor("pr-link", String(parsed), "pr-link");

    try {
      await prAction(endpoint, { action: "link", number: parsed }, key);
      keysRef.current.clear("pr-link");
      setLinkNumber("");
      setNotice(`Linked PR #${parsed}`);
      await load();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleAttachMedia = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);
    setNotice(undefined);

    try {
      const picked = await pickAttachment();

      if (!picked.ok || picked.base64 === "") {
        return;
      }

      const uploaded = await uploadBytes(
        endpoint,
        base64ToBytes(picked.base64),
        picked.mimeType || "application/octet-stream",
        picked.name || "attachment",
      );

      const comment = attachComment.trim();

      const key = keysRef.current.keyFor(
        "pr-attach",
        JSON.stringify({ file: uploaded.file, comment }),
        "pr-attach",
      );

      await attachToPr(
        endpoint,
        {
          files: [uploaded.file],
          comment: comment === "" ? undefined : comment,
          place: "comment",
        },
        key,
      );
      keysRef.current.clear("pr-attach");
      setAttachComment("");
      setNotice(`Attached ${picked.name} to PR`);
      await load();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleReplyThread = async (pr: PrStatus, thread: PrThread) => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    const text = quoteThreads(pr, [thread]);
    const key = keysRef.current.keyFor("pr-thread", `${pr.number}:${thread.id}`, "pr-thread");

    try {
      await submit(endpoint, text, key);
      keysRef.current.clear("pr-thread");
      onSentToChat();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const entries = list?.entries ?? [];
  const latest = entries[0];
  const latestPr = latest !== undefined && PrEntry.guards.available(latest) ? latest.pr : undefined;
  const diffFiles = useMemo(() => parseDiff(prDiff), [prDiff]);

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <View layout={{ paddingHorizontal: 16, paddingVertical: 10, gap: 8 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View layout={{ flex: 1 }}>
            <SegmentedControl
              options={[
                { value: "summary", label: "Summary" },
                { value: "timeline", label: "Timeline" },
                { value: "files", label: `Files (${diffFiles.length})` },
              ]}
              value={tab}
              onChange={setTab}
              theme={theme}
            />
          </View>
          <Pressable
            onPress={() => {
              void load();
            }}
            layout={{ height: 36, paddingHorizontal: 10, justifyContent: "center" }}
            style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
          >
            <Text fontSize={12.5} color={theme.text}>
              Refresh
            </Text>
          </Pressable>
        </View>
      </View>

      <Hairline color={theme.line} />

      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: Math.max(insets.bottom, keyboard) + 28,
            gap: 14,
          }}
        >
          {error !== undefined && (
            <View layout={{ padding: 12 }} style={{ background: theme.dangerBg, cornerRadius: 10 }}>
              <Text fontSize={13} color={theme.danger}>
                {error}
              </Text>
            </View>
          )}

          {notice !== undefined && (
            <View
              layout={{ padding: 12 }}
              style={{ background: theme.successBg, cornerRadius: 10 }}
            >
              <Text fontSize={13} color={theme.success}>
                {notice}
              </Text>
            </View>
          )}

          {loading && (
            <Text fontSize={14} color={theme.quiet}>
              Loading PR status…
            </Text>
          )}

          {tab === "summary" && (
            <>
              {!loading && entries.length === 0 && (
                <View layout={{ gap: 6 }}>
                  <Text fontSize={15} fontWeight="semibold" color={theme.text}>
                    No pull request linked yet
                  </Text>
                  <Text fontSize={13.5} lineHeight={20} color={theme.muted}>
                    Ask the agent to push and open a PR, or link an existing PR number from {repo}.
                  </Text>
                </View>
              )}

              {entries.map((entry) =>
                PrEntry.match(entry, {
                  unavailable: (item) => (
                    <View
                      key={item.number}
                      layout={{ padding: 14, gap: 6 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 12,
                        boxShadow: hairlineRing(theme.danger),
                      }}
                    >
                      <Text fontSize={15} fontWeight="semibold" color={theme.text}>
                        {`PR #${item.number}`}
                      </Text>
                      <Text fontSize={13} color={theme.danger}>
                        {item.detail}
                      </Text>
                    </View>
                  ),
                  available: ({ number, url, pr }) => (
                    <View
                      key={number}
                      layout={{ padding: 14, gap: 12 }}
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
                          gap: 8,
                        }}
                      >
                        <Text
                          fontSize={16}
                          fontWeight="semibold"
                          color={theme.text}
                          layout={{ flex: 1 }}
                        >
                          {`#${number} ${pr.title}`}
                        </Text>
                        <View
                          layout={{ paddingHorizontal: 8, paddingVertical: 3 }}
                          style={{
                            background: {
                              merged: theme.successBg,
                              closed: theme.dangerBg,
                              open: theme.surfaceAlt,
                              draft: theme.surfaceAlt,
                            }[pr.state],
                            cornerRadius: 6,
                          }}
                        >
                          <Text
                            fontSize={11.5}
                            fontWeight="semibold"
                            color={
                              {
                                merged: theme.success,
                                closed: theme.danger,
                                open: theme.text,
                                draft: theme.text,
                              }[pr.state]
                            }
                          >
                            {pr.state.toUpperCase()}
                          </Text>
                        </View>
                      </View>

                      <Text fontSize={12.5} color={theme.muted}>
                        {`${pr.head} → ${pr.base} · Checks: ${pr.checksRollup} · Mergeable: ${pr.mergeable}${pr.reviewDecision ? ` · ${pr.reviewDecision}` : ""}`}
                      </Text>

                      <Text fontSize={12} color={theme.quiet}>
                        {[
                          `Author: @${pr.author.login}`,
                          pr.reviewers.length > 0
                            ? `Reviewers: ${pr.reviewers.map((r) => `@${r.login}`).join(", ")}`
                            : "",
                        ]
                          .filter((part) => part !== "")
                          .join(" · ")}
                      </Text>

                      {pr.labels.length > 0 && (
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {pr.labels.map((label) => (
                            <View
                              key={label}
                              layout={{ paddingHorizontal: 8, paddingVertical: 3 }}
                              style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                            >
                              <Text fontSize={11.5} color={theme.muted}>
                                {label}
                              </Text>
                            </View>
                          ))}
                        </View>
                      )}

                      {pr.body.trim() !== "" && (
                        <View layout={{ gap: 4 }}>
                          <Hairline color={theme.line} />
                          <RichMessage text={pr.body} theme={theme} blockedOrigin={origin.base} />
                        </View>
                      )}

                      <Pressable
                        onPress={() => {
                          void openExternalUrl(url);
                        }}
                        layout={{
                          alignSelf: "flex-start",
                          height: 34,
                          paddingHorizontal: 12,
                          justifyContent: "center",
                        }}
                        style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
                      >
                        <Text fontSize={13} color={theme.link}>
                          Open on GitHub →
                        </Text>
                      </Pressable>

                      {pr.checks.length > 0 && (
                        <View layout={{ gap: 6 }}>
                          <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                            {`Checks (${pr.checks.length})`}
                          </Text>
                          {pr.checks.map((check, idx) => (
                            <Pressable
                              key={`${check.name}-${idx}`}
                              onPress={() => {
                                if (check.url !== null) {
                                  void openExternalUrl(check.url);
                                }
                              }}
                              layout={{
                                flexDirection: "row",
                                justifyContent: "space-between",
                                alignItems: "center",
                                paddingVertical: 4,
                              }}
                            >
                              <Text
                                fontSize={13}
                                color={theme.text}
                                numberOfLines={1}
                                layout={{ flex: 1 }}
                              >
                                {check.name}
                              </Text>
                              <Text
                                fontSize={12}
                                color={checkColors.get(check.conclusion ?? "") ?? theme.warning}
                              >
                                {check.conclusion ?? check.status}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      )}

                      {pr.threads.length > 0 && (
                        <View layout={{ gap: 8 }}>
                          <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                            {`Unresolved review threads (${pr.threads.length})`}
                          </Text>
                          {pr.threads.map((thread) => (
                            <View
                              key={thread.id}
                              layout={{ padding: 10, gap: 6 }}
                              style={{
                                background: theme.bg,
                                cornerRadius: 8,
                                boxShadow: hairlineRing(theme.line),
                              }}
                            >
                              <Text fontSize={12} fontWeight="semibold" color={theme.muted}>
                                {`@${thread.author} · ${thread.path}${thread.line !== null ? `:${thread.line}` : ""}`}
                              </Text>
                              <Text fontSize={13} lineHeight={19} color={theme.text}>
                                {thread.body}
                              </Text>
                              <Pressable
                                disabled={busy}
                                onPress={() => {
                                  void handleReplyThread(pr, thread);
                                }}
                                layout={{
                                  alignSelf: "flex-start",
                                  height: 30,
                                  paddingHorizontal: 10,
                                  justifyContent: "center",
                                }}
                                style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                              >
                                <Text fontSize={12} color={theme.link}>
                                  Send to thread →
                                </Text>
                              </Pressable>
                            </View>
                          ))}
                        </View>
                      )}
                    </View>
                  ),
                }),
              )}

              {latest !== undefined && (
                <View
                  layout={{ padding: 14, gap: 8 }}
                  style={{
                    background: theme.surface,
                    cornerRadius: 12,
                    boxShadow: hairlineRing(theme.line),
                  }}
                >
                  <Text fontSize={13} fontWeight="semibold" color={theme.text}>
                    Attach media to PR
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
                      placeholder="Optional comment…"
                      onTextChanged={(change) => setAttachComment(change.text)}
                      layout={{ minHeight: 22 }}
                    />
                  </View>
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      void handleAttachMedia();
                    }}
                    layout={{
                      alignSelf: "flex-start",
                      height: 36,
                      paddingHorizontal: 12,
                      justifyContent: "center",
                    }}
                    style={{ background: theme.primaryBg, cornerRadius: 8 }}
                  >
                    <Text fontSize={13} fontWeight="semibold" color={theme.primaryInk}>
                      {busy ? "Uploading…" : "Pick & attach to PR"}
                    </Text>
                  </Pressable>
                </View>
              )}

              <View
                layout={{ padding: 14, gap: 8 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 12,
                  boxShadow: hairlineRing(theme.line),
                }}
              >
                <Text fontSize={13} fontWeight="semibold" color={theme.text}>
                  Link existing PR
                </Text>
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <View
                    layout={{ flex: 1, paddingHorizontal: 10, paddingVertical: 8 }}
                    style={{
                      background: theme.bg,
                      cornerRadius: 8,
                      boxShadow: hairlineRing(theme.lineStrong),
                    }}
                  >
                    <TextInput
                      placeholder="PR number (e.g. 42)"
                      onTextChanged={(change) => setLinkNumber(change.text)}
                      layout={{ minHeight: 22 }}
                    />
                  </View>
                  <Pressable
                    disabled={busy || linkNumber.trim() === ""}
                    onPress={() => {
                      void handleLinkPr();
                    }}
                    layout={{ height: 38, paddingHorizontal: 14, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
                  >
                    <Text fontSize={13} fontWeight="medium" color={theme.text}>
                      Link
                    </Text>
                  </Pressable>
                </View>
              </View>
            </>
          )}

          {tab === "timeline" && (
            <View layout={{ gap: 12 }}>
              {latestPr === undefined ? (
                <Text fontSize={14} color={theme.quiet}>
                  No pull request timeline available.
                </Text>
              ) : (
                <>
                  {latestPr.commits.length > 0 && (
                    <View layout={{ gap: 8 }}>
                      <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                        {`Commits (${latestPr.commits.length})`}
                      </Text>
                      {latestPr.commits.map((commit) => (
                        <Pressable
                          key={commit.sha}
                          onPress={() => {
                            void openExternalUrl(commit.url);
                          }}
                          layout={{ padding: 12, gap: 4 }}
                          style={{
                            background: theme.surface,
                            cornerRadius: 10,
                            boxShadow: hairlineRing(theme.line),
                          }}
                        >
                          <Text fontSize={13.5} fontWeight="medium" color={theme.text}>
                            {commit.title}
                          </Text>
                          <Text fontSize={12} color={theme.quiet}>
                            {`${commit.sha.slice(0, 7)} · ${commit.author}`}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  )}

                  {latestPr.comments.length > 0 && (
                    <View layout={{ gap: 8 }}>
                      <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                        {`Comments (${latestPr.comments.length})`}
                      </Text>
                      {latestPr.comments.map((comment) => (
                        <View
                          key={comment.id}
                          layout={{ padding: 12, gap: 6 }}
                          style={{
                            background: theme.surface,
                            cornerRadius: 10,
                            boxShadow: hairlineRing(theme.line),
                          }}
                        >
                          <Text fontSize={12} fontWeight="semibold" color={theme.muted}>
                            {`@${comment.author}`}
                          </Text>
                          <RichMessage
                            text={comment.body}
                            theme={theme}
                            blockedOrigin={origin.base}
                          />
                        </View>
                      ))}
                    </View>
                  )}

                  {latestPr.commits.length === 0 && latestPr.comments.length === 0 && (
                    <Text fontSize={14} color={theme.quiet}>
                      No commits or comments yet.
                    </Text>
                  )}
                </>
              )}
            </View>
          )}

          {tab === "files" && (
            <View layout={{ gap: 10 }}>
              {diffFiles.length === 0 ? (
                <Text fontSize={14} color={theme.quiet}>
                  No PR diff available.
                </Text>
              ) : (
                diffFiles.map((file) => {
                  const expanded = expandedFiles.has(file.path);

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
                        onPress={() =>
                          setExpandedFiles((cur) => {
                            const next = new Set(cur);

                            if (next.has(file.path)) {
                              next.delete(file.path);
                            } else {
                              next.add(file.path);
                            }

                            return next;
                          })
                        }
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
                        <View layout={{ flexDirection: "row", gap: 6 }}>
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
                          {file.lines.map((line, idx) => (
                            <View
                              key={idx}
                              layout={{
                                flexDirection: "row",
                                gap: 6,
                                paddingHorizontal: 4,
                                paddingVertical: 1,
                              }}
                              style={{
                                background: colors[line.kind].background,
                                cornerRadius: 3,
                              }}
                            >
                              <Text fontSize={10.5} color={theme.quiet} layout={{ width: 30 }}>
                                {String((line.kind === "del" ? line.oldLine : line.newLine) ?? "")}
                              </Text>
                              <Text
                                fontSize={11.5}
                                lineHeight={16.5}
                                color={colors[line.kind].color}
                                layout={{ flex: 1 }}
                              >
                                {line.text || " "}
                              </Text>
                            </View>
                          ))}
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </View>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
