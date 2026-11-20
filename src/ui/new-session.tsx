import { Link, useNavigate } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { createSession } from "../protocol/client.ts";
import { Repo } from "../protocol/home.ts";
import { PAGE, useSessions } from "./sessions.tsx";

const repoOf = Schema.decodeUnknownOption(Repo);

type Attempt = {
  readonly id: string;
  readonly key: string;
  readonly repo: string;
  readonly text: string;
};

export const NewSession = ({ preset }: { preset: string | undefined }) => {
  const navigate = useNavigate();

  const { projects } = useSessions();

  const [repo, setRepo] = useState(preset ?? "");

  const [draft, setDraft] = useState("");

  const [note, setNote] = useState<string>();

  const [sending, setSending] = useState(false);

  const failed = useRef<Attempt>(undefined);

  const send = async () => {
    const text = draft.trim();

    const target = repoOf(repo.trim());

    if (text === "" || sending) {
      return;
    }

    if (Option.isNone(target)) {
      setNote("Pick a repo as owner/name.");

      return;
    }

    const last = failed.current;

    const attempt =
      last !== undefined && last.text === text && last.repo === target.value
        ? last
        : { id: crypto.randomUUID(), key: crypto.randomUUID(), repo: target.value, text };

    setNote(undefined);
    setSending(true);

    try {
      await createSession(PAGE, { id: attempt.id, repo: attempt.repo, text }, attempt.key);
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
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <main className="new-session">
      <header className="chat-header new-header">
        <Link to="/" className="back" aria-label="Sessions">
          ‹
        </Link>
        <span className="chat-title">New session</span>
      </header>
      <div className="new-hero">
        <h1>What should raiden do?</h1>
      </div>
      <div className="composer-wrap">
        {note === undefined ? null : <div className="composer-note">{note}</div>}
        <form
          className="composer"
          data-card="true"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            aria-label="First message"
            placeholder="Start a session"
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="composer-bar">
            <input
              className="repo-field"
              aria-label="Repo"
              placeholder="Search or owner/repo"
              list="raiden-repos"
              value={repo}
              onChange={(event) => setRepo(event.target.value)}
            />
            <datalist id="raiden-repos">
              {projects.map((project) => (
                <option key={project} value={project} />
              ))}
            </datalist>
            <button
              className="send-button"
              type="submit"
              disabled={draft.trim() === "" || sending}
              aria-label="Start session"
            >
              ↑
            </button>
          </div>
        </form>
      </div>
    </main>
  );
};
