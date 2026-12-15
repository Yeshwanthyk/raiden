import { Match } from "effect";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useKeyboardInset,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import type { TextInputRef } from "nitro-ui-renderer";
import type { Preferences } from "../../../src/protocol/home.ts";
import type { McpServers } from "../../../src/protocol/mcp.ts";
import { INSTRUCTIONS_BYTES } from "../../../src/protocol/skills.ts";
import type { SkillsStatus } from "../../../src/protocol/skills.ts";
import { VERIFICATION_URL } from "../../../src/providers/contract.ts";
import type { ModelChoice, ModelsStatus, Vendor } from "../../../src/providers/contract.ts";
import type { NewCode, RunnerList } from "../../../src/runner/contract.ts";
import {
  addMcpServer,
  beginChatgpt,
  dropKey,
  forgetChatgpt,
  listRunners,
  mcpServers,
  modelsStatus,
  newRunnerCode,
  readInstructions,
  readPreferences,
  removeMcpServer,
  revokeRunner,
  saveInstructions,
  savePreferences,
  skillsStatus,
  storeGithubToken,
  storeKey,
  syncMcpServer,
  syncSkills,
} from "../../../src/protocol/client.ts";
import { openExternalUrl, writeClipboard, reportFailure } from "../auth.ts";
import { fallbackChoice, ModelPickerSheet, shortModelName } from "../components/ModelPicker.tsx";
import { useAppSessions, useLiveLoad } from "../live.ts";
import {
  Hairline,
  hairlineRing,
  Pressable,
  SegmentedControl,
  useTheme,
  useThemeMode,
} from "../theme.tsx";

const CHATGPT_POLL_MS = 2000;

const VENDORS: ReadonlyArray<{
  readonly id: Vendor;
  readonly label: string;
  readonly placeholder: string;
}> = [
  { id: "anthropic", label: "Anthropic API key", placeholder: "sk-ant-api03-…" },
  { id: "claude", label: "Claude setup token", placeholder: "sk-ant-oat01-…" },
  { id: "opencode-go", label: "OpenCode Go key", placeholder: "API key" },
];

const utf8ByteLength = (text: string) => {
  let bytes = 0;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }

  return bytes;
};

