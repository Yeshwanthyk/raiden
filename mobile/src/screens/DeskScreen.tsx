import { useMemo, useRef, useState } from "react";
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
import type { TextInputRef } from "nitro-ui-renderer";
import { audit, feedOf, needsReview, progressOf } from "../../../src/protocol/desk.ts";
import type { Ask, Blocker, Brief } from "../../../src/protocol/desk.ts";
import type { Row } from "../../../src/protocol/home.ts";
import { displayName } from "../../../src/protocol/list.ts";
import {
  answerAsk,
  dismissBrief,
  rerun,
  retryClone,
  sendFeedback,
} from "../../../src/protocol/client.ts";
import { nextIdempotencyKey, writeClipboard, reportFailure } from "../auth.ts";
import { FileAttachments, RichMessage, VisualCard } from "../components/RichMessage.tsx";
import { ago, useAppSessions, useDeskView, useNow } from "../live.ts";
import { RetryKeys } from "../retry.ts";
import { Hairline, hairlineRing, Pressable, SegmentedControl, useTheme } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

type DeskTab = "queue" | "activity" | "audit";

const callOf = (brief: Brief) => {
  const prefix = `${brief.session}:`;

  return brief.id.startsWith(prefix) ? brief.id.slice(prefix.length) : undefined;
};

const formatDuration = (ms: number | undefined) => {
  if (ms === undefined) {
    return "—";
  }

  const seconds = Math.max(1, Math.round(ms / 1000));

  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  return `${(minutes / 60).toFixed(1)}h`;
};

