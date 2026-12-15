import { Schema } from "effect";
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
import { parseGithubLink, Repo } from "../../../src/protocol/repo.ts";
import type { Preferences } from "../../../src/protocol/home.ts";
import type { ModelChoice } from "../../../src/providers/contract.ts";
import { nameOf } from "../../../src/providers/contract.ts";
import type { RunnerList } from "../../../src/runner/contract.ts";
import {
  createSession,
  listRepos,
  listRunners,
  readPreferences,
  uploadBytes,
} from "../../../src/protocol/client.ts";
import {
  base64ToBytes,
  errorMessage,
  isUnauthorized,
  nextIdempotencyKey,
  pickAttachment,
  reportFailure,
} from "../auth.ts";
import {
  fallbackChoice,
  ModelPickerSheet,
  shortModelName,
  useModelsStatus,
} from "../components/ModelPicker.tsx";
import { useAppSessions } from "../live.ts";
import { CreateAttempt } from "../retry.ts";
import { hairlineRing, Pressable, SegmentedControl, useTheme } from "../theme.tsx";

type PendingFile = {
  readonly localId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
};

export const NewSessionScreen = ({
  initialRepo,
  initialKind = "session",
  initialPrompt = "",
  parentId,
  onCreated,
  onOpenSettings,
  onCancel,
}: {
  initialRepo?: string;
  initialKind?: "session" | "captain";
  initialPrompt?: string;
  parentId?: string;
  onCreated: (sessionId: string, repo: string, kind: "session" | "captain") => void;
  onOpenSettings: () => void;
  onCancel: () => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const { origin, projects, onUnauthorized } = useAppSessions();
  const models = useModelsStatus(origin, onUnauthorized);

  const [repos, setRepos] = useState<ReadonlyArray<string>>(projects);
  const [reposMissingAuth, setReposMissingAuth] = useState(false);
  const [repo, setRepo] = useState(initialRepo ?? projects[0] ?? "");
  const [kind, setKind] = useState<"session" | "captain">(initialKind);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState(initialPrompt);
  const [runners, setRunners] = useState<(typeof RunnerList.Type)["runners"]>([]);
  const [runner, setRunner] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<typeof Preferences.Type>();
  const [choice, setChoice] = useState<ModelChoice>(fallbackChoice);
  const [modelTouched, setModelTouched] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [files, setFiles] = useState<ReadonlyArray<PendingFile>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const repoRef = useRef<TextInputRef>(null);
  const promptRef = useRef<TextInputRef>(null);
  const attemptRef = useRef<CreateAttempt>(new CreateAttempt(nextIdempotencyKey));
  const initialRepoRef = useRef(repo);

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const [page, loadedPrefs, runnerList] = await Promise.all([
          listRepos(origin, 1).catch(() => undefined),
          readPreferences(origin).catch(() => undefined),
          listRunners(origin).catch(() => undefined),
        ]);

        if (!active) {
          return;
        }

        if (page === undefined) {
          setReposMissingAuth(true);
        } else {
          const merged = [...new Set([...projects, ...page.repos])];

          setRepos(merged);

          if (initialRepoRef.current === "" && merged[0] !== undefined) {
            initialRepoRef.current = merged[0];
            setRepo(merged[0]);
            repoRef.current?.setText(merged[0]);
          }
        }

        if (loadedPrefs !== undefined) {
          setPrefs(loadedPrefs);
          setChoice(initialKind === "captain" ? loadedPrefs.captain : loadedPrefs.thread);
        }

        if (runnerList !== undefined) {
          setRunners(runnerList.runners);
        }
      } catch (error) {
        if (active && isUnauthorized(error)) {
          onUnauthorized();
        }
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [origin, projects, initialKind, onUnauthorized]);

  const handleKindChange = (nextKind: "session" | "captain") => {
    setKind(nextKind);

    if (!modelTouched && prefs !== undefined) {
      setChoice(nextKind === "captain" ? prefs.captain : prefs.thread);
    }
  };

  const handleRepoText = (text: string) => {
    const parsed = parseGithubLink(text);

    if (parsed !== undefined) {
      setRepo(parsed.repo);
      repoRef.current?.setText(parsed.repo);

      if (parsed.prompt !== "" && prompt.trim() === "") {
        setPrompt(parsed.prompt);
        promptRef.current?.setText(parsed.prompt);
      }

      return;
    }

    setRepo(text);
  };

  const handleAttach = async () => {
    if (files.length >= 4 || busy) {
      return;
    }

    try {
      const picked = await pickAttachment();

      if (!picked.ok || picked.base64 === "") {
        return;
      }

      const bytes = base64ToBytes(picked.base64);

      setFiles((current) => [
        ...current,
        {
          localId: nextIdempotencyKey("f"),
          name: picked.name || "attachment",
          mimeType: picked.mimeType || "application/octet-stream",
          bytes,
        },
      ]);
    } catch (error) {
      setError(errorMessage(error));
    }
  };

  const cleanRepo = repo.trim();
  const cleanPrompt = prompt.trim();
  const canStart = !busy && Schema.is(Repo)(cleanRepo) && cleanPrompt !== "";

  const handleCreate = async () => {
    if (!canStart) {
      return;
    }

    void Keyboard.dismiss();
    setBusy(true);
    setError(undefined);

    const fingerprint = JSON.stringify({
      repo: cleanRepo,
      text: cleanPrompt,
      kind,
      title: kind === "captain" ? title.trim() : "",
      parent: parentId ?? null,
      model: choice,
      runner,
      files: files.map((file) => `${file.localId}:${file.name}:${file.bytes.byteLength}`),
    });

    const draft = attemptRef.current.attemptFor(fingerprint);

    try {
      const uploadedIds: Array<string> = [];

      for (const file of files) {
        const result = await uploadBytes(
          { ...origin, session: draft.id },
          file.bytes,
          file.mimeType,
          file.name,
        );

        uploadedIds.push(result.file);
      }

      const created = await createSession(
        origin,
        {
          id: draft.id,
          repo: cleanRepo,
          text: cleanPrompt,
          files: uploadedIds.length > 0 ? uploadedIds : undefined,
          kind,
          title: kind === "captain" && title.trim() !== "" ? title.trim() : undefined,
          parent: parentId ?? undefined,
          model: choice,
          runner,
        },
        draft.key,
      );

      attemptRef.current.clear();
      onCreated(created.id, cleanRepo, kind);
    } catch (error) {
      reportFailure(error, onUnauthorized, setError);
    } finally {
      setBusy(false);
    }
  };

  const suggestedRepos = useMemo(() => {
    const q = cleanRepo.toLowerCase();

    return repos
      .filter((item) => item !== cleanRepo && (q === "" || item.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [repos, cleanRepo]);

  return (
    <View layout={{ flex: 1, paddingTop: insets.top }} style={{ background: theme.bg }}>
      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingTop: 8,
            paddingBottom: Math.max(insets.bottom, keyboard) + 28,
            paddingHorizontal: 16,
            gap: 16,
          }}
        >
          <View
            layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
          >
            <Pressable
              onPress={() => {
                void Keyboard.dismiss();
                onCancel();
              }}
              layout={{ height: 44, justifyContent: "center", paddingRight: 16 }}
            >
              <Text fontSize={15} color={theme.muted}>
                Cancel
              </Text>
            </Pressable>
            <Text fontSize={16} fontWeight="semibold" color={theme.text}>
              {kind === "captain" ? "New Captain" : "New Thread"}
            </Text>
            <View layout={{ width: 52 }} />
          </View>

          {reposMissingAuth && (
            <Pressable
              onPress={onOpenSettings}
              layout={{ padding: 12, gap: 4 }}
              style={{
                background: theme.warningBg,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.warning),
              }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.warning}>
                Connect GitHub in Settings
              </Text>
              <Text fontSize={12.5} color={theme.text}>
                Add a GitHub token to list repositories and push branches.
              </Text>
            </Pressable>
          )}

          {parentId === undefined && (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12.5} fontWeight="medium" color={theme.quiet}>
                Type
              </Text>
              <SegmentedControl
                options={[
                  { value: "session", label: "Thread" },
                  { value: "captain", label: "Captain" },
                ]}
                value={kind}
                onChange={handleKindChange}
                theme={theme}
              />
            </View>
          )}

          {kind === "captain" && (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12.5} fontWeight="medium" color={theme.quiet}>
                Captain name (optional)
              </Text>
              <View
                layout={{ paddingHorizontal: 14, paddingVertical: 11 }}
                style={{
                  background: theme.surface,
                  cornerRadius: 10,
                  boxShadow: hairlineRing(theme.lineStrong),
                }}
              >
                <TextInput
                  placeholder="Derived from repo if left blank"
                  onTextChanged={(change) => setTitle(change.text)}
                  layout={{ minHeight: 22 }}
                />
              </View>
            </View>
          )}

          <View layout={{ gap: 8 }}>
            <Text fontSize={12.5} fontWeight="medium" color={theme.quiet}>
              Repository (or paste GitHub issue/PR URL)
            </Text>
            <View
              layout={{ paddingHorizontal: 14, paddingVertical: 11 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <TextInput
                ref={repoRef}
                defaultValue={repo}
                placeholder="owner/repo or https://github.com/…"
                onTextChanged={(change) => handleRepoText(change.text)}
                layout={{ minHeight: 24 }}
              />
            </View>

            {suggestedRepos.length > 0 && (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {suggestedRepos.map((item) => (
                  <Pressable
                    key={item}
                    onPress={() => {
                      setRepo(item);
                      repoRef.current?.setText(item);
                    }}
                    layout={{ minHeight: 34, paddingHorizontal: 10, justifyContent: "center" }}
                    style={{
                      background: theme.surfaceAlt,
                      cornerRadius: 6,
                      boxShadow: hairlineRing(theme.line),
                    }}
                  >
                    <Text fontSize={12.5} color={theme.muted}>
                      {item}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12.5} fontWeight="medium" color={theme.quiet}>
              Prompt
            </Text>
            <View
              layout={{ paddingHorizontal: 14, paddingVertical: 12 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <TextInput
                ref={promptRef}
                multiline
                defaultValue={initialPrompt}
                placeholder="Describe the task…"
                onTextChanged={(change) => setPrompt(change.text)}
                layout={{ minHeight: 112 }}
              />
            </View>
          </View>

          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <Pressable
              onPress={() => setPickerOpen((open) => !open)}
              layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
              style={{
                background: theme.surface,
                cornerRadius: 8,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <Text fontSize={12.5} color={theme.text}>
                {`${nameOf(choice.provider)} · ${shortModelName(choice.model)}${choice.effort ? ` (${choice.effort})` : ""}`}
              </Text>
            </Pressable>

            <Pressable
              disabled={files.length >= 4 || busy}
              onPress={() => {
                void handleAttach();
              }}
              layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
              style={{
                background: theme.surface,
                cornerRadius: 8,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <Text fontSize={12.5} color={files.length >= 4 ? theme.quiet : theme.muted}>
                {`+ Attach (${files.length}/4)`}
              </Text>
            </Pressable>
          </View>

          {pickerOpen && (
            <ModelPickerSheet
              status={models}
              choice={choice}
              onSelect={(next) => {
                setModelTouched(true);
                setChoice(next);
              }}
              onOpenSettings={onOpenSettings}
              onClose={() => setPickerOpen(false)}
              theme={theme}
            />
          )}

          {files.length > 0 && (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {files.map((file) => (
                <Pressable
                  key={file.localId}
                  onPress={() =>
                    setFiles((current) => current.filter((item) => item.localId !== file.localId))
                  }
                  layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                  style={{
                    background: theme.surfaceAlt,
                    cornerRadius: 8,
                    boxShadow: hairlineRing(theme.line),
                  }}
                >
                  <Text fontSize={12} color={theme.text}>
                    {`${file.name} ×`}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {runners.length > 0 && (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12.5} fontWeight="medium" color={theme.quiet}>
                Execution environment
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Pressable
                  onPress={() => setRunner(null)}
                  layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
                  style={{
                    background: runner === null ? theme.accentBg : theme.surfaceAlt,
                    cornerRadius: 8,
                    boxShadow: hairlineRing(runner === null ? theme.accent : theme.line),
                  }}
                >
                  <Text fontSize={12.5} color={runner === null ? theme.accent : theme.muted}>
                    Cloud sandbox
                  </Text>
                </Pressable>
                {runners.map((item) => {
                  const selected = runner === item.name;

                  return (
                    <Pressable
                      key={item.name}
                      onPress={() => setRunner(item.name)}
                      layout={{ height: 34, paddingHorizontal: 10, justifyContent: "center" }}
                      style={{
                        background: selected ? theme.accentBg : theme.surfaceAlt,
                        cornerRadius: 8,
                        boxShadow: hairlineRing(selected ? theme.accent : theme.line),
                      }}
                    >
                      <Text fontSize={12.5} color={selected ? theme.accent : theme.muted}>
                        {`${item.name}${item.online ? " · online" : " · offline"}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}

          {error !== undefined && (
            <View layout={{ padding: 12 }} style={{ background: theme.dangerBg, cornerRadius: 10 }}>
              <Text fontSize={13.5} lineHeight={20} color={theme.danger}>
                {error}
              </Text>
            </View>
          )}

          <Pressable
            disabled={!canStart}
            onPress={() => {
              void handleCreate();
            }}
            layout={{ height: 48, justifyContent: "center", alignItems: "center" }}
            style={{
              background: canStart ? theme.primaryBg : theme.surfaceAlt,
              cornerRadius: 10,
            }}
          >
            <Text
              fontSize={15}
              fontWeight="semibold"
              color={canStart ? theme.primaryInk : theme.quiet}
            >
              {busy ? "Creating…" : `Start ${kind === "captain" ? "Captain" : "Thread"}`}
            </Text>
          </Pressable>
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