export const SettingsScreen = () => {
  const theme = useTheme();
  const { mode, setMode } = useThemeMode();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const { origin, onUnauthorized, onSignOut } = useAppSessions();

  const [models, setModels] = useState<ModelsStatus>();
  const [prefs, setPrefs] = useState<typeof Preferences.Type>();
  const [skills, setSkills] = useState<SkillsStatus>();
  const [instructions, setInstructions] = useState("");
  const [runners, setRunners] = useState<typeof RunnerList.Type>();
  const [pairCode, setPairCode] = useState<NewCode>();
  const [mcp, setMcp] = useState<McpServers>();

  const [githubToken, setGithubToken] = useState("");
  const [vendorDrafts, setVendorDrafts] = useState<Record<string, string>>({});
  const [pickerTarget, setPickerTarget] = useState<"captain" | "thread" | "subagent">();
  const [skillRepo, setSkillRepo] = useState("");
  const [skillBranch, setSkillBranch] = useState("main");
  const [skillFolder, setSkillFolder] = useState("skills");
  const [mcpName, setMcpName] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");
  const [mcpToken, setMcpToken] = useState("");

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();

  const skillRepoRef = useRef<TextInputRef>(null);
  const skillBranchRef = useRef<TextInputRef>(null);
  const skillFolderRef = useRef<TextInputRef>(null);
  const instructionsRef = useRef<TextInputRef>(null);

  const read = useCallback(
    async (current: () => boolean) => {
      const [m, p, sk, ins, run, mc] = await Promise.all([
        modelsStatus(origin),
        readPreferences(origin),
        skillsStatus(origin),
        readInstructions(origin),
        listRunners(origin),
        mcpServers(origin),
      ]);

      if (!current()) {
        return;
      }

      setModels(m);
      setPrefs(p);
      setSkills(sk);

      const nextRepo = sk.source?.repo ?? "";
      const nextBranch = sk.source?.branch ?? "main";
      const nextFolder = sk.source?.folder ?? "skills";

      setSkillRepo(nextRepo);
      setSkillBranch(nextBranch);
      setSkillFolder(nextFolder);
      skillRepoRef.current?.setText(nextRepo);
      skillBranchRef.current?.setText(nextBranch);
      skillFolderRef.current?.setText(nextFolder);

      setInstructions(ins.text);
      instructionsRef.current?.setText(ins.text);

      setRunners(run);
      setMcp(mc);
    },
    [origin],
  );

  const { error, setError } = useLiveLoad(read, 0, onUnauthorized);

  const chatgptPending =
    models !== undefined &&
    Match.value(models.chatgpt).pipe(
      Match.tag("pending", () => true),
      Match.orElse(() => false),
    );

  useEffect(() => {
    if (!chatgptPending) {
      return;
    }

    const timer = setInterval(() => {
      void modelsStatus(origin)
        .then(setModels)
        .catch(() => undefined);
    }, CHATGPT_POLL_MS);

    return () => clearInterval(timer);
  }, [chatgptPending, origin]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(undefined);
    setNotice(undefined);

    try {
      await fn();
      setNotice(label);
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const vendorState = (vendor: Vendor) => {
    if (models === undefined) {
      return "unknown";
    }

    if (vendor === "anthropic") {
      return models.anthropic;
    }

    if (vendor === "claude") {
      return models.claude;
    }

    return models["opencode-go"];
  };

  const handleSaveDefaultModel = async (
    target: "captain" | "thread" | "subagent",
    choice: ModelChoice,
  ) => {
    if (prefs === undefined) {
      return;
    }

    const next: typeof Preferences.Type = { ...prefs, [target]: choice };

    await runAction("Default models saved.", async () => {
      setPrefs(await savePreferences(origin, next));
      setPickerTarget(undefined);
    });
  };

  const chatgptState =
    models === undefined
      ? {
          label: "loading",
          color: theme.quiet,
          active: false,
          pendingCode: undefined,
        }
      : Match.value(models.chatgpt).pipe(
          Match.tag("active", () => ({
            label: "active",
            color: theme.success,
            active: true,
            pendingCode: undefined,
          })),
          Match.tag("pending", ({ userCode }) => ({
            label: "pending",
            color: theme.warning,
            active: false,
            pendingCode: userCode,
          })),
          Match.tag("needs_login", () => ({
            label: "needs_login",
            color: theme.warning,
            active: false,
            pendingCode: undefined,
          })),
          Match.tag("signed_out", () => ({
            label: "signed_out",
            color: theme.quiet,
            active: false,
            pendingCode: undefined,
          })),
          Match.exhaustive,
        );

  const instructionBytes = utf8ByteLength(instructions);
  const instructionsOverLimit = instructionBytes > INSTRUCTIONS_BYTES;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: Math.max(insets.bottom, keyboard) + 32,
            gap: 20,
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

          <View layout={{ gap: 8 }}>
            <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
              Appearance
            </Text>
            <SegmentedControl
              options={[
                { value: "system", label: "System" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
              value={mode}
              onChange={setMode}
              theme={theme}
            />
          </View>

          <Hairline color={theme.line} />

          <View layout={{ gap: 8 }}>
            <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
              GitHub token
            </Text>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <View
                layout={{ flex: 1, paddingHorizontal: 12, paddingVertical: 9 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 9,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  placeholder="ghp_… or github_pat_…"
                  onTextChanged={(c) => setGithubToken(c.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
              <Pressable
                disabled={busy || githubToken.trim() === ""}
                onPress={() => {
                  void runAction("GitHub token saved.", async () => {
                    await storeGithubToken(origin, githubToken.trim());
                    setGithubToken("");
                  });
                }}
                layout={{ height: 40, paddingHorizontal: 14, justifyContent: "center" }}
                style={{ background: theme.primaryBg, cornerRadius: 9 }}
              >
                <Text fontSize={13.5} fontWeight="semibold" color={theme.primaryInk}>
                  Save
                </Text>
              </Pressable>
            </View>
          </View>

          <Hairline color={theme.line} />

          <View layout={{ gap: 12 }}>
            <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
              Model providers
            </Text>

            <View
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
                }}
              >
                <Text fontSize={14.5} fontWeight="semibold" color={theme.text}>
                  ChatGPT
                </Text>
                <Text fontSize={12} color={chatgptState.color}>
                  {chatgptState.label}
                </Text>
              </View>

              {chatgptState.pendingCode !== undefined && (
                <View layout={{ gap: 6 }}>
                  <Text fontSize={14} fontWeight="bold" color={theme.accent}>
                    {`Code: ${chatgptState.pendingCode}`}
                  </Text>
                  <Text fontSize={12} color={theme.quiet}>
                    Waiting for verification… polling automatically.
                  </Text>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <Pressable
                      onPress={() => {
                        writeClipboard(chatgptState.pendingCode ?? "");
                        setNotice("Copied device code.");
                      }}
                      layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                      style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                    >
                      <Text fontSize={12.5} color={theme.text}>
                        Copy code
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        void openExternalUrl(VERIFICATION_URL);
                      }}
                      layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                      style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                    >
                      <Text fontSize={12.5} color={theme.link}>
                        Open verification →
                      </Text>
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      onPress={() => {
                        void runAction("Cancelled ChatGPT login.", async () => {
                          setModels(await forgetChatgpt(origin));
                        });
                      }}
                      layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                      style={{ background: theme.dangerBg, cornerRadius: 7 }}
                    >
                      <Text fontSize={12.5} color={theme.danger}>
                        Cancel
                      </Text>
                    </Pressable>
                  </View>
                </View>
              )}

              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  disabled={busy}
                  onPress={() => {
                    void runAction("Started ChatGPT login.", async () => {
                      setModels(await beginChatgpt(origin));
                    });
                  }}
                  layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                  style={{ background: theme.surfaceAlt, cornerRadius: 8 }}
                >
                  <Text fontSize={12.5} color={theme.text}>
                    {chatgptState.active ? "Reconnect" : "Sign in"}
                  </Text>
                </Pressable>
                {chatgptState.active && (
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      void runAction("Signed out of ChatGPT.", async () => {
                        setModels(await forgetChatgpt(origin));
                      });
                    }}
                    layout={{ height: 34, paddingHorizontal: 12, justifyContent: "center" }}
                    style={{ background: theme.dangerBg, cornerRadius: 8 }}
                  >
                    <Text fontSize={12.5} color={theme.danger}>
                      Disconnect
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>

            {VENDORS.map((vendor) => {
              const state = vendorState(vendor.id);
              const draft = vendorDrafts[vendor.id] ?? "";

              return (
                <View
                  key={vendor.id}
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
                    }}
                  >
                    <Text fontSize={14} fontWeight="medium" color={theme.text}>
                      {vendor.label}
                    </Text>
                    <Text fontSize={12} color={state === "active" ? theme.success : theme.quiet}>
                      {state}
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
                        placeholder={vendor.placeholder}
                        onTextChanged={(c) =>
                          setVendorDrafts((cur) => ({ ...cur, [vendor.id]: c.text }))
                        }
                        layout={{ minHeight: 22 }}
                      />
                    </View>
                    <Pressable
                      disabled={busy || draft.trim() === ""}
                      onPress={() => {
                        void runAction(`${vendor.label} saved.`, async () => {
                          setModels(await storeKey(origin, vendor.id, draft.trim()));
                          setVendorDrafts((cur) => ({ ...cur, [vendor.id]: "" }));
                        });
                      }}
                      layout={{ height: 38, paddingHorizontal: 12, justifyContent: "center" }}
                      style={{ background: theme.primaryBg, cornerRadius: 8 }}
                    >
                      <Text fontSize={12.5} fontWeight="semibold" color={theme.primaryInk}>
                        Save
                      </Text>
                    </Pressable>
                    {state === "active" && (
                      <Pressable
                        disabled={busy}
                        onPress={() => {
                          void runAction(`${vendor.label} removed.`, async () => {
                            setModels(await dropKey(origin, vendor.id));
                          });
                        }}
                        layout={{ height: 38, paddingHorizontal: 10, justifyContent: "center" }}
                        style={{ background: theme.dangerBg, cornerRadius: 8 }}
                      >
                        <Text fontSize={12.5} color={theme.danger}>
                          Drop
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          </View>

          <Hairline color={theme.line} />

          {prefs !== undefined && (
            <View layout={{ gap: 10 }}>
              <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
                Default models
              </Text>
              {(["captain", "thread", "subagent"] as const).map((role) => {
                const current = prefs[role];

                return (
                  <View
                    key={role}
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
                      <Text fontSize={14} fontWeight="medium" color={theme.text}>
                        {role.charAt(0).toUpperCase() + role.slice(1)}
                      </Text>
                      <Text fontSize={12} color={theme.quiet} numberOfLines={1}>
                        {current === undefined
                          ? "Inherit from parent"
                          : `${current.provider} · ${shortModelName(current.model)}${current.effort ? ` (${current.effort})` : ""}`}
                      </Text>
                    </View>
                    <View layout={{ flexDirection: "row", gap: 6 }}>
                      {role === "subagent" && current !== undefined && (
                        <Pressable
                          disabled={busy}
                          onPress={() => {
                            void runAction("Subagent set to inherit.", async () => {
                              setPrefs(
                                await savePreferences(origin, {
                                  captain: prefs.captain,
                                  thread: prefs.thread,
                                }),
                              );
                            });
                          }}
                          layout={{ height: 32, paddingHorizontal: 8, justifyContent: "center" }}
                          style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                        >
                          <Text fontSize={12} color={theme.muted}>
                            Inherit
                          </Text>
                        </Pressable>
                      )}
                      <Pressable
                        onPress={() => setPickerTarget(role)}
                        layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                        style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                      >
                        <Text fontSize={12.5} color={theme.link}>
                          Change
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}

              {pickerTarget !== undefined && (
                <ModelPickerSheet
                  status={models}
                  choice={prefs[pickerTarget] ?? fallbackChoice()}
                  onSelect={(next) => {
                    void handleSaveDefaultModel(pickerTarget, next);
                  }}
                  onClose={() => setPickerTarget(undefined)}
                  theme={theme}
                />
              )}
            </View>
          )}

          <Hairline color={theme.line} />

          <View layout={{ gap: 8 }}>
            <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
              {`Skills (${skills?.skills.length ?? 0} live)`}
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
                ref={skillRepoRef}
                defaultValue={skillRepo}
                placeholder="owner/repo"
                onTextChanged={(c) => setSkillRepo(c.text)}
                layout={{ minHeight: 22 }}
              />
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
                  ref={skillBranchRef}
                  defaultValue={skillBranch}
                  placeholder="Branch (main)"
                  onTextChanged={(c) => setSkillBranch(c.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
              <View
                layout={{ flex: 1, paddingHorizontal: 10, paddingVertical: 8 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  ref={skillFolderRef}
                  defaultValue={skillFolder}
                  placeholder="Folder (skills)"
                  onTextChanged={(c) => setSkillFolder(c.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
            </View>
            <Pressable
              disabled={busy || !skillRepo.trim().includes("/")}
              onPress={() => {
                void runAction("Skills synced.", async () => {
                  setSkills(
                    await syncSkills(origin, {
                      repo: skillRepo.trim(),
                      branch: skillBranch.trim() || "main",
                      folder: skillFolder.trim() || "skills",
                    }),
                  );
                });
              }}
              layout={{
                alignSelf: "flex-start",
                height: 36,
                paddingHorizontal: 14,
                justifyContent: "center",
              }}
              style={{ background: theme.primaryBg, cornerRadius: 8 }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.primaryInk}>
                Sync skills
              </Text>
            </Pressable>
          </View>

          <Hairline color={theme.line} />

          <View layout={{ gap: 8 }}>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
                Global instructions (AGENTS.md)
              </Text>
              <Text fontSize={11.5} color={instructionsOverLimit ? theme.danger : theme.quiet}>
                {`${Math.ceil(instructionBytes / 1024)} / 32 KiB`}
              </Text>
            </View>
            <View
              layout={{ paddingHorizontal: 12, paddingVertical: 10 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(instructionsOverLimit ? theme.danger : theme.lineStrong),
              }}
            >
              <TextInput
                ref={instructionsRef}
                multiline
                defaultValue={instructions}
                placeholder="Instructions sent to every session…"
                onTextChanged={(c) => setInstructions(c.text)}
                layout={{ minHeight: 96 }}
              />
            </View>
            <Pressable
              disabled={busy || instructionsOverLimit}
              onPress={() => {
                void runAction("Instructions saved.", async () => {
                  const res = await saveInstructions(origin, instructions);

                  setInstructions(res.text);
                  instructionsRef.current?.setText(res.text);
                });
              }}
              layout={{
                alignSelf: "flex-start",
                height: 36,
                paddingHorizontal: 14,
                justifyContent: "center",
              }}
              style={{
                background: instructionsOverLimit ? theme.surfaceAlt : theme.primaryBg,
                cornerRadius: 8,
              }}
            >
              <Text
                fontSize={13}
                fontWeight="semibold"
                color={instructionsOverLimit ? theme.quiet : theme.primaryInk}
              >
                Save instructions
              </Text>
            </Pressable>
          </View>

          <Hairline color={theme.line} />

          <View layout={{ gap: 8 }}>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
                {`Runners (${runners?.runners.length ?? 0})`}
              </Text>
              <Pressable
                disabled={busy}
                onPress={() => {
                  void runAction("Generated runner pairing code.", async () => {
                    setPairCode(await newRunnerCode(origin));
                  });
                }}
                layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
              >
                <Text fontSize={12} color={theme.link}>
                  + Pair runner
                </Text>
              </Pressable>
            </View>

            {pairCode !== undefined && (
              <Pressable
                onPress={() => {
                  writeClipboard(`raiden runner pair ${pairCode.code} --url ${origin.base}`);
                  setNotice("Copied pairing command.");
                }}
                layout={{ padding: 10, gap: 4 }}
                style={{
                  background: theme.surfaceAlt,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.accent),
                }}
              >
                <Text fontSize={12.5} fontWeight="semibold" color={theme.accent}>
                  {`Code: ${pairCode.code} (tap to copy command)`}
                </Text>
                <Text fontSize={11.5} color={theme.muted}>
                  {`raiden runner pair ${pairCode.code} --url ${origin.base}`}
                </Text>
              </Pressable>
            )}

            {runners?.runners.map((r) => (
              <View
                key={r.name}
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
                <View layout={{ gap: 2 }}>
                  <Text fontSize={14} fontWeight="medium" color={theme.text}>
                    {r.name}
                  </Text>
                  <Text fontSize={12} color={r.online ? theme.success : theme.quiet}>
                    {r.online ? "Online" : "Offline"}
                  </Text>
                </View>
                <Pressable
                  disabled={busy}
                  onPress={() => {
                    void runAction(`Revoked ${r.name}.`, async () => {
                      await revokeRunner(origin, r.name);
                      setRunners(await listRunners(origin));
                    });
                  }}
                  layout={{ height: 32, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{ background: theme.dangerBg, cornerRadius: 7 }}
                >
                  <Text fontSize={12} color={theme.danger}>
                    Revoke
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>

          <Hairline color={theme.line} />

          <View layout={{ gap: 10 }}>
            <Text fontSize={13} fontWeight="semibold" color={theme.quiet}>
              {`MCP servers (${mcp?.servers.length ?? 0})`}
            </Text>

            {mcp?.servers.map((srv) => (
              <View
                key={srv.name}
                layout={{ padding: 12, gap: 6 }}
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
                  }}
                >
                  <Text fontSize={14} fontWeight="semibold" color={theme.text}>
                    {srv.name}
                  </Text>
                  <Text fontSize={12} color={theme.quiet}>
                    {`${srv.tools.length} tools`}
                  </Text>
                </View>
                <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                  {srv.url}
                </Text>
                {srv.error !== null && (
                  <Text fontSize={12} color={theme.danger}>
                    {srv.error}
                  </Text>
                )}
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      void runAction(`Synced ${srv.name}.`, async () => {
                        setMcp(await syncMcpServer(origin, srv.name));
                      });
                    }}
                    layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                    style={{ background: theme.surfaceAlt, cornerRadius: 7 }}
                  >
                    <Text fontSize={12} color={theme.text}>
                      Refresh
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      void runAction(`Removed ${srv.name}.`, async () => {
                        setMcp(await removeMcpServer(origin, srv.name));
                      });
                    }}
                    layout={{ height: 30, paddingHorizontal: 10, justifyContent: "center" }}
                    style={{ background: theme.dangerBg, cornerRadius: 7 }}
                  >
                    <Text fontSize={12} color={theme.danger}>
                      Remove
                    </Text>
                  </Pressable>
                </View>
              </View>
            ))}

            <View layout={{ gap: 6 }}>
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  placeholder="Server name (lowercase)"
                  onTextChanged={(c) => setMcpName(c.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  placeholder="https://mcp.example.com"
                  onTextChanged={(c) => setMcpUrl(c.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 8,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  placeholder="Optional bearer token"
                  onTextChanged={(c) => setMcpToken(c.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
              <Pressable
                disabled={busy || mcpName.trim() === "" || mcpUrl.trim() === ""}
                onPress={() => {
                  void runAction("MCP server added.", async () => {
                    const token = mcpToken.trim();

                    const payload =
                      token === ""
                        ? { name: mcpName.trim(), url: mcpUrl.trim() }
                        : { name: mcpName.trim(), url: mcpUrl.trim(), token };

                    setMcp(await addMcpServer(origin, payload));
                    setMcpName("");
                    setMcpUrl("");
                    setMcpToken("");
                  });
                }}
                layout={{
                  alignSelf: "flex-start",
                  height: 36,
                  paddingHorizontal: 14,
                  justifyContent: "center",
                }}
                style={{ background: theme.primaryBg, cornerRadius: 8 }}
              >
                <Text fontSize={13} fontWeight="semibold" color={theme.primaryInk}>
                  Add MCP server
                </Text>
              </Pressable>
            </View>
          </View>

          <Hairline color={theme.line} />

          <View layout={{ gap: 8 }}>
            <Text fontSize={12.5} color={theme.quiet}>
              {`Connected to ${origin.base}`}
            </Text>
            <Pressable
              onPress={onSignOut}
              layout={{ height: 42, justifyContent: "center", alignItems: "center" }}
              style={{ background: theme.dangerBg, cornerRadius: 9 }}
            >
              <Text fontSize={14} fontWeight="medium" color={theme.danger}>
                Sign out
              </Text>
            </Pressable>
          </View>
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
