import { Link } from "@tanstack/react-router";
import { Option, Predicate } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { retryClone, ship, submit } from "../protocol/client.ts";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import type { ShipAction } from "../session/state.ts";
import { Changes } from "./changes.tsx";
import { Preview } from "./preview.tsx";
import { ToolRow } from "./tools.tsx";
import { useLive } from "./live.ts";
import { markSeen, useSessions } from "./sessions.tsx";
import type { Line, Transcript } from "../protocol/conversation.ts";
import { transcript } from "../protocol/conversation.ts";
import { firstLine } from "../protocol/list.ts";

type Pending = { readonly text: string; readonly key: string };

type Block =
  | { readonly kind: "line"; readonly line: Line }
  | { readonly kind: "work"; readonly lines: ReadonlyArray<Line> };

const blocksOf = (lines: ReadonlyArray<Line>) => {
  const blocks: Array<Block> = [];

  for (const line of lines) {
    const last = blocks.at(-1);

    if (line.role !== "tool") {
      blocks.push({ kind: "line", line });
    } else if (last?.kind === "work") {
      blocks[blocks.length - 1] = { kind: "work", lines: [...last.lines, line] };
    } else {
      blocks.push({ kind: "work", lines: [line] });
    }
  }

  return blocks;
};

const Said = ({ line }: { line: Line }) =>
  line.role === "user" ? (
    <div className="user-message">{line.text}</div>
  ) : (
    <div className="answer" data-role="assistant">
      {line.text}
    </div>
  );

const Thread = ({ model }: { model: Transcript }) => (
  <div className="thread-inner">
    {blocksOf(model.lines).map((block, index) =>
      block.kind === "line" ? (
        <Said key={`${block.line.id}-${index}`} line={block.line} />
      ) : (
        <div className="worklog" key={`work-${block.lines[0]?.tool?.call ?? index}`}>
          {block.lines.map((line) =>
            line.tool === undefined ? null : (
              <ToolRow key={line.tool.call} line={line} tool={line.tool} />
            ),
          )}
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
    running_command: (running) => (
      <div className="session-state" data-state="running_command">
        <span className="spinner" />
        <span>
          Running <code>{running.command}</code>
        </span>
      </div>
    ),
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

  const [panel, setPanel] = useState<"changes" | "preview">();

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

  const thread = useRef<HTMLDivElement>(null);

  const model = view === undefined ? Option.none() : transcript(view);

  const serving = Option.exists(model, (value) =>
    value.lines.some((line) => line.tool?.name === "serve" && !line.tool.failed),
  );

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
        {serving ? (
          <button
            type="button"
            className="header-button"
            aria-pressed={panel === "preview"}
            onClick={() => setPanel((open) => (open === "preview" ? undefined : "preview"))}
          >
            Preview
          </button>
        ) : null}
        <button
          type="button"
          className="header-button"
          aria-pressed={panel === "changes"}
          onClick={() => setPanel((open) => (open === "changes" ? undefined : "changes"))}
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
      <div className="chat-body" data-panel={panel}>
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
        {panel === "changes" ? <Changes endpoint={endpoint} rev={row?.rev} /> : null}
        {panel === "preview" ? <Preview endpoint={endpoint} /> : null}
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
