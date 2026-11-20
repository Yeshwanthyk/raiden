import { Option } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { submit } from "../protocol/client.ts";
import { useLive } from "./live.ts";
import type { Transcript } from "./transcript.ts";
import { transcript } from "./transcript.ts";

type Pending = { readonly text: string; readonly key: string };

const Thread = ({ model }: { model: Transcript }) => (
  <div className="thread-inner">
    {model.lines.map((line) =>
      line.role === "user" ? (
        <div className="user-message" key={line.id}>
          {line.text}
        </div>
      ) : (
        <div className="answer" data-role="assistant" key={line.id}>
          {line.text}
        </div>
      ),
    )}
    {model.busy && model.streaming !== "" ? (
      <div className="answer" data-streaming="true">
        {model.streaming}
      </div>
    ) : null}
    {model.busy ? (
      <div className="live">
        <span className="shimmer">Working</span>
      </div>
    ) : null}
    {!model.busy && model.failure !== undefined ? (
      <div className="notice" data-tone="error">
        {model.failure}
      </div>
    ) : null}
  </div>
);

export const Chat = ({ session }: { session: string }) => {
  const endpoint = useMemo(
    () => ({ base: window.location.origin, session, headers: {} }) satisfies Endpoint,
    [session],
  );

  const { view, connection } = useLive(endpoint);

  const [draft, setDraft] = useState("");

  const [note, setNote] = useState<string>();

  const failed = useRef<Pending>(undefined);

  const thread = useRef<HTMLDivElement>(null);

  const model = view === undefined ? Option.none() : transcript(view);

  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [view]);

  const send = async () => {
    const text = draft.trim();

    if (text === "") {
      return;
    }

    const key = failed.current?.text === text ? failed.current.key : crypto.randomUUID();

    setDraft("");
    setNote(undefined);

    try {
      const receipt = await submit(endpoint, text, key);

      failed.current = undefined;

      if (!receipt.accepted) {
        setNote("Already sent.");
      }
    } catch (error) {
      failed.current = { text, key };
      setDraft(text);
      setNote(String(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <main className="chat">
      <header className="chat-header">
        <span className="brand">raiden</span>
        <span className="quiet">{session}</span>
        <span className="connection" data-state={connection}>
          {connection}
        </span>
      </header>
      <div className="thread" ref={thread}>
        {Option.match(model, {
          onNone: () => (
            <div className="thread-inner quiet">
              {view === undefined ? "Loading…" : "Unreadable view."}
            </div>
          ),
          onSome: (value) => <Thread model={value} />,
        })}
      </div>
      <div className="composer-wrap">
        {note === undefined ? null : <div className="composer-note">{note}</div>}
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            aria-label="Message"
            placeholder="Ask raiden"
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="composer-bar">
            <button
              className="send-button"
              type="submit"
              disabled={draft.trim() === ""}
              aria-label="Send"
            >
              ↑
            </button>
          </div>
        </form>
      </div>
    </main>
  );
};
