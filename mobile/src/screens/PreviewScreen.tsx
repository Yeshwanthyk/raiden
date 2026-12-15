import { Option, Schema } from "effect";
import { useCallback, useMemo, useState } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { NativeWebView } from "app-raidenwebview";
import type { SandboxStatus } from "../../../src/protocol/session.ts";
import { annotationsMessage } from "../../../src/ui/annotate.ts";
import type { PreviewAnnotation, PreviewDevice } from "../../../src/ui/annotate.ts";
import {
  previewLink,
  sandboxStatus,
  startPreview,
  stopPreview,
} from "../../../src/protocol/client.ts";
import { nextIdempotencyKey, openExternalUrl, writeClipboard, reportFailure } from "../auth.ts";
import { useAppSessions, useLiveLoad } from "../live.ts";
import { enqueueDraftAddition } from "../retry.ts";
import { Hairline, hairlineRing, Pressable, useTheme } from "../theme.tsx";

const CapturedElement = Schema.Struct({
  selector: Schema.String,
  tag: Schema.String,
  text: Schema.String,
  url: Schema.String,
  rect: Schema.Struct({
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  }),
  viewport: Schema.Struct({
    width: Schema.Number,
    height: Schema.Number,
  }),
});

const capturedOf = Schema.decodeUnknownOption(Schema.fromJsonString(CapturedElement));

