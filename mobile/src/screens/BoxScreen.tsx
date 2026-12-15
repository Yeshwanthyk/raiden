import { Predicate, Schema } from "effect";
import { WebSocket as NativeWebSocket } from "nitro-networking";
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
import { NativeWebView } from "app-raidenwebview";
import { Repo } from "../../../src/protocol/repo.ts";
import { BoxPort } from "../../../src/protocol/box.ts";
import type { BoxFollowers, BoxSqlResult, BoxStatus } from "../../../src/protocol/box.ts";
import {
  boxAppLink,
  boxExec,
  boxFollowers,
  boxPreviewLink,
  boxServe,
  boxSql,
  boxStatus,
  boxStop,
  boxTtyUrl,
  deleteBox,
  removeBoxFollower,
  updateBox,
} from "../../../src/protocol/client.ts";
import { openExternalUrl, reportFailure } from "../auth.ts";
import { useAppSessions } from "../live.ts";
import { Hairline, hairlineRing, Pressable, SegmentedControl, useTheme } from "../theme.tsx";

export const NEW_BOX_PROMPT =
  "Create a Box for this repository. Ask me what data, app, or workflow it should hold if anything is unclear, then create the Box and set up its SQLite schema, API calls, and app.";

type BoxTab = "app" | "data" | "run" | "followers" | "settings";

const MAX_TTY_CHARS = 24_000;

const appendTerm = (held: string, chunk: string) => {
  const combined = held + chunk;

  return combined.length > MAX_TTY_CHARS ? combined.slice(-MAX_TTY_CHARS) : combined;
};