const AskBlockerCard = ({
  ask,
  highlighted,
  now,
  theme,
  onLater,
  onOpenThread,
  onAnswered,
}: {
  ask: Ask;
  highlighted: boolean;
  now: number;
  theme: Theme;
  onLater: () => void;
  onOpenThread: (row: Row, call?: string) => void;
  onAnswered: () => void;
}) => {
  const { origin, onUnauthorized } = useAppSessions();
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [moved, setMoved] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [noiseOpen, setNoiseOpen] = useState(false);
  const [noiseNote, setNoiseNote] = useState("");
  const [rated, setRated] = useState<"useful" | "noise">();
  const inputRef = useRef<TextInputRef>(null);
  const keysRef = useRef<RetryKeys>(new RetryKeys(nextIdempotencyKey));

  const sendAnswer = async (text: string) => {
    const clean = text.trim();

    if (clean === "" || busy || ask.call === undefined) {
      return;
    }

    void Keyboard.dismiss();
    setBusy(true);
    setError(undefined);
    setMoved(undefined);

    const key = keysRef.current.keyFor(
      "answer",
      JSON.stringify({ session: ask.row.id, call: ask.call, text: clean }),
      "desk-ans",
    );

    try {
      const result = await answerAsk(
        { ...origin, session: ask.row.id },
        { call: ask.call, text: clean, by: "desk" },
        key,
      );

      keysRef.current.clear("answer");

      if (!result.sent) {
        setMoved(
          {
            answered: "Already answered elsewhere. Copy your draft below if you still need it.",
            newer: "Replaced by a newer question. Copy your draft below if needed.",
            gone: "This question is no longer open.",
          }[result.moved],
        );
        setReply(clean);
        inputRef.current?.setText(clean);

        return;
      }

      setReply("");
      inputRef.current?.setText("");
      onAnswered();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const submitVerdict = async (verdict: "useful" | "noise", note?: string) => {
    if (ask.call === undefined || busy) {
      return;
    }

    setBusy(true);

    try {
      const trimmed = note?.trim() ?? "";

      await sendFeedback(
        origin,
        trimmed === ""
          ? { session: ask.row.id, call: ask.call, verdict }
          : { session: ask.row.id, call: ask.call, verdict, note: trimmed },
      );
      setRated(verdict);
      setNoiseOpen(false);
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const breadcrumb = ask.chain.map((item) => displayName(item) || item.id).join(" › ");

  return (
    <View
      layout={{ padding: 14, gap: 10 }}
      style={{
        background: theme.surface,
        cornerRadius: 12,
        boxShadow: hairlineRing(highlighted ? theme.accent : theme.warning),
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
          fontSize={12}
          fontWeight="semibold"
          color={theme.warning}
          numberOfLines={1}
          layout={{ flex: 1 }}
        >
          {breadcrumb}
        </Text>
        <Text fontSize={11.5} color={theme.quiet}>
          {ago(ask.row.updated, now)}
        </Text>
      </View>

      <Text fontSize={15.5} lineHeight={22} fontWeight="semibold" color={theme.text}>
        {ask.question}
      </Text>

      {ask.why !== undefined && ask.why.trim() !== "" && (
        <Text fontSize={13.5} lineHeight={19.5} color={theme.muted}>
          {ask.why}
        </Text>
      )}

      {ask.visual !== undefined && (
        <VisualCard origin={origin} sessionId={ask.row.id} rev={ask.visual} theme={theme} />
      )}

      {ask.options.length > 0 && (
        <View layout={{ gap: 8 }}>
          {ask.options.map((option) => (
            <Pressable
              key={option.label}
              disabled={busy || ask.call === undefined}
              onPress={() => {
                void sendAnswer(option.label);
              }}
              layout={{
                minHeight: 46,
                paddingHorizontal: 12,
                paddingVertical: 10,
                justifyContent: "center",
                gap: 2,
              }}
              style={{
                background: theme.bg,
                cornerRadius: 9,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <Text fontSize={14} fontWeight="medium" color={theme.text}>
                {option.label}
              </Text>
              {option.detail !== undefined && option.detail.trim() !== "" && (
                <Text fontSize={12.5} lineHeight={17.5} color={theme.quiet}>
                  {option.detail}
                </Text>
              )}
            </Pressable>
          ))}
        </View>
      )}

      <View layout={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
        <View
          layout={{ flex: 1, paddingHorizontal: 12, paddingVertical: 8 }}
          style={{
            background: theme.bg,
            cornerRadius: 9,
            boxShadow: hairlineRing(theme.lineStrong),
          }}
        >
          <TextInput
            ref={inputRef}
            multiline
            placeholder="Write a reply…"
            onTextChanged={(change) => setReply(change.text)}
            layout={{ minHeight: 24, maxHeight: 100 }}
          />
        </View>
        <Pressable
          disabled={busy || reply.trim() === "" || ask.call === undefined}
          onPress={() => {
            void sendAnswer(reply);
          }}
          layout={{
            height: 40,
            paddingHorizontal: 14,
            justifyContent: "center",
            alignItems: "center",
          }}
          style={{
            background: reply.trim() !== "" && !busy ? theme.primaryBg : theme.surfaceAlt,
            cornerRadius: 9,
          }}
        >
          <Text
            fontSize={13.5}
            fontWeight="semibold"
            color={reply.trim() !== "" && !busy ? theme.primaryInk : theme.quiet}
          >
            {busy ? "…" : "Reply"}
          </Text>
        </Pressable>
      </View>

      {moved !== undefined && (
        <View
          layout={{ padding: 10, gap: 6 }}
          style={{ background: theme.warningBg, cornerRadius: 8 }}
        >
          <Text fontSize={12.5} lineHeight={18} color={theme.warning}>
            {moved}
          </Text>
          {reply.trim() !== "" && (
            <Pressable
              onPress={() => {
                writeClipboard(reply);
                setCopied(true);
              }}
              layout={{
                alignSelf: "flex-start",
                paddingHorizontal: 10,
                height: 30,
                justifyContent: "center",
              }}
              style={{
                background: theme.surface,
                cornerRadius: 6,
                boxShadow: hairlineRing(theme.line),
              }}
            >
              <Text fontSize={12} color={theme.text}>
                {copied ? "Copied draft" : "Copy draft"}
              </Text>
            </Pressable>
          )}
        </View>
      )}

      {error !== undefined && (
        <Text fontSize={12.5} color={theme.danger}>
          {error}
        </Text>
      )}

      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          paddingTop: 2,
        }}
      >
        <Pressable
          onPress={() => onOpenThread(ask.row, ask.call)}
          layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
          style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
        >
          <Text fontSize={12.5} color={theme.link}>
            Open thread →
          </Text>
        </Pressable>
        <Pressable
          onPress={onLater}
          layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
          style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
        >
          <Text fontSize={12.5} color={theme.muted}>
            Later
          </Text>
        </Pressable>
        {rated === undefined ? (
          <>
            <Pressable
              disabled={busy}
              onPress={() => {
                void submitVerdict("useful");
              }}
              layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
              style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
            >
              <Text fontSize={12.5} color={theme.muted}>
                Useful
              </Text>
            </Pressable>
            <Pressable
              disabled={busy}
              onPress={() => setNoiseOpen((v) => !v)}
              layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
              style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
            >
              <Text fontSize={12.5} color={theme.muted}>
                Noise
              </Text>
            </Pressable>
          </>
        ) : (
          <Text fontSize={12} color={theme.quiet}>
            {`Marked ${rated}`}
          </Text>
        )}
      </View>

      {noiseOpen && (
        <View layout={{ gap: 6 }}>
          <View
            layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
            style={{
              background: theme.bg,
              cornerRadius: 8,
              boxShadow: hairlineRing(theme.lineStrong),
            }}
          >
            <TextInput
              placeholder="Optional note so crews don't ask this again…"
              onTextChanged={(change) => setNoiseNote(change.text)}
              layout={{ minHeight: 22 }}
            />
          </View>
          <Pressable
            disabled={busy}
            onPress={() => {
              void submitVerdict("noise", noiseNote);
            }}
            layout={{
              alignSelf: "flex-start",
              height: 34,
              paddingHorizontal: 12,
              justifyContent: "center",
            }}
            style={{ background: theme.dangerBg, cornerRadius: 8 }}
          >
            <Text fontSize={12.5} fontWeight="medium" color={theme.danger}>
              Send noise feedback
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
};

const FailureBlockerCard = ({
  blocker,
  now,
  theme,
  onLater,
  onOpenThread,
  onOpenSettings,
}: {
  blocker: Extract<Blocker, { readonly kind: "failure" }>;
  now: number;
  theme: Theme;
  onLater: () => void;
  onOpenThread: (row: Row) => void;
  onOpenSettings: () => void;
}) => {
  const { origin, refresh, onUnauthorized } = useAppSessions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const keysRef = useRef<RetryKeys>(new RetryKeys(nextIdempotencyKey));

  const runRecovery = async () => {
    if (busy) {
      return;
    }

    if (blocker.cause === "sign_in") {
      onOpenSettings();

      return;
    }

    setBusy(true);
    setError(undefined);

    const isClone = blocker.cause === "clone";

    const key = keysRef.current.keyFor(
      isClone ? "retry-clone" : "rerun",
      `${blocker.row.id}:${blocker.row.rev}`,
      isClone ? "retry-clone" : "rerun",
    );

    try {
      const endpoint = { ...origin, session: blocker.row.id };

      if (isClone) {
        await retryClone(endpoint, key);
        keysRef.current.clear("retry-clone");
      } else {
        await rerun(endpoint, key);
        keysRef.current.clear("rerun");
      }

      refresh();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      layout={{ padding: 14, gap: 10 }}
      style={{
        background: theme.surface,
        cornerRadius: 12,
        boxShadow: hairlineRing(theme.danger),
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
          fontSize={12.5}
          fontWeight="semibold"
          color={theme.danger}
          numberOfLines={1}
          layout={{ flex: 1 }}
        >
          {`${displayName(blocker.row) || blocker.row.id} · ${blocker.cause}`}
        </Text>
        <Text fontSize={11.5} color={theme.quiet}>
          {ago(blocker.row.updated, now)}
        </Text>
      </View>

      <Text fontSize={14} lineHeight={20} color={theme.text}>
        {blocker.detail}
      </Text>

      {error !== undefined && (
        <Text fontSize={12.5} color={theme.danger}>
          {error}
        </Text>
      )}

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable
          disabled={busy}
          onPress={() => {
            void runRecovery();
          }}
          layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
          style={{ background: theme.primaryBg, cornerRadius: 8 }}
        >
          <Text fontSize={13} fontWeight="semibold" color={theme.primaryInk}>
            {busy
              ? "Working…"
              : blocker.cause === "sign_in"
                ? "Open Settings"
                : blocker.cause === "clone"
                  ? "Retry clone"
                  : "Retry turn"}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => onOpenThread(blocker.row)}
          layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
          style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
        >
          <Text fontSize={12.5} color={theme.link}>
            Open thread →
          </Text>
        </Pressable>
        <Pressable
          onPress={onLater}
          layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
          style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
        >
          <Text fontSize={12.5} color={theme.muted}>
            Later
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

const BriefCard = ({
  brief,
  row,
  now,
  theme,
  showDismiss,
  onLater,
  onDismissed,
  onOpenThread,
}: {
  brief: Brief;
  row: Row | undefined;
  now: number;
  theme: Theme;
  showDismiss: boolean;
  onLater?: () => void;
  onDismissed: () => void;
  onOpenThread: (row: Row, call?: string) => void;
}) => {
  const { origin, onUnauthorized } = useAppSessions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const toneColor = {
    risk: theme.danger,
    review: theme.warning,
    done: theme.success,
    progress: theme.working,
  }[brief.tone];

  const briefFiles = useMemo(
    () =>
      brief.files.map((file) => ({
        kind: "image" as const,
        file,
        name: file,
        type: "application/octet-stream",
      })),
    [brief.files],
  );

  const handleDismiss = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    try {
      await dismissBrief(origin, brief.id);
      onDismissed();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      layout={{ padding: 14, gap: 8 }}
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
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <View
            layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
            style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
          >
            <Text fontSize={11} fontWeight="semibold" color={toneColor}>
              {brief.tone.toUpperCase()}
            </Text>
          </View>
          <Text fontSize={12} color={theme.quiet} numberOfLines={1} layout={{ flex: 1 }}>
            {row !== undefined ? displayName(row) || row.id : brief.session}
          </Text>
        </View>
        <Text fontSize={11.5} color={theme.quiet}>
          {ago(brief.at, now)}
        </Text>
      </View>

      <Text fontSize={15} fontWeight="semibold" color={theme.text}>
        {brief.title}
      </Text>

      <RichMessage text={brief.body} theme={theme} blockedOrigin={origin.base} />

      {brief.visual !== null && (
        <VisualCard origin={origin} sessionId={brief.session} rev={brief.visual} theme={theme} />
      )}

      {briefFiles.length > 0 && (
        <FileAttachments
          endpoint={{ ...origin, session: brief.session }}
          files={briefFiles}
          theme={theme}
        />
      )}

      {error !== undefined && (
        <Text fontSize={12.5} color={theme.danger}>
          {error}
        </Text>
      )}

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
        {showDismiss && !brief.dismissed && (
          <Pressable
            disabled={busy}
            onPress={() => {
              void handleDismiss();
            }}
            layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
            style={{ background: theme.primaryBg, cornerRadius: 8 }}
          >
            <Text fontSize={13} fontWeight="semibold" color={theme.primaryInk}>
              {busy ? "…" : "Mark reviewed"}
            </Text>
          </Pressable>
        )}
        {row !== undefined && (
          <Pressable
            onPress={() => onOpenThread(row, callOf(brief))}
            layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
            style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
          >
            <Text fontSize={12.5} color={theme.link}>
              Open thread →
            </Text>
          </Pressable>
        )}
        {onLater !== undefined && (
          <Pressable
            onPress={onLater}
            layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
            style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
          >
            <Text fontSize={12.5} color={theme.muted}>
              Later
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
};

export const DeskScreen = ({
  initialItem,
  onOpenSession,
  onOpenSettings,
}: {
  initialItem?: string;
  onOpenSession: (row: Row, call?: string) => void;
  onOpenSettings: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const now = useNow();
  const { origin, rows, deskSeq, onUnauthorized } = useAppSessions();
  const { view, error, loading, reload } = useDeskView(origin, deskSeq, onUnauthorized);
  const [tab, setTab] = useState<DeskTab>("queue");
  const [laterIds, setLaterIds] = useState<ReadonlyArray<string>>([]);

  const defer = (id: string) => {
    setLaterIds((current) => [...current.filter((item) => item !== id), id]);
  };

  const { blockers, reviews, updates } = useMemo(() => {
    const blockers: Array<Blocker> = [];
    const reviews: Array<Brief> = [];
    const updates: Array<Brief> = [];

    for (const item of feedOf(rows, view ?? { briefs: [], tracks: [], events: [] }, laterIds)) {
      if (item.kind === "ask" || item.kind === "failure") {
        blockers.push(item);
      } else if (item.kind === "brief") {
        (needsReview(item.brief) ? reviews : updates).push(item.brief);
      }
    }

    return { blockers, reviews, updates };
  }, [rows, view, laterIds]);

  const progress = useMemo(() => progressOf(view?.tracks ?? [], rows), [view, rows]);

  const stats = useMemo(() => audit(view?.events ?? []), [view]);

  const itemMissing =
    initialItem !== undefined &&
    !loading &&
    !blockers.some((b) => b.id === initialItem) &&
    !reviews.some((r) => r.id === initialItem);

  const queueCount = blockers.length + reviews.length;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <View layout={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10, gap: 10 }}>
        <SegmentedControl
          options={[
            { value: "queue", label: `Queue (${queueCount})` },
            { value: "activity", label: `Activity (${progress.length})` },
            { value: "audit", label: "Audit" },
          ]}
          value={tab}
          onChange={setTab}
          theme={theme}
        />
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
          {itemMissing && (
            <View
              layout={{ padding: 12 }}
              style={{
                background: theme.surfaceAlt,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.line),
              }}
            >
              <Text fontSize={13} color={theme.muted}>
                That item is no longer in the queue.
              </Text>
            </View>
          )}

          {error !== undefined && (
            <View layout={{ padding: 12 }} style={{ background: theme.dangerBg, cornerRadius: 10 }}>
              <Text fontSize={13} color={theme.danger}>
                {error}
              </Text>
            </View>
          )}

          {tab === "queue" && (
            <>
              {blockers.length === 0 && reviews.length === 0 && !loading && (
                <View layout={{ paddingVertical: 32, gap: 6 }}>
                  <Text fontSize={16} fontWeight="semibold" color={theme.text}>
                    Desk is clear
                  </Text>
                  <Text fontSize={14} lineHeight={20} color={theme.muted}>
                    No open questions, actionable failures, or pending reviews.
                  </Text>
                </View>
              )}

              {blockers.map((blocker) =>
                blocker.kind === "ask" ? (
                  <AskBlockerCard
                    key={blocker.id}
                    ask={blocker.ask}
                    highlighted={initialItem === blocker.id}
                    now={now}
                    theme={theme}
                    onLater={() => defer(blocker.id)}
                    onOpenThread={onOpenSession}
                    onAnswered={reload}
                  />
                ) : (
                  <FailureBlockerCard
                    key={blocker.id}
                    blocker={blocker}
                    now={now}
                    theme={theme}
                    onLater={() => defer(blocker.id)}
                    onOpenThread={onOpenSession}
                    onOpenSettings={onOpenSettings}
                  />
                ),
              )}

              {reviews.length > 0 && (
                <View layout={{ gap: 10 }}>
                  <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                    {`Reviews (${reviews.length})`}
                  </Text>
                  {reviews.map((brief) => (
                    <BriefCard
                      key={brief.id}
                      brief={brief}
                      row={rows.get(brief.session)}
                      now={now}
                      theme={theme}
                      showDismiss
                      onLater={() => defer(brief.id)}
                      onDismissed={reload}
                      onOpenThread={onOpenSession}
                    />
                  ))}
                </View>
              )}
            </>
          )}

          {tab === "activity" && (
            <>
              {progress.length === 0 && updates.length === 0 && (
                <Text fontSize={14} color={theme.quiet} layout={{ paddingVertical: 24 }}>
                  No active work or recent updates.
                </Text>
              )}

              {progress.map((item) => {
                if (item.kind === "track") {
                  const trackRow = item.row;

                  return (
                    <View
                      key={item.track.id}
                      layout={{ padding: 14, gap: 8 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 12,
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
                        <Text
                          fontSize={14.5}
                          fontWeight="semibold"
                          color={theme.text}
                          layout={{ flex: 1 }}
                        >
                          {item.track.title}
                        </Text>
                        <Text
                          fontSize={12}
                          fontWeight="medium"
                          color={
                            item.shown.kind === "done"
                              ? theme.success
                              : item.shown.kind === "failed" || item.shown.kind === "stopped"
                                ? theme.danger
                                : item.shown.kind === "needs"
                                  ? theme.warning
                                  : theme.working
                          }
                        >
                          {item.shown.label}
                        </Text>
                      </View>
                      {item.track.steps.map((step, idx) => (
                        <Text
                          key={`${item.track.id}-${idx}`}
                          fontSize={13}
                          color={
                            {
                              done: theme.quiet,
                              now: theme.text,
                              todo: theme.muted,
                              skipped: theme.muted,
                            }[step.state]
                          }
                        >
                          {`${{ done: "✓", now: "→", skipped: "–", todo: "○" }[step.state]} ${step.label}`}
                        </Text>
                      ))}
                      {item.track.note !== null && (
                        <Text fontSize={12.5} color={theme.muted}>
                          {item.track.note}
                        </Text>
                      )}
                      {trackRow !== undefined && (
                        <Pressable
                          onPress={() => onOpenSession(trackRow)}
                          layout={{ alignSelf: "flex-start", paddingTop: 2 }}
                        >
                          <Text fontSize={12.5} color={theme.link}>
                            Open thread →
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  );
                }

                return (
                  <Pressable
                    key={item.row.id}
                    onPress={() => onOpenSession(item.row)}
                    layout={{
                      padding: 12,
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.line),
                    }}
                  >
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text fontSize={14} fontWeight="medium" color={theme.text} numberOfLines={1}>
                        {displayName(item.row) || item.row.id}
                      </Text>
                      <Text fontSize={12} color={theme.quiet}>
                        {item.row.repo}
                      </Text>
                    </View>
                    <Text fontSize={12} color={theme.working}>
                      Working
                    </Text>
                  </Pressable>
                );
              })}

              {updates.length > 0 && (
                <View layout={{ gap: 10 }}>
                  <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                    Updates
                  </Text>
                  {updates.map((brief) => (
                    <BriefCard
                      key={brief.id}
                      brief={brief}
                      row={rows.get(brief.session)}
                      now={now}
                      theme={theme}
                      showDismiss={false}
                      onDismissed={reload}
                      onOpenThread={onOpenSession}
                    />
                  ))}
                </View>
              )}
            </>
          )}

          {tab === "audit" && (
            <View layout={{ gap: 14 }}>
              <View
                layout={{ padding: 14, gap: 8 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 12,
                  boxShadow: hairlineRing(theme.line),
                }}
              >
                <Text fontSize={14} fontWeight="semibold" color={theme.text}>
                  Response summary
                </Text>
                <Text fontSize={13.5} color={theme.muted}>
                  {`Asked: ${stats.asked} · Open: ${stats.open} · Withdrawn: ${stats.withdrawn} · Stale: ${stats.stale}`}
                </Text>
                <Text fontSize={13.5} color={theme.muted}>
                  {`Answered via Desk: ${stats.answered.desk} · Chat: ${stats.answered.chat} · Captain: ${stats.answered.captain}`}
                </Text>
                <Text fontSize={13.5} color={theme.muted}>
                  {`Time to answer — p50: ${formatDuration(stats.p50)} · p90: ${formatDuration(stats.p90)}`}
                </Text>
                <Text fontSize={13.5} color={theme.muted}>
                  {`Briefs: ${stats.briefs} · Dismissed: ${stats.dismissed} · Useful: ${stats.useful} · Noise: ${stats.noise}`}
                </Text>
              </View>

              <View layout={{ gap: 8 }}>
                <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                  {`Marked as noise (${stats.noisy.length})`}
                </Text>
                {stats.noisy.length === 0 ? (
                  <Text fontSize={13.5} color={theme.quiet}>
                    No items marked as noise yet.
                  </Text>
                ) : (
                  stats.noisy.map((event) => (
                    <View
                      key={event.seq}
                      layout={{ padding: 12, gap: 4 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 10,
                        boxShadow: hairlineRing(theme.line),
                      }}
                    >
                      <Text fontSize={12} color={theme.quiet}>
                        {`${rows.get(event.session)?.title ?? event.session} · ${ago(event.at, now)}`}
                      </Text>
                      <Text fontSize={13.5} color={theme.text}>
                        {event.text ?? "Marked as noise"}
                      </Text>
                    </View>
                  ))
                )}
              </View>
            </View>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