export const PreviewScreen = ({
  sessionId,
  onMergedToChat,
}: {
  sessionId: string;
  onMergedToChat: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { origin, rows, onUnauthorized } = useAppSessions();
  const endpoint = useMemo(() => ({ ...origin, session: sessionId }), [origin, sessionId]);
  const liveRev = rows.get(sessionId)?.rev ?? 0;

  const [sandbox, setSandbox] = useState<SandboxStatus>();
  const [selectedPort, setSelectedPort] = useState<number>();
  const [url, setUrl] = useState("");
  const [device, setDevice] = useState<PreviewDevice>("phone");
  const [loadState, setLoadState] = useState("idle");
  const [reloadSeq, setReloadSeq] = useState(0);
  const [annotateOn, setAnnotateOn] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<typeof CapturedElement.Type>();
  const [noteDraft, setNoteDraft] = useState("");
  const [notes, setNotes] = useState<ReadonlyArray<PreviewAnnotation>>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadPortLink = useCallback(
    async (port: number, current: () => boolean = () => true) => {
      const link = await previewLink(endpoint, String(port));

      if (current()) {
        setUrl(link.url);
        setSelectedPort(port);
      }
    },
    [endpoint],
  );

  const read = useCallback(
    async (current: () => boolean) => {
      const next = await sandboxStatus(endpoint);

      if (!current()) {
        return;
      }

      setSandbox(next);

      const serving = next.servers.find((s) => s.state === "serving");

      if (serving !== undefined && selectedPort === undefined) {
        await loadPortLink(serving.port, current);
      }
    },
    [endpoint, selectedPort, loadPortLink],
  );

  const { error, setError, reload: refreshStatus } = useLiveLoad(read, liveRev, onUnauthorized);

  const failed = (cause: unknown) => reportFailure(cause, onUnauthorized, setError);

  const handleStart = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    try {
      const started = await startPreview(endpoint, {});

      setUrl(started.url);

      if (started.server !== undefined) {
        setSelectedPort(started.server.port);
      }

      await refreshStatus();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async (port: number) => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    try {
      const next = await stopPreview(endpoint, port);

      setSandbox(next);

      if (selectedPort === port) {
        setUrl("");
        setSelectedPort(undefined);
      }
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleAddToChat = () => {
    if (notes.length === 0) {
      return;
    }

    enqueueDraftAddition(sessionId, annotationsMessage(notes));
    setNotes([]);
    setAnnotateOn(false);
    onMergedToChat();
  };

  const activeServer = sandbox?.servers.find((s) => s.port === selectedPort);

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <View
        layout={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8 }}
        style={{ background: theme.surface, boxShadow: hairlineRing(theme.line) }}
      >
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <Pressable
            disabled={busy}
            onPress={() => {
              void handleStart();
            }}
            layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
            style={{ background: theme.primaryBg, cornerRadius: 7 }}
          >
            <Text fontSize={12} fontWeight="semibold" color={theme.primaryInk}>
              {busy ? "Starting…" : "Start preview"}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              void refreshStatus();
            }}
            layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
            style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
          >
            <Text fontSize={12} color={theme.muted}>
              Refresh
            </Text>
          </Pressable>

          {selectedPort !== undefined && (
            <>
              <Pressable
                onPress={() => setReloadSeq((n) => n + 1)}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.text}>
                  Reload
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setDevice((d) => (d === "phone" ? "desktop" : "phone"))}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.muted}>
                  {device === "phone" ? "Phone" : "Desktop"}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setAnnotateOn((v) => !v)}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{
                  background: annotateOn ? theme.accentBg : theme.surfaceAlt,
                  cornerRadius: 7,
                  boxShadow: annotateOn ? hairlineRing(theme.accent) : undefined,
                }}
              >
                <Text
                  fontSize={12}
                  fontWeight="medium"
                  color={annotateOn ? theme.accent : theme.text}
                >
                  {annotateOn ? "Annotating" : "Annotate"}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setShowLogs((v) => !v)}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.muted}>
                  Logs
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  if (url !== "") {
                    writeClipboard(url);
                    setCopied(true);
                  }
                }}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={copied ? theme.success : theme.muted}>
                  {copied ? "Copied" : "Copy link"}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  if (url !== "") {
                    void openExternalUrl(url);
                  }
                }}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.link}>
                  Safari
                </Text>
              </Pressable>

              <Pressable
                disabled={busy}
                onPress={() => {
                  void handleStop(selectedPort);
                }}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.dangerBg, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.danger}>
                  Stop
                </Text>
              </Pressable>
            </>
          )}
        </View>

        {(sandbox?.servers.length ?? 0) > 1 && (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {sandbox?.servers.map((srv) => (
              <Pressable
                key={srv.port}
                onPress={() => {
                  void loadPortLink(srv.port).catch(failed);
                }}
                layout={{ height: 26, paddingHorizontal: 8, justifyContent: "center" }}
                style={{
                  background: selectedPort === srv.port ? theme.accentBg : theme.surfaceAlt,
                  cornerRadius: 6,
                }}
              >
                <Text
                  fontSize={11.5}
                  color={selectedPort === srv.port ? theme.accent : theme.muted}
                >
                  {`:${srv.port} (${srv.state})`}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {error !== undefined && (
          <Text fontSize={12.5} color={theme.danger}>
            {error}
          </Text>
        )}
      </View>

      {pendingTarget !== undefined && (
        <View
          layout={{ padding: 12, gap: 8 }}
          style={{ background: theme.surface, boxShadow: hairlineRing(theme.accent) }}
        >
          <Text fontSize={12} fontWeight="semibold" color={theme.accent}>
            {`Annotate ${pendingTarget.selector} (${pendingTarget.url}) · ${pendingTarget.viewport.width}×${pendingTarget.viewport.height}`}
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
              placeholder="What should change here?"
              onTextChanged={(change) => setNoteDraft(change.text)}
              layout={{ minHeight: 24 }}
            />
          </View>
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              disabled={noteDraft.trim() === ""}
              onPress={() => {
                setNotes((cur) => [
                  ...cur,
                  {
                    id: nextIdempotencyKey("n"),
                    port: String(selectedPort ?? ""),
                    device,
                    viewport: pendingTarget.viewport,
                    path: pendingTarget.url,
                    selector: pendingTarget.selector,
                    tag: pendingTarget.tag,
                    label: pendingTarget.text.trim().slice(0, 48) || pendingTarget.selector,
                    text: pendingTarget.text,
                    note: noteDraft.trim(),
                  },
                ]);
                setPendingTarget(undefined);
                setNoteDraft("");
              }}
              layout={{ height: 32, paddingHorizontal: 12, justifyContent: "center" }}
              style={{ background: theme.primaryBg, cornerRadius: 7 }}
            >
              <Text fontSize={12.5} fontWeight="semibold" color={theme.primaryInk}>
                Add note
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setPendingTarget(undefined);
                setNoteDraft("");
              }}
              layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
            >
              <Text fontSize={12.5} color={theme.muted}>
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {notes.length > 0 && (
        <View
          layout={{ paddingHorizontal: 12, paddingVertical: 8, gap: 6 }}
          style={{ background: theme.tray, boxShadow: hairlineRing(theme.line) }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text fontSize={12} fontWeight="semibold" color={theme.text}>
              {`${notes.length} annotation${notes.length === 1 ? "" : "s"}`}
            </Text>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <Pressable
                onPress={() => setNotes([])}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
              >
                <Text fontSize={12} color={theme.muted}>
                  Clear
                </Text>
              </Pressable>
              <Pressable
                onPress={handleAddToChat}
                layout={{ height: 30, paddingHorizontal: 12, justifyContent: "center" }}
                style={{ background: theme.primaryBg, cornerRadius: 7 }}
              >
                <Text fontSize={12} fontWeight="semibold" color={theme.primaryInk}>
                  Add to chat draft
                </Text>
              </Pressable>
            </View>
          </View>
          {notes.map((item) => (
            <View
              key={item.id}
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text fontSize={12} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
                {`${item.selector}: ${item.note}`}
              </Text>
              <Pressable onPress={() => setNotes((cur) => cur.filter((x) => x.id !== item.id))}>
                <Text fontSize={12} color={theme.danger}>
                  Remove
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {showLogs && activeServer !== undefined && (
        <ScrollView contentInsetAdjustmentBehavior="never" layout={{ maxHeight: 160 }}>
          <ScrollViewContent layout={{ padding: 10 }}>
            <Text fontSize={11.5} lineHeight={16} color={theme.muted}>
              {activeServer.tail.join("\n") || "No server output yet."}
            </Text>
          </ScrollViewContent>
        </ScrollView>
      )}

      <Hairline color={theme.line} />

      <View layout={{ flex: 1, paddingBottom: insets.bottom }}>
        {url !== "" ? (
          <NativeWebView
            url={url}
            blockedOrigin={origin.base}
            annotateMode={annotateOn}
            reloadSeq={reloadSeq}
            onAnnotation={(payloadJson) => {
              const decoded = capturedOf(payloadJson);

              if (Option.isSome(decoded)) {
                setPendingTarget(decoded.value);
              }
            }}
            onLoadState={setLoadState}
            layout={{ flex: 1 }}
          />
        ) : (
          <View
            layout={{
              flex: 1,
              justifyContent: "center",
              alignItems: "center",
              padding: 24,
              gap: 8,
            }}
          >
            <Text fontSize={15} fontWeight="semibold" color={theme.text}>
              No preview server running
            </Text>
            <Text fontSize={13.5} lineHeight={20} color={theme.muted}>
              Tap Start preview above to launch the repository dev server in an isolated origin.
            </Text>
            {loadState !== "idle" && (
              <Text fontSize={12} color={theme.quiet}>
                {loadState}
              </Text>
            )}
          </View>
        )}
      </View>
    </View>
  );
};
