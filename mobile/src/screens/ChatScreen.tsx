import { Option, Schema } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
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
import type { BoxRow } from "../../../src/protocol/box.ts";
import type { Line } from "../../../src/protocol/conversation.ts";
import type { Row } from "../../../src/protocol/home.ts";
import { boxesFor, displayName, spentLabel, tokensLabel } from "../../../src/protocol/list.ts";
import type { SandboxStatus } from "../../../src/protocol/session.ts";
import {
  DEFAULT_MODEL,
  effortFor,
  effortIn,
  modelIn,
  nameOf,
  Provider,
} from "../../../src/providers/contract.ts";
import type { ModelChoice } from "../../../src/providers/contract.ts";
import { Ui } from "../../../src/session/state.ts";
import { mergeDraft } from "../../../src/ui/annotate.ts";
import { shareText } from "../../../src/ui/share.ts";
import {
  answerAsk,
  deleteSession,
  forkSession,
  interrupt,
  rerun,
  retryClone,
  runSetup,
  sandboxAction,
  sandboxStatus,
  setModel,
  settle,
  submit,
  uploadBytes,
} from "../../../src/protocol/client.ts";
import {
  base64ToBytes,
  nextIdempotencyKey,
  pickAttachment,
  writeClipboard,
  reportFailure,
} from "../auth.ts";
import { BoxEventCard, CrewBar, CrewEventCard } from "../components/CrewBar.tsx";
import {
  LostLoginNotice,
  ModelPickerSheet,
  shortModelName,
  useModelsStatus,
} from "../components/ModelPicker.tsx";
import { QueueTray } from "../components/QueueTray.tsx";
import { FileAttachments, RichMessage, VisualCard } from "../components/RichMessage.tsx";
import { WorkGroup } from "../components/ToolRows.tsx";
import {
  markSeen,
  markSeenLine,
  seenLine,
  useAppSessions,
  useNow,
  useSessionLive,
} from "../live.ts";
import { consumeDraftAddition, RetryKeys, subscribeDraftAddition } from "../retry.ts";
import { Hairline, hairlineRing, Pressable, useTheme } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

type UploadedChip = {
  readonly id: string;
  readonly name: string;
};

type RenderBlock =
  | {
      readonly kind: "work";
      readonly key: string;
      readonly firstIndex: number;
      readonly lines: ReadonlyArray<Line>;
    }
  | {
      readonly kind: "line";
      readonly key: string;
      readonly firstIndex: number;
      readonly line: Line;
    };

const groupLines = (lines: ReadonlyArray<Line>) => {
  const blocks: Array<RenderBlock> = [];
  let i = 0;

  while (i < lines.length) {
    const current = lines[i];

    if (current === undefined) {
      i += 1;
      continue;
    }

    if (current.role === "tool") {
      const start = i;
      const run: Array<Line> = [];

      while (i < lines.length) {
        const next = lines[i];

        if (next === undefined || next.role !== "tool") {
          break;
        }

        run.push(next);
        i += 1;
      }

      blocks.push({ kind: "work", key: `work-${current.id}`, firstIndex: start, lines: run });
      continue;
    }

    blocks.push({ kind: "line", key: String(current.id), firstIndex: i, line: current });
    i += 1;
  }

  return blocks;
};

const statePillOf = (ui: Ui | undefined, theme: Theme) => {
  if (ui === undefined) {
    return undefined;
  }

  return Ui.match(ui, {
    shipping: () => ({ label: "Handing off…", color: theme.working, bg: theme.surfaceAlt }),
    pulled: () => ({ label: "Pulled locally", color: theme.muted, bg: theme.surfaceAlt }),
    resuming: () => ({ label: "Resuming…", color: theme.working, bg: theme.surfaceAlt }),
    cloning: () => ({ label: "Cloning…", color: theme.working, bg: theme.surfaceAlt }),
    waiting: () => ({ label: "Waiting on you", color: theme.warning, bg: theme.warningBg }),
    new: () => undefined,
    ready: () => undefined,
    running_turn: () => undefined,
    running_command: () => undefined,
    settled: () => undefined,
    pr_open: () => undefined,
    error: () => undefined,
    deleted: () => undefined,
  });
};

