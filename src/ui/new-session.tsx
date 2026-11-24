import { Link, useNavigate } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent, PointerEvent } from "react";
import { createSession } from "../protocol/client.ts";
import { Repo } from "../protocol/home.ts";
import type { Row } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import { Icon } from "./icon.tsx";
import { ago, markOf, SidebarButton, StatusMark, useNow } from "./layout.tsx";
import { fromLink, RepoPicker } from "./repo-picker.tsx";
import { PAGE, useSessions } from "./sessions.tsx";
import { useRunners } from "./settings.tsx";

const repoOf = Schema.decodeUnknownOption(Repo);

const LAST_REPO_KEY = "raiden:repo";

const GITHUB_ITEM =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/(issues|pull)\/(\d+))?(?:[/?#]\S*)?$/u;

const parseLink = (text: string) => {
  const url = text.trim();

  const match = GITHUB_ITEM.exec(url);

  if (match === null) {
    return undefined;
  }

  const [, repo, kind, number] = match;

  if (repo === undefined) {
    return undefined;
  }

  if (kind === "issues") {
    return {
      repo,
      prompt: `Fix issue #${number}: ${url}\n\nRead it, make the change and prepare a pull request.`,
    };
  }

  if (kind === "pull") {
    return {
      repo,
      prompt: `Review pull request #${number}: ${url}\n\nRead the diff and list what's wrong, most serious first.`,
    };
  }

  return { repo, prompt: "" };
};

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

const PickUp = ({ items, now }: { items: ReadonlyArray<Row>; now: number }) => {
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

          const repo = row.repo.split("/").at(-1) ?? row.repo;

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
                    <Icon name="bolt" size={12} className="captain-icon" />
                  ) : null}
                  {row.title ?? firstLine(row.prompt)}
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
  readonly repo: string;
  readonly text: string;
  readonly runner: string | null;
};

export const NewSession = ({ preset }: { preset: string | undefined }) => {
  const navigate = useNavigate();

  const { rows, projects, loaded } = useSessions();

  const now = useNow();

  const [repo, setRepo] = useState(() => preset ?? readLastRepo());

  const [kind, setKind] = useState<"session" | "captain">("session");

  const { runners } = useRunners();

  const [machine, setMachine] = useState("");

  const runner = runners?.some((each) => each.name === machine) === true ? machine : null;

  const [draft, setDraft] = useState("");

  const [filled, setFilled] = useState("");

  const [note, setNote] = useState<string>();

  const [sending, setSending] = useState(false);

  const [typing, setTyping] = useState(false);

  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const fieldRef = useRef<HTMLDivElement>(null);

  const failed = useRef<Attempt>(undefined);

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
    setDraft(next);
    setTyping(true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), 600);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = event.clipboardData.getData("text");

    const parsed = parseLink(pasted);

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

    const target = repoOf(repo.trim());

    if (text === "" || sending) {
      return;
    }

    if (Option.isNone(target)) {
      setNote("Pick a repository as owner/name.");

      return;
    }

    const last = failed.current;

    const attempt =
      last !== undefined &&
      last.text === text &&
      last.repo === target.value &&
      last.runner === runner
        ? last
        : { id: crypto.randomUUID(), key: crypto.randomUUID(), repo: target.value, text, runner };

    setNote(undefined);
    setSending(true);

    try {
      await createSession(
        PAGE,
        {
          id: attempt.id,
          repo: attempt.repo,
          text: attempt.text,
          kind,
          runner: attempt.runner,
        },
        attempt.key,
      );
      rememberRepo(attempt.repo);
      failed.current = undefined;
      await navigate({ to: "/s/$sessionId", params: { sessionId: attempt.id } });
    } catch (error) {
      failed.current = attempt;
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
          <form
            className="composer"
            data-card="true"
            data-open="true"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <textarea
              aria-label="First message"
              placeholder="Ask raiden to build, fix or explain… or paste a GitHub link"
              rows={2}
              autoFocus
              value={draft}
              onChange={(event) => typed(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            <div className="composer-bar">
              <RepoPicker
                value={repo}
                known={projects}
                onChange={(next) => {
                  setRepo(fromLink(next));
                  setFilled("");
                }}
              />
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
              {runners === undefined || runners.length === 0 ? null : (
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
              <button
                className="send-button pressable"
                type="submit"
                disabled={draft.trim() === "" || sending}
                aria-label="Start session"
              >
                <Icon name="arrowUp" size={15} />
              </button>
            </div>
          </form>
          {filled !== "" ? (
            <p className="composer-note">
              <Icon name="check" size={13} />
              <span>Repository set to {filled} from the link</span>
            </p>
          ) : null}
          {note === undefined ? null : (
            <p className="composer-note" data-tone="error" role="alert">
              <Icon name="alert" size={13} />
              <span>{note}</span>
            </p>
          )}
          {recent.length > 0 ? <PickUp items={recent} now={now} /> : null}
          {loaded && recent.length === 0 ? (
            <section className="first-run" aria-label="Getting started">
              <Link to="/settings" className="first-run-row pressable">
                <span className="first-run-tile">
                  <Icon name="settings" size={15} />
                </span>
                <span className="first-run-text">
                  <span className="first-run-label">Configure models and skills</span>
                  <span className="first-run-sub">
                    Workers AI is ready now. Add ChatGPT, Anthropic or OpenCode Go in Settings.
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
