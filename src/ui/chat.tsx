import { Link } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { retryClone, ship, submit } from "../protocol/client.ts";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import type { ShipAction } from "../session/state.ts";
import { Changes } from "./changes.tsx";
import { useLive } from "./live.ts";
import { LostLogin, ModelPicker } from "./model-picker.tsx";
import { markSeen, useSessions } from "./sessions.tsx";
import type { Transcript } from "../protocol/conversation.ts";
import { transcript } from "../protocol/conversation.ts";
import { firstLine } from "../protocol/list.ts";
import type { Picked } from "./tiles.tsx";
import { Lightbox, Strip, Tiles, useAttachments, useRecorder } from "./tiles.tsx";

type Pending = { readonly text: string; readonly files: string; readonly key: string };

const Thread = ({
  model,
  endpoint,
  onOpen,
}: {
  model: Transcript;
  endpoint: Endpoint;
  onOpen: (src: string) => void;
}) => (
  <div className="thread-inner">
    {model.lines.map((line) =>
      line.role === "user" ? (
        <div className="user-turn" key={line.id}>
          {line.files.length === 0 ? null : (
            <Tiles endpoint={endpoint} files={line.files} onOpen={onOpen} />
          )}
          {line.text === "" ? null : <div className="user-message">{line.text}</div>}
        </div>
      ) : (
        <div className="answer" data-role="assistant" key={line.id}>
          {line.files.length === 0 ? null : (
            <Tiles endpoint={endpoint} files={line.files} onOpen={onOpen} />
          )}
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

const SHIP_LABEL = { ship: "Ship", update: "Push update" } satisfies Record<
  typeof ShipAction.Type,
  string
>;

const offered = (ui: Ui) => ("ship" in ui ? ui.ship : undefined);

type Act = (action: string, run: (key: string) => ReturnType<typeof ship>) => void;

const Failure = ({
  row,
  cause,
  detail,
  act,
}: {
  row: Row;
  cause: string;
  detail: string;
  act: Act;
}) => {
  if (cause === "ship") {
    return (
      <div className="session-state" data-state="ship_failed" data-tone="error">
        Ship failed: {detail}
      </div>
    );
  }

  if (cause !== "clone") {
    return null;
  }

  return (
    <div className="session-state" data-state="clone_failed" data-tone="error">
      <span>
        Couldn’t clone {row.repo}: {detail}
      </span>
      <button
        type="button"
        className="state-button"
        onClick={() =>
          act("retry", async (key) =>
            retryClone({ base: window.location.origin, session: row.id, headers: {} }, key),
          )
        }
      >
        Retry
      </button>
    </div>
  );
};

const State = ({ row, act }: { row: Row; act: Act }) =>
  Ui.match(row.ui, {
    new: () => null,
    cloning: () => <div className="session-state">Cloning {row.repo}…</div>,
    ready: () => null,
    running_turn: () => null,
    running_command: () => null,
    settled: () => null,
    shipping: () => (
      <div className="session-state" data-state="shipping">
        Committing, pushing and opening a pull request…
      </div>
    ),
    pr_open: (open) => (
      <div className="session-state" data-state="pr_open">
        <a
          href={`https://github.com/${row.repo}/pull/${open.number}`}
          target="_blank"
          rel="noreferrer"
        >
          Pull request #{open.number}
        </a>{" "}
        is open on {row.repo}.
      </div>
    ),
    pulled: () => null,
    resuming: () => <div className="session-state">Resuming…</div>,
    deleted: () => null,
    error: (error) => <Failure row={row} cause={error.cause} detail={error.detail} act={act} />,
  });

export const Chat = ({ session }: { session: string }) => {
  const endpoint = useMemo(
    () => ({ base: window.location.origin, session, headers: {} }) satisfies Endpoint,
    [session],
  );

  const { view, connection } = useLive(endpoint);

  const row = useSessions().rows.get(session);

  const seen = row?.rev;

  const action = row === undefined ? undefined : offered(row.ui);

  useEffect(() => {
    if (seen !== undefined) {
      markSeen(session, seen);
    }
  }, [session, seen]);

  const [draft, setDraft] = useState("");

  const [note, setNote] = useState<string>();

  const [panel, setPanel] = useState(false);

  const keys = useRef(new Map<string, string>());

  const act: Act = (action, run) => {
    const key = keys.current.get(action) ?? crypto.randomUUID();

    keys.current.set(action, key);
    setNote(undefined);
    void (async () => {
      try {
        await run(key);
        keys.current.delete(action);
      } catch (error) {
        if (Predicate.hasProperty(error, "status")) {
          keys.current.delete(action);
        }

        setNote(String(error));
      }
    })();
  };

  const failed = useRef<Pending>(undefined);

  const [opened, setOpened] = useState<string>();

  const attachments = useAttachments(endpoint);

  const attach = (picked: ReadonlyArray<Picked>) => {
    setNote(attachments.add(picked));
  };

  const recorder = useRecorder((clip) => attach([clip]));

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files);

    if (pasted.length > 0) {
      event.preventDefault();
      attach(pasted.map((file) => ({ blob: file, name: file.name || "Pasted image" })));
    }
  };

  const sendable = attachments.ready && (draft.trim() !== "" || attachments.held.length > 0);

  const thread = useRef<HTMLDivElement>(null);

  const model = view === undefined ? Option.none() : transcript(view);

  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [view]);

  const send = async () => {
    const text = draft.trim();

    const files = attachments.files;

    if (!sendable) {
      return;
    }

    const joined = files.join(",");

    const key =
      failed.current?.text === text && failed.current.files === joined
        ? failed.current.key
        : crypto.randomUUID();

    setDraft("");
    setNote(undefined);

    try {
      const receipt = await submit(endpoint, text, key, files);

      failed.current = undefined;
      attachments.clear();

      if (!receipt.accepted) {
        setNote("Already sent.");
      }
    } catch (error) {
      failed.current = { text, files: joined, key };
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
    <main className="chat" data-ui={row?.ui._tag}>
      <header className="chat-header">
        <Link to="/" className="back" aria-label="Sessions">
          ‹
        </Link>
        <span className="chat-title">
          {row === undefined ? session : (row.title ?? firstLine(row.prompt))}
        </span>
        {row === undefined ? null : <span className="quiet chat-repo">{row.repo}</span>}
        <span className="connection" data-state={connection}>
          {connection}
        </span>
        <button
          type="button"
          className="header-button"
          aria-pressed={panel}
          onClick={() => setPanel((open) => !open)}
        >
          Changes
        </button>
        {action === undefined ? null : (
          <button
            type="button"
            className="header-button"
            data-primary="true"
            data-ship={action}
            onClick={() => act("ship", async (key) => ship(endpoint, key))}
          >
            {SHIP_LABEL[action]}
          </button>
        )}
      </header>
      {row === undefined ? null : <State row={row} act={act} />}
      <div className="chat-body" data-panel={panel || undefined}>
        <div className="thread" ref={thread}>
          {Option.match(model, {
            onNone: () => (
              <div className="thread-inner quiet">
                {view === undefined ? "Loading…" : "Unreadable view."}
              </div>
            ),
            onSome: (value) => <Thread model={value} endpoint={endpoint} onOpen={setOpened} />,
          })}
        </div>
        {panel ? <Changes endpoint={endpoint} rev={row?.rev} /> : null}
      </div>
      <div className="composer-wrap">
        {(note ?? attachments.failure) === undefined ? null : (
          <div className="composer-note">{note ?? attachments.failure}</div>
        )}
        <LostLogin view={view} />
        <Strip held={attachments.held} onRemove={attachments.remove} />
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
            onPaste={onPaste}
          />
          <div className="composer-bar">
            <ModelPicker endpoint={endpoint} view={view} onError={setNote} />
            <label className="composer-tool" aria-label="Attach">
              +
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                hidden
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
            <button
              className="composer-tool"
              type="button"
              aria-label={recorder.recording ? "Stop recording" : "Record"}
              aria-pressed={recorder.recording}
              onClick={() => {
                if (recorder.recording) {
                  recorder.stop();

                  return;
                }

                void (async () => {
                  try {
                    await recorder.start();
                  } catch (error) {
                    setNote(String(error));
                  }
                })();
              }}
            >
              {recorder.recording ? "■" : "●"}
            </button>
            <button className="send-button" type="submit" disabled={!sendable} aria-label="Send">
              ↑
            </button>
          </div>
        </form>
      </div>
      {opened === undefined ? null : <Lightbox src={opened} onClose={() => setOpened(undefined)} />}
    </main>
  );
};