const LinuxTtyCard = ({ boxId, theme }: { boxId: string; theme: ReturnType<typeof useTheme> }) => {
  const { origin } = useAppSessions();
  const [state, setState] = useState<"closed" | "connecting" | "open">("closed");
  const [transcript, setTranscript] = useState("");
  const [line, setLine] = useState("");
  const [failure, setFailure] = useState<string>();
  const socketRef = useRef<NativeWebSocket | undefined>(undefined);
  const inputRef = useRef<TextInputRef>(null);

  useEffect(
    () => () => {
      socketRef.current?.close();
      socketRef.current = undefined;
    },
    [boxId],
  );

  const disconnect = () => {
    socketRef.current?.close();
    socketRef.current = undefined;
    setState("closed");
  };

  const connect = () => {
    disconnect();
    setFailure(undefined);
    setState("connecting");

    const socket = new NativeWebSocket(boxTtyUrl(origin, boxId).toString());

    socketRef.current = socket;

    socket.addOnOpenedListener(() => {
      if (socketRef.current === socket) {
        setState("open");
      }
    });

    socket.addOnMessageReceivedListener((data) => {
      if (Predicate.isString(data)) {
        setTranscript((held) => appendTerm(held, data));
      } else {
        const bytes = new Uint8Array(data);
        let decoded = "";

        for (const byte of bytes) {
          decoded += String.fromCharCode(byte);
        }

        setTranscript((held) => appendTerm(held, decoded));
      }
    });

    socket.addOnClosedListener(() => {
      if (socketRef.current === socket) {
        socketRef.current = undefined;
        setState("closed");
      }
    });
  };

  const sendLine = () => {
    const socket = socketRef.current;

    if (socket === undefined || state !== "open") {
      return;
    }

    void socket.send(`${line}\n`);
    setLine("");
    inputRef.current?.setText("");
  };

  const sendCtrlC = () => {
    const socket = socketRef.current;

    if (socket !== undefined && state === "open") {
      void socket.send("\u0003");
    }
  };

  return (
    <View
      layout={{ padding: 12, gap: 10 }}
      style={{
        background: theme.surface,
        cornerRadius: 10,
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
        <Text fontSize={13} fontWeight="semibold" color={theme.text}>
          {`Linux TTY (${state})`}
        </Text>
        <View layout={{ flexDirection: "row", gap: 6 }}>
          {state === "closed" ? (
            <Pressable
              onPress={connect}
              layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
              style={{ background: theme.primaryBg, cornerRadius: 7 }}
            >
              <Text fontSize={12} fontWeight="semibold" color={theme.primaryInk}>
                Connect
              </Text>
            </Pressable>
          ) : (
            <>
              <Pressable
                onPress={sendCtrlC}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.warning}>
                  Ctrl-C
                </Text>
              </Pressable>
              <Pressable
                onPress={disconnect}
                layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
                style={{ background: theme.dangerBg, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.danger}>
                  Close
                </Text>
              </Pressable>
            </>
          )}
          {transcript !== "" && (
            <Pressable
              onPress={() => setTranscript("")}
              layout={{ height: 30, paddingHorizontal: 8, justifyContent: "center" }}
              style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
            >
              <Text fontSize={12} color={theme.muted}>
                Clear
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      {failure !== undefined && (
        <Text fontSize={12} color={theme.danger}>
          {failure}
        </Text>
      )}

      <View
        layout={{ padding: 10, minHeight: 120 }}
        style={{ background: theme.sunken, cornerRadius: 8, boxShadow: hairlineRing(theme.line) }}
      >
        <Text fontSize={11.5} lineHeight={16.5} color={theme.text}>
          {transcript ||
            (state === "open"
              ? "Connected. Send a shell command below."
              : "Tap Connect to open a live shell.")}
        </Text>
      </View>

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
            ref={inputRef}
            placeholder="Shell command…"
            onTextChanged={(c) => setLine(c.text)}
            layout={{ minHeight: 22 }}
          />
        </View>
        <Pressable
          disabled={state !== "open"}
          onPress={sendLine}
          layout={{ height: 38, paddingHorizontal: 12, justifyContent: "center" }}
          style={{
            background: state === "open" ? theme.primaryBg : theme.surfaceAlt,
            cornerRadius: 8,
          }}
        >
          <Text
            fontSize={12.5}
            fontWeight="semibold"
            color={state === "open" ? theme.primaryInk : theme.quiet}
          >
            Send
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

export const BoxScreen = ({
  boxId,
  onBuildApp,
  onDeleted,
}: {
  boxId: string;
  onBuildApp: (repo: string, prompt: string) => void;
  onDeleted: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const { origin, boxes, projects, refresh, onUnauthorized } = useAppSessions();
  const box = boxes.get(boxId);

  const [tab, setTab] = useState<BoxTab>("app");
  const [appUrl, setAppUrl] = useState<string | null>(null);
  const [appLoading, setAppLoading] = useState(true);
  const [status, setStatus] = useState<BoxStatus>();
  const [tables, setTables] = useState<ReadonlyArray<string>>([]);

  const [sqlText, setSqlText] = useState(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_box_%' AND name NOT LIKE '_uk_%'",
  );

  const [sqlResult, setSqlResult] = useState<BoxSqlResult>();
  const [cmdText, setCmdText] = useState("");
  const [cmdOutput, setCmdOutput] = useState<string>();
  const [servePreviewUrl, setServePreviewUrl] = useState("");
  const [followers, setFollowers] = useState<typeof BoxFollowers.Type>();

  const [descDraft, setDescDraft] = useState(box?.description ?? "");
  const [guideDraft, setGuideDraft] = useState(box?.guide ?? "");
  const [setupDraft, setSetupDraft] = useState(box?.setup ?? "");
  const [commandDraft, setCommandDraft] = useState(box?.command ?? "");

  const [portDraft, setPortDraft] = useState(
    box?.port !== null && box?.port !== undefined ? String(box.port) : "",
  );

  const [sharedDraft, setSharedDraft] = useState<ReadonlyArray<string>>(box?.projects ?? []);
  const [newShareRepo, setNewShareRepo] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const sqlInputRef = useRef<TextInputRef>(null);
  const newShareRef = useRef<TextInputRef>(null);

  useEffect(() => {
    let active = true;

    const loadApp = async () => {
      try {
        const link = await boxAppLink(origin, boxId);

        if (active) {
          setAppUrl(link.url);
        }
      } catch (error) {
        if (active) {
          reportFailure(error, onUnauthorized, setError);
        }
      } finally {
        if (active) {
          setAppLoading(false);
        }
      }
    };

    void loadApp();

    return () => {
      active = false;
    };
  }, [origin, boxId, onUnauthorized]);

  useEffect(() => {
    if (tab === "data") {
      void boxSql(
        origin,
        boxId,
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_box_%' AND name NOT LIKE '_uk_%' ORDER BY name",
      )
        .then((res) => {
          const found = res.rows
            .map((r) => String(Object.values(r)[0] ?? ""))
            .filter((name) => name !== "");

          setTables(found);
        })
        .catch(() => undefined);
    } else if (tab === "run") {
      void boxStatus(origin, boxId)
        .then(setStatus)
        .catch(() => undefined);
    } else if (tab === "followers") {
      void boxFollowers(origin, boxId)
        .then(setFollowers)
        .catch(() => undefined);
    }
  }, [tab, origin, boxId]);

  const runSql = async (query: string) => {
    if (query.trim() === "" || busy) {
      return;
    }

    void Keyboard.dismiss();
    setBusy(true);
    setError(undefined);

    try {
      const res = await boxSql(origin, boxId, query.trim());

      setSqlResult(res);
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const runCommand = async () => {
    if (cmdText.trim() === "" || busy) {
      return;
    }

    void Keyboard.dismiss();
    setBusy(true);
    setError(undefined);

    try {
      const res = await boxExec(origin, boxId, cmdText.trim());

      setCmdOutput(`exit ${res.exit}\n${res.output.trim() || "(no output)"}`);
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleStartServer = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    try {
      const res = await boxServe(origin, boxId, {});
      const port = res.server?.port;

      if (res.url !== undefined) {
        setServePreviewUrl(res.url);
      } else if (port !== undefined) {
        const link = await boxPreviewLink(origin, boxId, port);

        setServePreviewUrl(link.url);
      }

      setStatus(await boxStatus(origin, boxId));
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleStopServer = async (port: number) => {
    setBusy(true);
    setError(undefined);

    try {
      setStatus(await boxStop(origin, boxId, port));
      setServePreviewUrl("");
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveFollower = async (sessionId: string) => {
    setBusy(true);
    setError(undefined);

    try {
      setFollowers(await removeBoxFollower(origin, boxId, sessionId));
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);
    setNotice(undefined);

    try {
      const parsedPort = portDraft.trim() === "" ? undefined : Number(portDraft);

      if (parsedPort !== undefined && !Schema.is(BoxPort)(parsedPort)) {
        setError("Choose a port from 1024 to 65535.");

        return;
      }

      const baseUpdate = {
        description: descDraft.trim(),
        guide: guideDraft.trim(),
        projects: [...sharedDraft],
        setup: setupDraft.trim(),
        command: commandDraft.trim(),
      };

      await updateBox(
        origin,
        boxId,
        parsedPort !== undefined ? { ...baseUpdate, port: parsedPort } : baseUpdate,
      );
      setNotice("Box settings saved.");
      refresh();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBox = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);

    try {
      await deleteBox(origin, boxId);
      refresh();
      onDeleted();
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const affectedRepos = useMemo(
    () => (box === undefined ? [] : [box.repo, ...box.projects]),
    [box],
  );

  if (box === undefined) {
    return (
      <View layout={{ flex: 1, padding: 20 }} style={{ background: theme.bg }}>
        <Text fontSize={14} color={theme.quiet}>
          Box not found.
        </Text>
      </View>
    );
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <View
        layout={{ paddingHorizontal: 14, paddingVertical: 8, gap: 8 }}
        style={{ background: theme.surface, boxShadow: hairlineRing(theme.line) }}
      >
        <View
          layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <Text fontSize={12.5} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
            {`${box.repo}${box.projects.length > 0 ? ` +${box.projects.length}` : ""}`}
          </Text>
          <Text fontSize={11.5} fontWeight="medium" color={theme.quiet}>
            {box.kind === "linux" ? "Linux VM" : "Container"}
          </Text>
        </View>

        <SegmentedControl
          options={[
            { value: "app", label: "App" },
            { value: "data", label: "Data" },
            { value: "run", label: "Run" },
            { value: "followers", label: "Crew" },
            { value: "settings", label: "Settings" },
          ]}
          value={tab}
          onChange={setTab}
          theme={theme}
        />

        {error !== undefined && (
          <Text fontSize={12.5} color={theme.danger}>
            {error}
          </Text>
        )}
        {notice !== undefined && (
          <Text fontSize={12.5} color={theme.success}>
            {notice}
          </Text>
        )}
      </View>

      <Hairline color={theme.line} />

      {tab === "app" && (
        <View layout={{ flex: 1, paddingBottom: insets.bottom }}>
          {appLoading ? (
            <View layout={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
              <Text fontSize={14} color={theme.quiet}>
                Loading Box app…
              </Text>
            </View>
          ) : appUrl !== null ? (
            <NativeWebView url={appUrl} blockedOrigin={origin.base} layout={{ flex: 1 }} />
          ) : (
            <View
              layout={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
                padding: 24,
                gap: 12,
              }}
            >
              <Text fontSize={16} fontWeight="semibold" color={theme.text}>
                No app built yet
              </Text>
              <Text fontSize={13.5} lineHeight={20} color={theme.muted}>
                This Box has no /workspace/app static app yet. Start a session to build one, or
                inspect its SQLite data and commands in the tabs above.
              </Text>
              <Pressable
                onPress={() =>
                  onBuildApp(
                    box.repo,
                    `Build a clean static app in /workspace/app for the "${box.name}" Box (${box.id}).`,
                  )
                }
                layout={{ height: 42, paddingHorizontal: 16, justifyContent: "center" }}
                style={{ background: theme.primaryBg, cornerRadius: 9 }}
              >
                <Text fontSize={14} fontWeight="semibold" color={theme.primaryInk}>
                  Build an app for {box.name}
                </Text>
              </Pressable>
            </View>
          )}
        </View>
      )}

      {tab !== "app" && (
        <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
          <ScrollViewContent
            layout={{
              paddingHorizontal: 16,
              paddingTop: 14,
              paddingBottom: Math.max(insets.bottom, keyboard) + 28,
              gap: 14,
            }}
          >
            {tab === "data" && (
              <>
                {tables.length > 0 && (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {tables.map((t) => (
                      <Pressable
                        key={t}
                        onPress={() => {
                          const q = `SELECT * FROM "${t.replaceAll('"', '""')}" LIMIT 50`;

                          setSqlText(q);
                          sqlInputRef.current?.setText(q);
                          void runSql(q);
                        }}
                        layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                        style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                      >
                        <Text fontSize={12.5} color={theme.link}>
                          {t}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}

                <View
                  layout={{ paddingHorizontal: 12, paddingVertical: 10 }}
                  style={{
                    background: theme.surface,
                    cornerRadius: 10,
                    boxShadow: hairlineRing(theme.lineStrong),
                  }}
                >
                  <TextInput
                    ref={sqlInputRef}
                    multiline
                    defaultValue={sqlText}
                    placeholder="SELECT * FROM …"
                    onTextChanged={(change) => setSqlText(change.text)}
                    layout={{ minHeight: 68 }}
                  />
                </View>

                <Pressable
                  disabled={busy}
                  onPress={() => {
                    void runSql(sqlText);
                  }}
                  layout={{
                    alignSelf: "flex-start",
                    height: 38,
                    paddingHorizontal: 14,
                    justifyContent: "center",
                  }}
                  style={{ background: theme.primaryBg, cornerRadius: 8 }}
                >
                  <Text fontSize={13.5} fontWeight="semibold" color={theme.primaryInk}>
                    {busy ? "Running…" : "Run SQL"}
                  </Text>
                </Pressable>

                {sqlResult !== undefined && (
                  <View
                    layout={{ padding: 12, gap: 6 }}
                    style={{
                      background: theme.sunken,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.line),
                    }}
                  >
                    <Text fontSize={12} fontWeight="semibold" color={theme.quiet}>
                      {`${sqlResult.rows.length} row${sqlResult.rows.length === 1 ? "" : "s"}`}
                    </Text>
                    {sqlResult.rows.slice(0, 50).map((row, idx) => (
                      <Text key={idx} fontSize={12} lineHeight={17} color={theme.text}>
                        {Object.entries(row)
                          .map(([k, v]) => `${k}: ${v === null ? "NULL" : String(v)}`)
                          .join(" · ")}
                      </Text>
                    ))}
                  </View>
                )}
              </>
            )}

            {tab === "run" && (
              <>
                {box.kind === "linux" && <LinuxTtyCard boxId={boxId} theme={theme} />}

                {status?.unsavedFilesLost === true && (
                  <View
                    layout={{ padding: 10 }}
                    style={{ background: theme.warningBg, cornerRadius: 8 }}
                  >
                    <Text fontSize={12.5} color={theme.warning}>
                      Some unsaved container files were lost during the last idle shutdown.
                    </Text>
                  </View>
                )}

                <View layout={{ gap: 8 }}>
                  <Text fontSize={12.5} fontWeight="semibold" color={theme.quiet}>
                    Run one-shot command
                  </Text>
                  <View
                    layout={{ paddingHorizontal: 12, paddingVertical: 10 }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.lineStrong),
                    }}
                  >
                    <TextInput
                      placeholder={box.kind === "linux" ? "ls -la /home/user" : "ls -la /workspace"}
                      onTextChanged={(change) => setCmdText(change.text)}
                      layout={{ minHeight: 24 }}
                    />
                  </View>
                  <Pressable
                    disabled={busy || cmdText.trim() === ""}
                    onPress={() => {
                      void runCommand();
                    }}
                    layout={{
                      alignSelf: "flex-start",
                      height: 38,
                      paddingHorizontal: 14,
                      justifyContent: "center",
                    }}
                    style={{ background: theme.primaryBg, cornerRadius: 8 }}
                  >
                    <Text fontSize={13.5} fontWeight="semibold" color={theme.primaryInk}>
                      {busy ? "Running…" : "Execute"}
                    </Text>
                  </Pressable>
                </View>

                {cmdOutput !== undefined && (
                  <View
                    layout={{ padding: 12 }}
                    style={{
                      background: theme.sunken,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.line),
                    }}
                  >
                    <Text fontSize={12} lineHeight={17.5} color={theme.text}>
                      {cmdOutput}
                    </Text>
                  </View>
                )}

                {box.kind !== "linux" && (
                  <View
                    layout={{ padding: 12, gap: 8 }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.line),
                    }}
                  >
                    <Text fontSize={13} fontWeight="semibold" color={theme.text}>
                      Container server
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Pressable
                        disabled={busy}
                        onPress={() => {
                          void handleStartServer();
                        }}
                        layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                        style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
                      >
                        <Text fontSize={12.5} color={theme.text}>
                          Start server
                        </Text>
                      </Pressable>
                      {status?.servers.map((srv) => (
                        <Pressable
                          key={srv.port}
                          disabled={busy}
                          onPress={() => {
                            void handleStopServer(srv.port);
                          }}
                          layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                          style={{ background: theme.dangerBg, cornerRadius: 8 }}
                        >
                          <Text fontSize={12.5} color={theme.danger}>
                            {`Stop :${srv.port}`}
                          </Text>
                        </Pressable>
                      ))}
                      {servePreviewUrl !== "" && (
                        <Pressable
                          onPress={() => {
                            void openExternalUrl(servePreviewUrl);
                          }}
                          layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                          style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
                        >
                          <Text fontSize={12.5} color={theme.link}>
                            Open preview →
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                )}
              </>
            )}

            {tab === "followers" && (
              <View layout={{ gap: 10 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
                  Sessions following events from this Box
                </Text>
                {(followers?.length ?? 0) === 0 ? (
                  <Text fontSize={14} color={theme.quiet}>
                    No sessions are following this Box.
                  </Text>
                ) : (
                  followers?.map((f) => (
                    <View
                      key={f.session}
                      layout={{
                        padding: 12,
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                      }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 10,
                        boxShadow: hairlineRing(theme.line),
                      }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text
                          fontSize={14}
                          fontWeight="medium"
                          color={theme.text}
                          numberOfLines={1}
                        >
                          {f.session}
                        </Text>
                        <Text fontSize={12} color={theme.quiet}>
                          {f.events.join(", ")}
                        </Text>
                      </View>
                      <Pressable
                        disabled={busy}
                        onPress={() => {
                          void handleRemoveFollower(f.session);
                        }}
                        layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                        style={{ background: theme.dangerBg, cornerRadius: 7 }}
                      >
                        <Text fontSize={12} color={theme.danger}>
                          Remove
                        </Text>
                      </Pressable>
                    </View>
                  ))
                )}
              </View>
            )}

            {tab === "settings" && (
              <View layout={{ gap: 14 }}>
                <View layout={{ gap: 6 }}>
                  <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
                    Description
                  </Text>
                  <View
                    layout={{ paddingHorizontal: 12, paddingVertical: 9 }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 9,
                      boxShadow: hairlineRing(theme.lineStrong),
                    }}
                  >
                    <TextInput
                      defaultValue={descDraft}
                      onTextChanged={(c) => setDescDraft(c.text)}
                      layout={{ minHeight: 22 }}
                    />
                  </View>
                </View>

                <View layout={{ gap: 6 }}>
                  <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
                    Guide (shown to agents)
                  </Text>
                  <View
                    layout={{ paddingHorizontal: 12, paddingVertical: 9 }}
                    style={{
                      background: theme.surface,
                      cornerRadius: 9,
                      boxShadow: hairlineRing(theme.lineStrong),
                    }}
                  >
                    <TextInput
                      multiline
                      defaultValue={guideDraft}
                      onTextChanged={(c) => setGuideDraft(c.text)}
                      layout={{ minHeight: 80 }}
                    />
                  </View>
                </View>

                <View layout={{ gap: 6 }}>
                  <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
                    Shared repositories
                  </Text>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {sharedDraft.map((r) => (
                      <Pressable
                        key={r}
                        onPress={() => setSharedDraft((cur) => cur.filter((x) => x !== r))}
                        layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                        style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                      >
                        <Text fontSize={12} color={theme.text}>
                          {`${r} ×`}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <View
                      layout={{ flex: 1, paddingHorizontal: 10, paddingVertical: 8 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 8,
                        boxShadow: hairlineRing(theme.lineStrong),
                      }}
                    >
                      <TextInput
                        ref={newShareRef}
                        placeholder="Add owner/repo…"
                        onTextChanged={(c) => setNewShareRepo(c.text)}
                        layout={{ minHeight: 22 }}
                      />
                    </View>
                    <Pressable
                      onPress={() => {
                        const clean = newShareRepo.trim();

                        if (Schema.is(Repo)(clean) && !sharedDraft.includes(clean)) {
                          setSharedDraft((cur) => [...cur, clean]);
                          setNewShareRepo("");
                          newShareRef.current?.setText("");
                        }
                      }}
                      layout={{ height: 38, paddingHorizontal: 12, justifyContent: "center" }}
                      style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
                    >
                      <Text fontSize={13} color={theme.text}>
                        Add
                      </Text>
                    </Pressable>
                  </View>
                  {projects.some((p) => p !== box.repo && !sharedDraft.includes(p)) && (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {projects
                        .filter((p) => p !== box.repo && !sharedDraft.includes(p))
                        .slice(0, 5)
                        .map((p) => (
                          <Pressable
                            key={p}
                            onPress={() => setSharedDraft((cur) => [...cur, p])}
                            layout={{ paddingHorizontal: 8, paddingVertical: 4 }}
                            style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
                          >
                            <Text fontSize={11.5} color={theme.link}>
                              {`+ ${p}`}
                            </Text>
                          </Pressable>
                        ))}
                    </View>
                  )}
                </View>

                {box.kind !== "linux" && (
                  <View layout={{ gap: 8 }}>
                    <Text fontSize={12} fontWeight="medium" color={theme.quiet}>
                      Container setup / server command / port
                    </Text>
                    <View
                      layout={{ paddingHorizontal: 12, paddingVertical: 8 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 8,
                        boxShadow: hairlineRing(theme.lineStrong),
                      }}
                    >
                      <TextInput
                        defaultValue={setupDraft}
                        placeholder="Setup command"
                        onTextChanged={(c) => setSetupDraft(c.text)}
                        layout={{ minHeight: 22 }}
                      />
                    </View>
                    <View
                      layout={{ paddingHorizontal: 12, paddingVertical: 8 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 8,
                        boxShadow: hairlineRing(theme.lineStrong),
                      }}
                    >
                      <TextInput
                        defaultValue={commandDraft}
                        placeholder="Server command"
                        onTextChanged={(c) => setCommandDraft(c.text)}
                        layout={{ minHeight: 22 }}
                      />
                    </View>
                    <View
                      layout={{ paddingHorizontal: 12, paddingVertical: 8 }}
                      style={{
                        background: theme.surface,
                        cornerRadius: 8,
                        boxShadow: hairlineRing(theme.lineStrong),
                      }}
                    >
                      <TextInput
                        defaultValue={portDraft}
                        placeholder="Port (e.g. 3000)"
                        onTextChanged={(c) => setPortDraft(c.text)}
                        layout={{ minHeight: 22 }}
                      />
                    </View>
                  </View>
                )}

                <Pressable
                  disabled={busy}
                  onPress={() => {
                    void handleSaveSettings();
                  }}
                  layout={{ height: 44, justifyContent: "center", alignItems: "center" }}
                  style={{ background: theme.primaryBg, cornerRadius: 9 }}
                >
                  <Text fontSize={14.5} fontWeight="semibold" color={theme.primaryInk}>
                    {busy ? "Saving…" : "Save Box settings"}
                  </Text>
                </Pressable>

                <Hairline color={theme.line} />

                {!confirmDelete ? (
                  <Pressable
                    onPress={() => setConfirmDelete(true)}
                    layout={{ height: 42, justifyContent: "center", alignItems: "center" }}
                    style={{ background: theme.dangerBg, cornerRadius: 9 }}
                  >
                    <Text fontSize={14} fontWeight="medium" color={theme.danger}>
                      Delete Box
                    </Text>
                  </Pressable>
                ) : (
                  <View
                    layout={{ padding: 12, gap: 8 }}
                    style={{
                      background: theme.dangerBg,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.danger),
                    }}
                  >
                    <Text fontSize={13} lineHeight={19} color={theme.danger}>
                      {`Deleting "${box.name}" removes its database and files from: ${affectedRepos.join(", ")}.`}
                    </Text>
                    <View layout={{ flexDirection: "row", gap: 8 }}>
                      <Pressable
                        disabled={busy}
                        onPress={() => {
                          void handleDeleteBox();
                        }}
                        layout={{ height: 36, paddingHorizontal: 14, justifyContent: "center" }}
                        style={{ background: theme.danger, cornerRadius: 8 }}
                      >
                        <Text fontSize={13} fontWeight="semibold" color="#ffffff">
                          Confirm delete
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setConfirmDelete(false)}
                        layout={{ height: 36, paddingHorizontal: 10, justifyContent: "center" }}
                      >
                        <Text fontSize={13} color={theme.muted}>
                          Cancel
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                )}
              </View>
            )}
          </ScrollViewContent>
        </ScrollView>
      )}
    </View>
  );
};
