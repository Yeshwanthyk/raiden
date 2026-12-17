import { Link, useNavigate } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent, PointerEvent } from "react";
import { createSession, upload } from "../protocol/client.ts";
import { parseGithubLink, Repo } from "../protocol/repo.ts";
import type { Row } from "../protocol/home.ts";
import { captainName, captainSubtitle, crewOf, displayName } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { unlocked } from "../providers/contract.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { Ui } from "../session/state.ts";
import { CaptainAvatar } from "./captain.tsx";
import { Waiting } from "./desk.tsx";
import { Amber, Icon } from "./icon.tsx";
import { ago, markOf, SidebarButton, StatusMark, useNow } from "./layout.tsx";
import { ModelMenu } from "./model-picker.tsx";
import { fromLink, RepoPicker } from "./repo-picker.tsx";
import { PAGE, useSessions } from "./sessions.tsx";
import { Reveal } from "./motion.tsx";
import { FIRST_DEFAULTS, startingModel, useDefaults, useModels, useRunners } from "./settings.tsx";
import { Strip, useAttachments, useComposerSize } from "./tiles.tsx";
import type { Picked } from "./tiles.tsx";

const repoOf = Schema.decodeUnknownOption(Repo);

const LAST_REPO_KEY = "raiden:repo";

const readLastRepo = () => {
  try {
    return localStorage.getItem(LAST_REPO_KEY) ?? "";
  } catch {
    return "";
  }
};

const rememberRepo = (repo: string) => {
  try {
    localStorage.setItem(LAST_REPO_KEY, repo);
  } catch {
    return;
  }
};

const pickupLinks = (from: Element) => [
  ...(from.closest(".new-session-inner")?.querySelectorAll<HTMLElement>(".pickup-link") ?? []),
];

const pickupKeys = (event: KeyboardEvent<HTMLElement>) => {
  const links = pickupLinks(event.currentTarget);

  const index = links.findIndex((link) => link.matches(":focus"));

  if (index < 0) {
    return;
  }

  const jump = /^[1-9]$/u.test(event.key) ? Number(event.key) - 1 : undefined;

  if (jump !== undefined) {
    links[jump]?.click();
  } else if (event.key === "ArrowDown") {
    links[index + 1]?.focus();
  } else if (event.key === "ArrowUp") {
    if (index === 0) {
      event.currentTarget
        .closest(".new-session-inner")
        ?.querySelector<HTMLTextAreaElement>("textarea")
        ?.focus();
    } else {
      links[index - 1]?.focus();
    }
  } else {
    return;
  }

  event.preventDefault();
};