const ParentBriefCard = ({ line, theme }: { line: Line; theme: Theme }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <View
      layout={{ paddingHorizontal: 14, paddingVertical: 11, gap: 6 }}
      style={{
        background: theme.surface,
        cornerRadius: 10,
        boxShadow: hairlineRing(theme.line),
      }}
    >
      <Pressable
        onPress={() => setExpanded((value) => !value)}
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
          From Captain
        </Text>
        <Text fontSize={12} color={theme.muted}>
          {expanded ? "Hide" : "Show"}
        </Text>
      </Pressable>
      <Text
        fontSize={14}
        lineHeight={20.5}
        color={theme.text}
        numberOfLines={expanded ? undefined : 3}
      >
        {line.text.trim()}
      </Text>
    </View>
  );
};

const AskedCard = ({
  origin,
  sessionId,
  question,
  why,
  call,
  visual,
  options,
  disabled,
  theme,
  onAnswer,
}: {
  origin: { readonly base: string; readonly headers: Readonly<Record<string, string>> };
  sessionId: string;
  question: string;
  why?: string;
  call?: string;
  visual?: number;
  options?: ReadonlyArray<{ readonly label: string; readonly detail?: string }>;
  disabled: boolean;
  theme: Theme;
  onAnswer: (text: string) => void;
}) => (
  <View
    layout={{ padding: 14, gap: 10 }}
    style={{
      background: theme.surface,
      cornerRadius: 12,
      boxShadow: hairlineRing(theme.warning),
    }}
  >
    <Text fontSize={12} fontWeight="semibold" color={theme.warning}>
      Waiting on you
    </Text>
    <Text fontSize={15} lineHeight={22} fontWeight="medium" color={theme.text}>
      {question}
    </Text>
    {why !== undefined && why.trim() !== "" && (
      <Text fontSize={13.5} lineHeight={20} color={theme.muted}>
        {why}
      </Text>
    )}
    {visual !== undefined && (
      <VisualCard origin={origin} sessionId={sessionId} rev={visual} theme={theme} />
    )}
    {options !== undefined && options.length > 0 && (
      <View layout={{ gap: 8 }}>
        {options.map((option) => (
          <Pressable
            key={option.label}
            disabled={disabled || call === undefined}
            onPress={() => onAnswer(option.label)}
            layout={{
              minHeight: 46,
              paddingHorizontal: 14,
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
            <Text fontSize={14.5} fontWeight="medium" color={theme.text}>
              {option.label}
            </Text>
            {option.detail !== undefined && option.detail.trim() !== "" && (
              <Text fontSize={12.5} lineHeight={18} color={theme.quiet}>
                {option.detail}
              </Text>
            )}
          </Pressable>
        ))}
      </View>
    )}
  </View>
);

export const ChatScreen = ({
  sessionId,
  repo,
  sourceCall,
  onSelectSession,
  onSelectBox,
  onOpenChanges,
  onOpenPr,
  onOpenPreview,
  onOpenSettings,
  onDeleted,
}: {
  sessionId: string;
  repo: string;
  sourceCall?: string;
  onSelectSession: (row: Row) => void;
  onSelectBox: (box: BoxRow) => void;
  onOpenChanges: () => void;
  onOpenPr: () => void;
  onOpenPreview: () => void;
  onOpenSettings: () => void;
  onDeleted: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const now = useNow();
  const { origin, rows, boxes, refresh, onUnauthorized } = useAppSessions();
  const row = rows.get(sessionId);

  const endpoint = useMemo(() => ({ ...origin, session: sessionId }), [origin, sessionId]);

  const { view, history, transcript, connection, loadEarlier } = useSessionLive(
    endpoint,
    onUnauthorized,
  );

  const models = useModelsStatus(origin, onUnauthorized);

  const [draft, setDraft] = useState("");
  const [chips, setChips] = useState<ReadonlyArray<UploadedChip>>([]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [boxesOpen, setBoxesOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [menuBusy, setMenuBusy] = useState(false);
  const [sandbox, setSandbox] = useState<SandboxStatus>();
  const [shareCopied, setShareCopied] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [initialSeenLine] = useState(() => seenLine(sessionId));

  const inputRef = useRef<TextInputRef>(null);
  const retryKeysRef = useRef<RetryKeys>(new RetryKeys(nextIdempotencyKey));

  const lines = useMemo(() => transcript?.lines ?? [], [transcript]);
  const streaming = transcript?.streaming ?? "";
  const busy = transcript?.busy ?? false;
  const failure = transcript?.failure ?? null;
  const hasEarlier = history?.items[0]?.kind === "earlier";
  const queuedItems = transcript?.queued ?? [];

  const ui = useMemo(() => {
    const fromView = Option.getOrUndefined(Schema.decodeUnknownOption(Ui)(view?.ui));

    return fromView ?? row?.ui;
  }, [view?.ui, row?.ui]);

  const repoBoxes = useMemo(() => boxesFor(boxes, repo), [boxes, repo]);
  const blocks = useMemo(() => groupLines(lines), [lines]);

  const sourceFound =
    sourceCall === undefined || lines.some((line) => line.tool?.call === sourceCall);

  useEffect(() => {
    if (row !== undefined) {
      markSeen(sessionId, row.rev);
    }
  }, [sessionId, row]);

  useEffect(() => {
    if (lines.length > 0) {
      markSeenLine(sessionId, lines.length);
    }
  }, [sessionId, lines.length]);

  useEffect(() => {
    const applyPending = () => {
      const addition = consumeDraftAddition(sessionId);

      if (addition === undefined) {
        return;
      }

      setDraft((current) => {
        const merged = mergeDraft(current, addition);

        inputRef.current?.setText(merged);

        return merged;
      });
    };

    applyPending();

    return subscribeDraftAddition((target) => {
      if (target === sessionId) {
        applyPending();
      }
    });
  }, [sessionId]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    let active = true;

    void sandboxStatus(endpoint)
      .then((status) => {
        if (active) {
          setSandbox(status);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [menuOpen, endpoint]);

  const activeChoice: ModelChoice = useMemo(() => {
    const model = Option.getOrElse(modelIn(view), () => ({
      provider: DEFAULT_MODEL.provider,
      modelId: DEFAULT_MODEL.id,
    }));

    const provider = Option.getOrElse(
      Schema.decodeUnknownOption(Provider)(model.provider),
      () => DEFAULT_MODEL.provider,
    );

    return {
      provider,
      model: model.modelId,
      effort: effortFor(provider, model.modelId, effortIn(view)),
    };
  }, [view]);

  const handleModelSelect = async (next: ModelChoice) => {
    setActionError(undefined);

    try {
      await setModel(endpoint, next);
      setPickerOpen(false);
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    }
  };

  const handleAttach = async () => {
    if (chips.length >= 4 || uploading) {
      return;
    }

    setUploading(true);
    setActionError(undefined);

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

      setChips((current) => [
        ...current,
        { id: uploaded.file, name: picked.name || uploaded.file },
      ]);
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setUploading(false);
    }
  };

  const handleSend = async () => {
    const clean = draft.trim();

    if ((clean === "" && chips.length === 0) || sending) {
      return;
    }

    void Keyboard.dismiss();
    setSending(true);
    setActionError(undefined);

    const fileIds = chips.map((chip) => chip.id);
    const payloadText = clean || "See attached files.";

    const key = retryKeysRef.current.keyFor(
      "submit",
      JSON.stringify({ text: payloadText, files: fileIds }),
      "msg",
    );

    try {
      await submit(endpoint, payloadText, key, fileIds);
      retryKeysRef.current.clear("submit");
      setDraft("");
      setChips([]);
      inputRef.current?.setText("");
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setSending(false);
    }
  };

  const handleAnswer = async (text: string) => {
    if (ui === undefined || !Ui.guards.waiting(ui) || ui.call === undefined || sending) {
      return;
    }

    setSending(true);
    setActionError(undefined);

    const key = retryKeysRef.current.keyFor(
      "answer",
      JSON.stringify({ call: ui.call, text }),
      "ans",
    );

    try {
      const result = await answerAsk(endpoint, { call: ui.call, text, by: "chat" }, key);

      retryKeysRef.current.clear("answer");

      if (!result.sent) {
        setActionError(result.error);
      }
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    if (stopping) {
      return;
    }

    setStopping(true);
    setActionError(undefined);

    try {
      const stopped = await interrupt(endpoint);

      if (stopped.back.length > 0) {
        const returnedText = stopped.back
          .map((item) => item.text.trim())
          .filter((item) => item !== "")
          .join("\n\n");

        if (returnedText !== "") {
          const combined = mergeDraft(draft, returnedText);

          setDraft(combined);
          inputRef.current?.setText(combined);
        }

        const returnedFiles = stopped.back.flatMap((item) =>
          item.files.map((file) => ({ id: file.file, name: file.name })),
        );

        if (returnedFiles.length > 0) {
          setChips((current) => [...current, ...returnedFiles]);
        }
      }
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setStopping(false);
    }
  };

  const handleRetry = async () => {
    if (retrying) {
      return;
    }

    setRetrying(true);
    setActionError(undefined);

    const isClone = ui !== undefined && Ui.guards.error(ui) && ui.cause === "clone";

    const key = retryKeysRef.current.keyFor(
      isClone ? "retry-clone" : "rerun",
      `${sessionId}:${row?.rev ?? 0}`,
      isClone ? "retry-clone" : "rerun",
    );

    try {
      if (isClone) {
        await retryClone(endpoint, key);
        retryKeysRef.current.clear("retry-clone");
      } else {
        await rerun(endpoint, key);
        retryKeysRef.current.clear("rerun");
      }
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setRetrying(false);
    }
  };

  const handleFork = async () => {
    if (menuBusy) {
      return;
    }

    setMenuBusy(true);
    setActionError(undefined);

    const fingerprint = `${sessionId}:${row?.rev ?? 0}`;
    const forkId = retryKeysRef.current.keyFor("fork-id", fingerprint, "f");
    const forkKey = retryKeysRef.current.keyFor("fork-key", fingerprint, "fork");

    try {
      const created = await forkSession(origin, { id: forkId, from: sessionId }, forkKey);

      retryKeysRef.current.clear("fork-id");
      retryKeysRef.current.clear("fork-key");
      setMenuOpen(false);
      refresh();

      const targetRow = rows.get(created.id) ?? {
        id: created.id,
        repo,
        prompt: row?.prompt ?? "",
        title: `Fork of ${row ? displayName(row) : sessionId}`,
        rev: 0,
        ui: Ui.cases.ready.make({}),
        updated: Date.now(),
      };

      onSelectSession(targetRow);
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setMenuBusy(false);
    }
  };

  const handleSettleToggle = async () => {
    if (menuBusy || row === undefined) {
      return;
    }

    setMenuBusy(true);
    setActionError(undefined);

    try {
      await settle(endpoint, row.settled !== true);
      setMenuOpen(false);
      refresh();
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setMenuBusy(false);
    }
  };

  const handleDelete = async () => {
    if (menuBusy) {
      return;
    }

    setMenuBusy(true);
    setActionError(undefined);

    try {
      await deleteSession(endpoint);
      setMenuOpen(false);
      refresh();
      onDeleted();
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setMenuBusy(false);
    }
  };

  const handleSandboxCmd = async (kind: "setup" | "stop" | "restart") => {
    if (menuBusy) {
      return;
    }

    setMenuBusy(true);
    setActionError(undefined);

    try {
      const next =
        kind === "setup" ? await runSetup(endpoint) : await sandboxAction(endpoint, kind);

      setSandbox(next);
    } catch (error) {
      reportFailure(error, onUnauthorized, setActionError);
    } finally {
      setMenuBusy(false);
    }
  };

  const statusText =
    connection !== "open"
      ? connection === "reconnecting"
        ? "Reconnecting…"
        : "Connecting…"
      : ui !== undefined && Ui.guards.running_command(ui)
        ? `Running ${ui.command}`
        : ui !== undefined && Ui.guards.cloning(ui)
          ? "Cloning repository…"
          : busy
            ? "Working…"
            : repo;

  const canSend = (draft.trim() !== "" || chips.length > 0) && !sending && !uploading;
  const prNumber = ui !== undefined && Ui.guards.pr_open(ui) ? ui.number : undefined;
  const hasRunner = row?.runner !== undefined && row.runner !== null;

  const forkedFromRow =
    row?.forkedFrom !== undefined && row.forkedFrom !== null ? rows.get(row.forkedFrom) : undefined;

  const canFork = row !== undefined && row.kind !== "subagent" && !busy;
  const statePill = statePillOf(ui, theme);

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <View
        layout={{
          paddingHorizontal: 12,
          paddingVertical: 8,
          gap: 6,
        }}
        style={{ background: theme.surface, boxShadow: hairlineRing(theme.line) }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <View
              layout={{ width: 6, height: 6 }}
              style={{
                background:
                  connection !== "open" ? theme.warning : busy ? theme.working : theme.success,
                cornerRadius: 3,
              }}
            />
            <Text fontSize={12} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
              {statusText}
            </Text>
          </View>

          <View layout={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Pressable
              onPress={onOpenChanges}
              layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
              style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
            >
              <Text fontSize={12} fontWeight="medium" color={theme.text}>
                Changes
              </Text>
            </Pressable>

            <Pressable
              onPress={onOpenPr}
              layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
              style={{
                background: prNumber !== undefined ? theme.successBg : theme.surfaceAlt,
                cornerRadius: 7,
              }}
            >
              <Text
                fontSize={12}
                fontWeight="medium"
                color={prNumber !== undefined ? theme.success : theme.text}
              >
                {prNumber !== undefined ? `PR #${prNumber}` : "PR"}
              </Text>
            </Pressable>

            {!hasRunner && (
              <Pressable
                onPress={onOpenPreview}
                layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} fontWeight="medium" color={theme.text}>
                  Preview
                </Text>
              </Pressable>
            )}

            {repoBoxes.length > 0 && (
              <Pressable
                onPress={() => setBoxesOpen((v) => !v)}
                layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} fontWeight="medium" color={theme.text}>
                  {`Boxes (${repoBoxes.length})`}
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={() => {
                setMenuOpen((v) => !v);
                setConfirmDelete(false);
              }}
              layout={{ width: 28, height: 28, justifyContent: "center", alignItems: "center" }}
              style={{ background: menuOpen ? theme.accentBg : theme.surfaceAlt, cornerRadius: 7 }}
            >
              <Text fontSize={14} color={menuOpen ? theme.accent : theme.text}>
                ⋯
              </Text>
            </Pressable>
          </View>
        </View>

        {statePill !== undefined && (
          <View
            layout={{ alignSelf: "flex-start", paddingHorizontal: 8, paddingVertical: 3 }}
            style={{ background: statePill.bg, cornerRadius: 6 }}
          >
            <Text fontSize={11.5} fontWeight="medium" color={statePill.color}>
              {statePill.label}
            </Text>
          </View>
        )}

        {boxesOpen && repoBoxes.length > 0 && (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
            {repoBoxes.map((box) => (
              <Pressable
                key={box.id}
                onPress={() => {
                  setBoxesOpen(false);
                  onSelectBox(box);
                }}
                layout={{ paddingHorizontal: 10, height: 30, justifyContent: "center" }}
                style={{
                  background: theme.bg,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <Text fontSize={12.5} color={theme.link}>
                  {`${box.name}${box.kind === "linux" ? " (Linux)" : ""}`}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {menuOpen && (
          <View
            layout={{ padding: 12, gap: 10 }}
            style={{
              background: theme.bg,
              cornerRadius: 10,
              boxShadow: hairlineRing(theme.lineStrong),
            }}
          >
            {row?.spend !== undefined && row.spend !== null && (
              <Text fontSize={12} color={theme.quiet}>
                {`Session spend: ${spentLabel(row.spend)} · ${tokensLabel(row.spend.tokens)} tokens`}
              </Text>
            )}

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {row !== undefined && (
                <Pressable
                  disabled={menuBusy}
                  onPress={() => {
                    void handleSettleToggle();
                  }}
                  layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                >
                  <Text fontSize={12.5} color={theme.text}>
                    {row.settled ? "Unsettle" : "Settle"}
                  </Text>
                </Pressable>
              )}

              {canFork && (
                <Pressable
                  disabled={menuBusy}
                  onPress={() => {
                    void handleFork();
                  }}
                  layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                >
                  <Text fontSize={12.5} color={theme.text}>
                    Fork session
                  </Text>
                </Pressable>
              )}

              {row !== undefined && (
                <Pressable
                  onPress={() => {
                    writeClipboard(shareText(row, origin.base));
                    setShareCopied(true);
                  }}
                  layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                >
                  <Text fontSize={12.5} color={shareCopied ? theme.success : theme.text}>
                    {shareCopied ? "Copied share info" : "Share for local agent"}
                  </Text>
                </Pressable>
              )}

              {!confirmDelete ? (
                <Pressable
                  disabled={menuBusy}
                  onPress={() => setConfirmDelete(true)}
                  layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{ background: theme.dangerBg, cornerRadius: 7 }}
                >
                  <Text fontSize={12.5} color={theme.danger}>
                    Delete
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  disabled={menuBusy}
                  onPress={() => {
                    void handleDelete();
                  }}
                  layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{ background: theme.danger, cornerRadius: 7 }}
                >
                  <Text fontSize={12.5} fontWeight="semibold" color="#ffffff">
                    Confirm delete
                  </Text>
                </Pressable>
              )}
            </View>

            {sandbox !== undefined && (
              <View layout={{ gap: 6, paddingTop: 4 }}>
                <Hairline color={theme.line} />
                <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
                  {`Sandbox: ${sandbox.running ? "Running" : "Stopped"}${sandbox.setup ? ` · Setup exit ${sandbox.setup.code ?? "?"}` : ""}`}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Pressable
                    disabled={menuBusy}
                    onPress={() => {
                      void handleSandboxCmd("setup");
                    }}
                    layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                  >
                    <Text fontSize={12} color={theme.text}>
                      Run setup
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={menuBusy}
                    onPress={() => {
                      void handleSandboxCmd("restart");
                    }}
                    layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                  >
                    <Text fontSize={12} color={theme.text}>
                      Restart
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={menuBusy}
                    onPress={() => {
                      void handleSandboxCmd("stop");
                    }}
                    layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                  >
                    <Text fontSize={12} color={theme.muted}>
                      Stop
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>
        )}
      </View>

      <CrewBar
        rows={rows}
        sessionId={sessionId}
        now={now}
        theme={theme}
        onSelectSession={onSelectSession}
      />

      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: 20,
            gap: 14,
          }}
        >
          {forkedFromRow !== undefined && (
            <Pressable
              onPress={() => onSelectSession(forkedFromRow)}
              layout={{ paddingHorizontal: 10, paddingVertical: 6, alignSelf: "flex-start" }}
              style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
            >
              <Text fontSize={12} color={theme.link}>
                {`Forked from ${displayName(forkedFromRow) || forkedFromRow.id} →`}
              </Text>
            </Pressable>
          )}

          {!sourceFound && view !== undefined && (
            <View
              layout={{ padding: 10, gap: 6 }}
              style={{
                background: theme.surfaceAlt,
                cornerRadius: 9,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <Text fontSize={12.5} color={theme.muted}>
                {hasEarlier
                  ? "The linked item is older than the loaded history."
                  : "The linked item is not in this session's transcript."}
              </Text>
              {hasEarlier && (
                <Pressable
                  onPress={() => {
                    void loadEarlier();
                  }}
                  layout={{ alignSelf: "flex-start" }}
                >
                  <Text fontSize={12.5} color={theme.link}>
                    Load earlier messages
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          <LostLoginNotice
            provider={activeChoice.provider}
            status={models}
            onOpenSettings={onOpenSettings}
            theme={theme}
          />

          {hasEarlier && (
            <Pressable
              onPress={() => {
                void loadEarlier();
              }}
              layout={{
                height: 36,
                alignSelf: "center",
                paddingHorizontal: 14,
                justifyContent: "center",
              }}
              style={{
                background: theme.surface,
                cornerRadius: 18,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <Text fontSize={13} color={theme.muted}>
                Load earlier messages
              </Text>
            </Pressable>
          )}

          {lines.length === 0 && streaming === "" && (
            <View layout={{ paddingVertical: 24 }}>
              <Text fontSize={14} color={theme.quiet}>
                {view === undefined ? "Loading conversation…" : "No messages yet."}
              </Text>
            </View>
          )}

          {blocks.map((block) => {
            const showNewDivider =
              initialSeenLine > 0 &&
              initialSeenLine < lines.length &&
              block.firstIndex === initialSeenLine;

            if (block.kind === "work") {
              return (
                <View key={block.key} layout={{ gap: 10 }}>
                  {showNewDivider && (
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <View layout={{ flex: 1, height: 1 }} style={{ background: theme.signal }} />
                      <Text fontSize={11.5} fontWeight="semibold" color={theme.signal}>
                        New
                      </Text>
                      <View layout={{ flex: 1, height: 1 }} style={{ background: theme.signal }} />
                    </View>
                  )}
                  <WorkGroup lines={block.lines} sourceCall={sourceCall} theme={theme} />
                </View>
              );
            }

            const line = block.line;
            const trimmed = line.text.trim();
            const lineFiles = line.files ?? [];

            return (
              <View key={block.key} layout={{ gap: 10 }}>
                {showNewDivider && (
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View layout={{ flex: 1, height: 1 }} style={{ background: theme.signal }} />
                    <Text fontSize={11.5} fontWeight="semibold" color={theme.signal}>
                      New
                    </Text>
                    <View layout={{ flex: 1, height: 1 }} style={{ background: theme.signal }} />
                  </View>
                )}

                {line.role === "user" && line.origin === "parent" ? (
                  <ParentBriefCard line={line} theme={theme} />
                ) : line.role === "user" && line.origin === "child" ? (
                  <CrewEventCard text={line.text} theme={theme} />
                ) : line.role === "user" && line.text.startsWith("[Box event") ? (
                  <BoxEventCard text={line.text} theme={theme} />
                ) : line.role === "user" ? (
                  <View layout={{ alignItems: "flex-end", gap: 6 }}>
                    {(trimmed !== "" || lineFiles.length === 0) && (
                      <View
                        layout={{ paddingHorizontal: 14, paddingVertical: 10, maxWidth: "86%" }}
                        style={{ background: theme.bubble, cornerRadius: 16 }}
                      >
                        <Text fontSize={15} lineHeight={22} color={theme.text}>
                          {trimmed}
                        </Text>
                      </View>
                    )}
                    {lineFiles.length > 0 && (
                      <FileAttachments endpoint={endpoint} files={lineFiles} theme={theme} />
                    )}
                  </View>
                ) : (
                  <View layout={{ gap: 8 }}>
                    {trimmed !== "" && (
                      <RichMessage
                        text={trimmed}
                        theme={theme}
                        blockedOrigin={origin.base}
                        showCopy
                      />
                    )}
                    {lineFiles.length > 0 && (
                      <FileAttachments endpoint={endpoint} files={lineFiles} theme={theme} />
                    )}
                  </View>
                )}
              </View>
            );
          })}

          {streaming.trim() !== "" && (
            <RichMessage text={streaming.trim()} theme={theme} blockedOrigin={origin.base} />
          )}

          {ui !== undefined && Ui.guards.waiting(ui) && (
            <AskedCard
              origin={origin}
              sessionId={sessionId}
              question={ui.question}
              why={ui.why}
              call={ui.call}
              visual={ui.visual}
              options={ui.options}
              disabled={sending}
              theme={theme}
              onAnswer={(text) => {
                void handleAnswer(text);
              }}
            />
          )}

          {((ui !== undefined && Ui.guards.error(ui)) || failure !== null) && (
            <View
              layout={{ padding: 12, gap: 10 }}
              style={{
                background: theme.dangerBg,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.danger),
              }}
            >
              <Text fontSize={13.5} lineHeight={20} color={theme.danger}>
                {ui !== undefined && Ui.guards.error(ui) ? ui.detail : (failure ?? "Turn failed")}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                {ui !== undefined && Ui.guards.error(ui) && ui.cause === "sign_in" ? (
                  <Pressable
                    onPress={onOpenSettings}
                    layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 8,
                      boxShadow: hairlineRing(theme.lineStrong),
                    }}
                  >
                    <Text fontSize={13} fontWeight="medium" color={theme.text}>
                      Open Settings
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    disabled={retrying}
                    onPress={() => {
                      void handleRetry();
                    }}
                    layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 8,
                      boxShadow: hairlineRing(theme.lineStrong),
                    }}
                  >
                    <Text fontSize={13} fontWeight="medium" color={theme.text}>
                      {retrying
                        ? "Retrying…"
                        : ui !== undefined && Ui.guards.error(ui) && ui.cause === "clone"
                          ? "Retry clone"
                          : "Retry"}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}
        </ScrollViewContent>
      </ScrollView>

      <QueueTray
        endpoint={endpoint}
        items={queuedItems}
        theme={theme}
        onEditToComposer={(text) => {
          const next = mergeDraft(draft, text);

          setDraft(next);
          inputRef.current?.setText(next);
        }}
        onUnauthorized={onUnauthorized}
      />

      {actionError !== undefined && (
        <View
          layout={{ paddingHorizontal: 16, paddingVertical: 8 }}
          style={{ background: theme.dangerBg }}
        >
          <Text fontSize={12.5} color={theme.danger}>
            {actionError}
          </Text>
        </View>
      )}

      {pickerOpen && (
        <View layout={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <ModelPickerSheet
            status={models}
            choice={activeChoice}
            onSelect={(next) => {
              void handleModelSelect(next);
            }}
            onOpenSettings={onOpenSettings}
            onClose={() => setPickerOpen(false)}
            theme={theme}
          />
        </View>
      )}

      <View
        layout={{
          paddingHorizontal: 12,
          paddingTop: 8,
          paddingBottom: Math.max(insets.bottom, keyboard) + 8,
          gap: 8,
        }}
        style={{ background: theme.surface, boxShadow: hairlineRing(theme.line) }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
          }}
        >
          <Pressable
            onPress={() => setPickerOpen((open) => !open)}
            layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
            style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
          >
            <Text fontSize={11.5} color={theme.muted} numberOfLines={1}>
              {`${nameOf(activeChoice.provider)} · ${shortModelName(activeChoice.model)}${activeChoice.effort ? ` (${activeChoice.effort})` : ""}`}
            </Text>
          </Pressable>

          <Pressable
            disabled={chips.length >= 4 || uploading}
            onPress={() => {
              void handleAttach();
            }}
            layout={{ height: 28, paddingHorizontal: 8, justifyContent: "center" }}
            style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
          >
            <Text fontSize={11.5} color={uploading ? theme.working : theme.muted}>
              {uploading ? "Uploading…" : `+ File${chips.length > 0 ? ` (${chips.length})` : ""}`}
            </Text>
          </Pressable>
        </View>

        {chips.length > 0 && (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {chips.map((chip) => (
              <Pressable
                key={chip.id}
                onPress={() => setChips((current) => current.filter((item) => item.id !== chip.id))}
                layout={{ paddingHorizontal: 8, paddingVertical: 4 }}
                style={{
                  background: theme.surfaceAlt,
                  cornerRadius: 6,
                  boxShadow: hairlineRing(theme.line),
                }}
              >
                <Text fontSize={11.5} color={theme.text}>
                  {`${chip.name} ×`}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
          <View
            layout={{ flex: 1, paddingHorizontal: 12, paddingVertical: 9 }}
            style={{
              background: theme.bg,
              cornerRadius: 20,
              boxShadow: hairlineRing(theme.lineStrong),
            }}
          >
            <TextInput
              ref={inputRef}
              multiline
              placeholder={busy ? "Queue a message…" : "Message…"}
              onTextChanged={(change) => setDraft(change.text)}
              layout={{ minHeight: 22, maxHeight: 110 }}
            />
          </View>

          {busy && (
            <Pressable
              disabled={stopping}
              onPress={() => {
                void handleStop();
              }}
              layout={{
                height: 40,
                paddingHorizontal: 14,
                justifyContent: "center",
                alignItems: "center",
              }}
              style={{
                background: theme.dangerBg,
                cornerRadius: 20,
                boxShadow: hairlineRing(theme.danger),
              }}
            >
              <Text fontSize={14} fontWeight="semibold" color={theme.danger}>
                {stopping ? "…" : "Stop"}
              </Text>
            </Pressable>
          )}

          <Pressable
            disabled={!canSend}
            onPress={() => {
              void handleSend();
            }}
            layout={{
              height: 40,
              paddingHorizontal: 16,
              justifyContent: "center",
              alignItems: "center",
            }}
            style={{
              background: canSend ? theme.primaryBg : theme.surfaceAlt,
              cornerRadius: 20,
            }}
          >
            <Text
              fontSize={14}
              fontWeight="semibold"
              color={canSend ? theme.primaryInk : theme.quiet}
            >
              {sending ? "…" : "Send"}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
};