const PickUp = ({ items, rows, now }: { items: ReadonlyArray<Row>; rows: Rows; now: number }) => {
  const [glow, setGlow] = useState<{
    readonly y: number;
    readonly height: number;
    readonly shown: boolean;
    readonly jump: boolean;
  }>();

  const under = (event: PointerEvent<HTMLLIElement>) => {
    if (event.pointerType !== "mouse") {
      return;
    }

    const row = event.currentTarget;

    setGlow((current) => ({
      y: row.offsetTop,
      height: row.offsetHeight,
      shown: true,
      jump: current?.shown !== true,
    }));
  };

  return (
    <section className="pickup" aria-labelledby="pickup-label">
      <h2 id="pickup-label">Pick up where you left off</h2>
      <ul
        onKeyDown={pickupKeys}
        onPointerLeave={() =>
          setGlow((current) =>
            current === undefined ? undefined : { ...current, shown: false, jump: false },
          )
        }
      >
        {glow === undefined ? null : (
          <li
            className="pickup-glow"
            aria-hidden="true"
            data-shown={glow.shown || undefined}
            data-jump={glow.jump || undefined}
            style={{ height: glow.height, transform: `translateY(${glow.y}px)` }}
          />
        )}
        {items.map((row, index) => {
          const mark = markOf(row, false, now);

          const repo = row.repo?.split("/").at(-1) ?? "No project";

          return (
            <li key={row.id} className="pickup-row" onPointerEnter={under}>
              <Link
                to="/s/$sessionId"
                params={{ sessionId: row.id }}
                className="pickup-link pressable"
              >
                <StatusMark mark={mark} />
                <span className="pickup-title">
                  {row.kind === "captain" ? (
                    <>
                      <CaptainAvatar id={row.id} avatar={row.avatar} size={32} />
                      <span className="captain-text">
                        <span className="pickup-name">{displayName(row)}</span>
                        <span className="captain-sub">
                          {captainSubtitle(row, crewOf(rows, row.id))}
                        </span>
                      </span>
                    </>
                  ) : (
                    <span className="pickup-name">{displayName(row)}</span>
                  )}
                </span>
                <span className="pickup-meta">
                  <span>
                    {repo} · {ago(row.updated, now)}
                  </span>
                </span>
                <span className="pickup-go" aria-hidden="true">
                  <kbd>{index + 1}</kbd>
                  <Icon name="arrowRight" size={13} />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

type Attempt = {
  readonly id: string;
  readonly key: string;
  readonly repo: Row["repo"];
  readonly text: string;
  readonly kind: "session" | "captain";
  readonly title: string | undefined;
  readonly runner: string | null;
  readonly model: ModelChoice;
  readonly files: ReadonlyArray<string>;
  readonly selection: string;
};

export const NewSession = ({
  preset,
  prompt,
  startingKind,
  onKind,
}: {
  preset: string | undefined;
  prompt?: string | undefined;
  startingKind?: Attempt["kind"];
  onKind?: (kind: Attempt["kind"]) => void;
}) => {
  const navigate = useNavigate();

  const { rows, projects, loaded } = useSessions();

  const now = useNow();

  const [repo, setRepo] = useState(() => preset ?? readLastRepo());

  const [localKind, setLocalKind] = useState<Attempt["kind"]>("session");

  const kind = startingKind ?? localKind;

  const setKind = onKind ?? setLocalKind;

  const [name, setName] = useState("");

  const { defaults, error: defaultsError } = useDefaults();

  const { status: models, error: modelsError } = useModels(true);

  const [picked, setPicked] = useState<ModelChoice>();

  const known =
    (defaults !== undefined || defaultsError !== undefined) &&
    (models !== undefined || modelsError !== undefined);

  const model: ModelChoice =
    picked ??
    startingModel((defaults ?? FIRST_DEFAULTS)[kind === "captain" ? "captain" : "thread"], models);

  const modelReady = picked !== undefined || known;

  const { runners } = useRunners();

  const [machine, setMachine] = useState("");

  const runner =
    repo.trim() !== "" && runners?.some((each) => each.name === machine) === true ? machine : null;

  const [written, setWritten] = useState<string>();

  const draft = written ?? prompt ?? "";
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useComposerSize(inputRef, draft);

  const [filled, setFilled] = useState("");

  const [note, setNote] = useState<string>();

  const [sending, setSending] = useState(false);

  const [typing, setTyping] = useState(false);

  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const fieldRef = useRef<HTMLDivElement>(null);

  const failed = useRef<Attempt>(undefined);
  const [session] = useState(() => crypto.randomUUID());

  const attachments = useAttachments({ ...PAGE, session });

  const locked = models !== undefined && !unlocked(models, model.provider);
  const sendable = !locked && draft.trim() !== "" && attachments.ready && modelReady && !sending;

  const attach = (picked: ReadonlyArray<Picked>) => {
    if (!sending) {
      setNote(attachments.add(picked));
    }
  };

  useEffect(() => () => clearTimeout(typingTimer.current), []);

  const recent = useMemo(() => {
    const active: Array<Row> = [];

    for (const row of rows.values()) {
      if (
        !Ui.guards.deleted(row.ui) &&
        row.settled !== true &&
        (row.parent === undefined || row.parent === null)
      ) {
        active.push(row);
      }
    }

    return active.toSorted((a, b) => b.updated - a.updated).slice(0, 6);
  }, [rows]);

  const drift = (event: PointerEvent<HTMLDivElement>) => {
    const field = fieldRef.current;

    if (field === null || event.pointerType !== "mouse") {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();

    const dx = ((event.clientX - rect.left) / rect.width - 0.5) * 14;

    const dy = ((event.clientY - rect.top) / rect.height - 0.5) * 10;

    field.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
  };

  const typed = (next: string) => {
    setWritten(next);
    setTyping(true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), 600);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const picked = Array.from(event.clipboardData.files);

    if (picked.length > 0) {
      event.preventDefault();
      attach(picked.map((file) => ({ blob: file, name: file.name || "Pasted image" })));

      return;
    }

    const pasted = event.clipboardData.getData("text");

    const parsed = parseGithubLink(pasted);

    if (parsed === undefined || draft.trim() !== "") {
      return;
    }

    event.preventDefault();
    setRepo(parsed.repo);
    setFilled(parsed.repo);

    if (parsed.prompt !== "") {
      typed(parsed.prompt);
    }
  };

  const send = async () => {
    const text = draft.trim();

    const target =
      repo.trim() === "" && prompt === undefined ? Option.some(null) : repoOf(repo.trim());

    if (!sendable) {
      return;
    }

    if (Option.isNone(target)) {
      setNote(
        prompt === undefined
          ? "Enter a repository as owner/name or choose No project."
          : "Enter a repository as owner/name.",
      );

      return;
    }

    const last = failed.current;

    const title = kind === "captain" && name.trim() !== "" ? name.trim() : undefined;

    const selection = attachments.files.join(",");

    const retry =
      last !== undefined &&
      last.text === text &&
      last.repo === target.value &&
      last.kind === kind &&
      last.title === title &&
      last.runner === runner &&
      last.model.provider === model.provider &&
      last.model.model === model.model &&
      last.model.effort === model.effort &&
      last.selection === selection
        ? last
        : undefined;

    setNote(undefined);
    setSending(true);

    try {
      const id = last === undefined ? session : crypto.randomUUID();

      const attempt: Attempt = retry ?? {
        id,
        key: crypto.randomUUID(),
        repo: target.value,
        text,
        kind,
        title,
        runner,
        model,
        selection,
        files:
          id === session
            ? attachments.files
            : await Promise.all(
                attachments.held.flatMap(({ blob, name }) =>
                  blob === undefined
                    ? []
                    : [(async () => (await upload({ ...PAGE, session: id }, blob, name)).file)()],
                ),
              ),
      };

      failed.current = attempt;

      await createSession(
        PAGE,
        {
          id: attempt.id,
          repo: attempt.repo,
          text: attempt.text,
          kind: attempt.kind,
          runner: attempt.runner,
          title: attempt.title,
          model: attempt.model,
          files: attempt.files,
        },
        attempt.key,
      );
      rememberRepo(attempt.repo ?? "");
      failed.current = undefined;
      await navigate({ to: "/s/$sessionId", params: { sessionId: attempt.id } });
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "ArrowDown" && draft === "") {
      const first = pickupLinks(event.currentTarget)[0];

      if (first !== undefined) {
        event.preventDefault();
        first.focus();
      }

      return;
    }

    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const problem = note ?? attachments.failure;

  const suggested = captainName(repo.trim() || null);

  return (
    <div className="page">
      <header className="header bare">
        <SidebarButton />
        <Link to="/" className="back icon-button pressable mobile-only" aria-label="Sessions">
          <Icon name="chevronLeft" />
        </Link>
        <div className="header-title mobile-only-block">
          <h1>New session</h1>
        </div>
      </header>
      <main className="new-session" data-scroll onPointerMove={drift}>
        <div
          ref={fieldRef}
          className="new-session-field"
          data-typing={typing || undefined}
          aria-hidden="true"
        />
        <div className="new-session-inner">
          <h1 className="sr-only">New session</h1>
          <div className="composer-tray">
            <Amber pose={typing || sending ? "working" : "idle"} />
            <form
              className="composer"
              data-card="true"
              data-open="true"
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes("Files")) {
                  event.preventDefault();
                }
              }}
              onDrop={(event) => {
                const dropped = Array.from(event.dataTransfer.files);

                if (dropped.length > 0) {
                  event.preventDefault();
                  attach(dropped.map((file) => ({ blob: file, name: file.name })));
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <Reveal open={kind === "captain"}>
                <label className="captain-field">
                  <span className="captain-field-mark">
                    <Icon name="helm" size={16} />
                  </span>
                  <input
                    aria-label="Captain name"
                    placeholder={suggested}
                    maxLength={80}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <span className="captain-field-hint">Optional</span>
                </label>
              </Reveal>
              <Strip
                held={attachments.held}
                onRemove={(id) => {
                  if (!sending) {
                    attachments.remove(id);
                  }
                }}
              />
              <textarea
                ref={inputRef}
                aria-label="First message"
                placeholder={
                  kind === "captain"
                    ? "What should this Captain run for you?"
                    : "Ask raiden to build, fix or explain… or paste a GitHub link"
                }
                rows={2}
                autoFocus
                value={draft}
                onFocus={(event) => {
                  if (event.currentTarget.value === prompt) {
                    event.currentTarget.setSelectionRange(prompt.length, prompt.length);
                  }
                }}
                onChange={(event) => typed(event.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
              />
              <div className="composer-bar">
                <RepoPicker
                  value={repo}
                  known={projects}
                  optional={prompt === undefined}
                  onChange={(next) => {
                    setRepo(fromLink(next));
                    setFilled("");
                  }}
                />
                <label
                  className="composer-tool icon-button pressable"
                  aria-label="Attach"
                  title="Attach image or video"
                >
                  <Icon name="paperclip" size={18} />
                  <input
                    type="file"
                    accept="image/*,video/*"
                    multiple
                    hidden
                    disabled={sending}
                    onChange={(event) => {
                      attach(
                        Array.from(event.target.files ?? [], (file) => ({
                          blob: file,
                          name: file.name,
                        })),
                      );
                      event.target.value = "";
                    }}
                  />
                </label>
                <div className="segmented" role="radiogroup" aria-label="Thread mode">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={kind === "session"}
                    className="segmented-option pressable"
                    onClick={() => setKind("session")}
                  >
                    Thread
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={kind === "captain"}
                    className="segmented-option pressable"
                    onClick={() => setKind("captain")}
                  >
                    Captain
                  </button>
                </div>
                {repo.trim() === "" || runners === undefined || runners.length === 0 ? null : (
                  <label className="runner-picker" data-runner={runner ?? "cloud"}>
                    <Icon name="terminal" size={13} />
                    <select
                      aria-label="Run on"
                      value={runner ?? ""}
                      onChange={(event) => setMachine(event.target.value)}
                    >
                      <option value="">Cloud</option>
                      {runners.map((each) => (
                        <option key={each.name} value={each.name}>
                          {each.name}
                          {each.online ? "" : " (offline)"}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="composer-spacer" />
                <ModelMenu value={model} saving={!modelReady} onChoose={setPicked} />
                <button
                  className="send-button pressable"
                  type="submit"
                  disabled={!sendable}
                  aria-label="Start session"
                >
                  <Icon name="arrowUp" size={15} />
                </button>
              </div>
            </form>
          </div>
          {locked ? (
            <p className="composer-note">
              <Link to="/settings">Connect a model in Settings to start.</Link>
            </p>
          ) : null}
          {filled !== "" ? (
            <p className="composer-note">
              <Icon name="check" size={13} />
              <span>Repository set to {filled} from the link</span>
            </p>
          ) : null}
          {problem === undefined ? null : (
            <p className="composer-note" data-tone="error" role="alert">
              <Icon name="alert" size={13} />
              <span>{problem}</span>
            </p>
          )}
          <Waiting rows={rows} now={now} />
          {recent.length > 0 ? <PickUp items={recent} rows={rows} now={now} /> : null}
          {loaded && recent.length === 0 ? (
            <section className="first-run" aria-label="Getting started">
              <Link to="/settings" className="first-run-row pressable">
                <span className="first-run-tile">
                  <Icon name="settings" size={15} />
                </span>
                <span className="first-run-text">
                  <span className="first-run-label">Configure models and skills</span>
                  <span className="first-run-sub">
                    {models?.local
                      ? "Run locally with Ollama or connect Amazon Bedrock, ChatGPT, Anthropic or OpenCode Go."
                      : "Workers AI is ready now. Add Amazon Bedrock, ChatGPT, Claude, Anthropic or OpenCode Go in Settings."}
                  </span>
                </span>
                <Icon name="chevronRight" size={14} className="first-run-chevron" />
              </Link>
            </section>
          ) : null}
        </div>
      </main>
    </div>
  );
};
