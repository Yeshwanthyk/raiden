import { Option } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { previewLink, startPreview, stopPreview } from "../protocol/client.ts";
import type { SandboxStatus, Server as ServerSchema } from "../protocol/session.ts";
import type { AnnotationDraft, PreviewAnnotation, PreviewDevice } from "./annotate.ts";
import {
  ANNOTATE_HOST,
  annotationsMessage,
  decodeBridgeMessage,
  draftFromTarget,
  pageDraft,
  pinsOf,
} from "./annotate.ts";
import { Icon, Spinner } from "./icon.tsx";
import { Reveal } from "./motion.tsx";

type Server = typeof ServerSchema.Type;

type Link =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "ready"; readonly url: string; readonly server: Server | undefined };

const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups";

const EXAMPLE = "pnpm dev --host 0.0.0.0 --port 5173";

const servable = (port: string) =>
  Number(port) >= 1024 && Number(port) <= 65_535 && Number(port) !== 8080;

const originOf = (href: string) => {
  try {
    return new URL(href).origin;
  } catch {
    return undefined;
  }
};

type Command = { readonly command: string; readonly port: number };

type Custom = { readonly command: string; readonly port: string | undefined };

const StartControls = ({
  starting,
  defaultPort,
  onStart,
}: {
  starting: boolean;
  defaultPort: string;
  onStart: (input?: Command) => void;
}) => {
  const [open, setOpen] = useState(false);

  const [custom, setCustom] = useState<Custom>({ command: "", port: undefined });

  const command = custom.command.trim();

  const customPort = custom.port ?? defaultPort;

  const runnable = !starting && command !== "" && servable(customPort);

  return (
    <>
      <div className="preview-stopped-actions">
        <button
          type="button"
          className="button pressable"
          data-primary="true"
          disabled={starting}
          onClick={() => onStart()}
        >
          {starting ? <Spinner size={12} /> : <Icon name="play" size={12} />}
          <span>{starting ? "Starting dev server…" : "Start dev server"}</span>
        </button>
        <button
          type="button"
          className="button pressable"
          aria-expanded={open}
          onClick={() => setOpen((shown) => !shown)}
        >
          <Icon name="terminal" size={12} />
          <span>Custom command</span>
        </button>
      </div>
      <Reveal open={open}>
        <form
          className="board-form preview-custom"
          aria-label="Custom command"
          onSubmit={(event) => {
            event.preventDefault();

            if (runnable) {
              onStart({ command, port: Number(customPort) });
            }
          }}
        >
          <input
            className="mono"
            value={custom.command}
            aria-label="Command"
            placeholder={EXAMPLE}
            maxLength={500}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(event) => setCustom({ ...custom, command: event.target.value })}
          />
          <input
            className="mono tabular"
            inputMode="numeric"
            value={customPort}
            aria-label="Command port"
            aria-invalid={!servable(customPort) || undefined}
            title="A port from 1024 to 65535 other than 8080"
            placeholder="5173"
            onChange={(event) =>
              setCustom({ ...custom, port: event.target.value.replaceAll(/\D/gu, "") })
            }
          />
          <div className="board-form-actions">
            <button
              type="submit"
              className="button pressable"
              data-primary="true"
              disabled={!runnable}
            >
              {starting ? <Spinner size={12} /> : <Icon name="play" size={12} />}
              <span>Run</span>
            </button>
          </div>
        </form>
      </Reveal>
    </>
  );
};

const AnnotateComposer = ({
  draft,
  canSend,
  sending,
  onAdd,
  onSendNow,
  onCancel,
}: {
  draft: AnnotationDraft;
  canSend: boolean;
  sending: boolean;
  onAdd: (note: string) => void;
  onSendNow: (note: string) => void;
  onCancel: () => void;
}) => {
  const [note, setNote] = useState("");

  const trimmed = note.trim();

  return (
    <form
      className="preview-annotate-sheet"
      aria-label="Add annotation"
      onSubmit={(event) => {
        event.preventDefault();

        if (trimmed !== "") {
          onAdd(trimmed);
        }
      }}
    >
      <div className="preview-annotate-sheet-head">
        <div className="preview-annotate-target">
          <span className="preview-annotate-label mono">{draft.label}</span>
          <span className="preview-annotate-path mono quiet">{draft.path}</span>
        </div>
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Cancel annotation"
          onClick={onCancel}
        >
          <Icon name="x" size={13} />
        </button>
      </div>
      {draft.selector === undefined ? null : (
        <div className="preview-annotate-selector mono quiet" title={draft.selector}>
          {draft.selector}
        </div>
      )}
      <textarea
        aria-label="Annotation feedback"
        placeholder="What should change here?"
        rows={2}
        autoFocus
        value={note}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();

            if (trimmed !== "") {
              onAdd(trimmed);
            }
          }
        }}
      />
      <div className="preview-annotate-sheet-actions">
        <button type="button" className="button pressable" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="button pressable"
          data-primary={!canSend || undefined}
          disabled={trimmed === "" || sending}
        >
          <Icon name="plus" size={12} />
          <span>Add</span>
        </button>
        {canSend ? (
          <button
            type="button"
            className="button pressable"
            data-primary="true"
            disabled={trimmed === "" || sending}
            onClick={() => {
              if (trimmed !== "") {
                onSendNow(trimmed);
              }
            }}
          >
            <Icon name="arrowUp" size={13} />
            <span>{sending ? "Sending…" : "Send now"}</span>
          </button>
        ) : null}
      </div>
    </form>
  );
};

const AnnotateTray = ({
  annotations,
  selectedId,
  open,
  sending,
  canAddToChat,
  canSend,
  onToggle,
  onSelect,
  onUpdate,
  onRemove,
  onClear,
  onAddToChat,
  onSend,
}: {
  annotations: ReadonlyArray<PreviewAnnotation>;
  selectedId: string | undefined;
  open: boolean;
  sending: boolean;
  canAddToChat: boolean;
  canSend: boolean;
  onToggle: () => void;
  onSelect: (item: PreviewAnnotation) => void;
  onUpdate: (id: string, note: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onAddToChat: () => void;
  onSend: () => void;
}) => {
  const [editing, setEditing] = useState<string | null>(null);

  const [value, setValue] = useState("");

  const startEdit = (item: PreviewAnnotation) => {
    setEditing(item.id);
    setValue(item.note);
  };

  const commitEdit = (id: string) => {
    const trimmed = value.trim();

    if (trimmed !== "") {
      onUpdate(id, trimmed);
    }

    setEditing(null);
  };

  return (
    <section className="preview-annotate-tray" aria-label="Collected annotations">
      <div className="preview-annotate-tray-head">
        <button
          type="button"
          className="preview-annotate-tray-toggle pressable"
          aria-expanded={open}
          onClick={onToggle}
        >
          <Icon name={open ? "chevronDown" : "chevronUp"} size={13} />
          <span className="tabular">
            {annotations.length} {annotations.length === 1 ? "annotation" : "annotations"}
          </span>
        </button>
        <div className="preview-annotate-actions">
          <button type="button" className="button pressable" onClick={onClear}>
            Clear
          </button>
          {canAddToChat ? (
            <button
              type="button"
              className="button pressable"
              data-primary={!canSend || undefined}
              disabled={sending}
              onClick={onAddToChat}
            >
              <Icon name="chat" size={12} />
              <span>Add to chat</span>
            </button>
          ) : null}
          {canSend ? (
            <button
              type="button"
              className="button pressable"
              data-primary="true"
              disabled={sending}
              onClick={onSend}
            >
              <Icon name="arrowUp" size={13} />
              <span>{sending ? "Sending…" : "Send"}</span>
            </button>
          ) : null}
        </div>
      </div>
      {open ? (
        <ul className="preview-annotate-list">
          {annotations.map((item, index) => (
            <li
              key={item.id}
              className="preview-annotate-item"
              data-selected={item.id === selectedId || undefined}
            >
              <button
                type="button"
                className="preview-annotate-badge tabular pressable"
                aria-label={`Highlight annotation ${index + 1}`}
                onClick={() => onSelect(item)}
              >
                {index + 1}
              </button>
              <div className="preview-annotate-item-body">
                <button
                  type="button"
                  className="preview-annotate-item-meta"
                  onClick={() => onSelect(item)}
                >
                  <span className="preview-annotate-label mono">{item.label}</span>
                  <span className="preview-annotate-path mono quiet">{item.path}</span>
                </button>
                {editing === item.id ? (
                  <form
                    className="preview-annotate-edit"
                    onSubmit={(event) => {
                      event.preventDefault();
                      commitEdit(item.id);
                    }}
                  >
                    <input
                      aria-label="Edit annotation"
                      value={value}
                      autoFocus
                      onChange={(event) => setValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          setEditing(null);
                        }
                      }}
                    />
                    <button type="submit" className="button pressable" data-primary="true">
                      Save
                    </button>
                  </form>
                ) : (
                  <p className="preview-annotate-note">{item.note}</p>
                )}
              </div>
              <div className="preview-annotate-item-tools">
                <button
                  type="button"
                  className="icon-button pressable"
                  aria-label="Edit annotation"
                  onClick={() => startEdit(item)}
                >
                  <Icon name="pencil" size={12} />
                </button>
                <button
                  type="button"
                  className="icon-button pressable"
                  aria-label="Remove annotation"
                  onClick={() => onRemove(item.id)}
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};

type Idle = {
  readonly state: "failed" | "stopped" | "none";
  readonly text: string;
  readonly tail: ReadonlyArray<string>;
};

const idleOf = (link: Link, server: Server | undefined, port: string) => {
  if (link.state === "loading" || server?.state === "serving") {
    return undefined;
  }

  const idle: Idle =
    link.state === "failed"
      ? { state: "failed", text: link.detail, tail: [] }
      : server === undefined
        ? { state: "none", text: `No server running on port ${port} yet.`, tail: [] }
        : { state: "stopped", text: "Dev server stopped.", tail: server.tail };

  return idle;
};

export const Preview = ({
  endpoint,
  servers,
  onSandboxChange,
  annotations,
  onAnnotationsChange,
  onAddToChat,
  onSendFeedback,
}: {
  endpoint: Endpoint;
  servers: ReadonlyArray<Server> | undefined;
  onSandboxChange?: ((status: SandboxStatus) => void) | undefined;
  annotations?: ReadonlyArray<PreviewAnnotation> | undefined;
  onAnnotationsChange?: ((next: ReadonlyArray<PreviewAnnotation>) => void) | undefined;
  onAddToChat?: ((message: string) => void) | undefined;
  onSendFeedback?: ((message: string) => Promise<void>) | undefined;
}) => {
  const detectedPort =
    servers?.find((each) => each.state === "serving")?.port ?? servers?.[0]?.port;

  const [editedPort, setEditedPort] = useState<string>();

  const [asked, setAsked] = useState<{
    readonly port: string | undefined;
    readonly reload: number;
  }>({ port: undefined, reload: 0 });

  const [device, setDevice] = useState<PreviewDevice>("desktop");

  const [showLogs, setShowLogs] = useState(false);

  const [starting, setStarting] = useState(false);

  const [savedNotice, setSavedNotice] = useState<string>();

  const [copied, setCopied] = useState(false);

  const [link, setLink] = useState<Link>({ state: "loading" });

  const [annotating, setAnnotating] = useState(false);

  const [bridgeReady, setBridgeReady] = useState(false);

  const [pagePath, setPagePath] = useState("/");

  const [pageViewport, setPageViewport] = useState<{
    readonly width: number;
    readonly height: number;
  }>();

  const [draft, setDraft] = useState<AnnotationDraft | null>(null);

  const [selectedId, setSelectedId] = useState<string>();

  const [trayOpen, setTrayOpen] = useState(true);

  const [sending, setSending] = useState(false);

  const [sentNotice, setSentNotice] = useState(false);

  const [localAnnotations, setLocalAnnotations] = useState<ReadonlyArray<PreviewAnnotation>>([]);

  const frameRef = useRef<HTMLIFrameElement>(null);

  const list = annotations ?? localAnnotations;

  const setList = (next: ReadonlyArray<PreviewAnnotation>) => {
    if (onAnnotationsChange === undefined) {
      setLocalAnnotations(next);
    } else {
      onAnnotationsChange(next);
    }
  };

  const activePort = asked.port ?? (detectedPort === undefined ? "5173" : String(detectedPort));

  const port = editedPort ?? activePort;

  useEffect(() => {
    let current = true;

    void (async () => {
      try {
        const answer = await previewLink(endpoint, activePort);

        if (current) {
          setLink({ state: "ready", url: answer.url, server: answer.server });
        }
      } catch (error) {
        if (current) {
          setLink({
            state: "failed",
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();

    return () => {
      current = false;
    };
  }, [endpoint, activePort, asked.reload]);

  const server =
    link.state === "ready"
      ? (servers?.find((each) => String(each.port) === activePort) ?? link.server)
      : undefined;

  const state = server?.state;

  const was = useRef(state);

  useEffect(() => {
    if (was.current === "stopped" && state === "serving") {
      setAsked((last) => ({ ...last, reload: last.reload + 1 }));
    }

    was.current = state;
  }, [state]);

  const frameOrigin = link.state === "ready" ? originOf(link.url) : undefined;

  const postToFrame = (payload: {
    readonly source: typeof ANNOTATE_HOST;
    readonly type: string;
  }) => {
    if (frameOrigin === undefined) {
      return;
    }

    frameRef.current?.contentWindow?.postMessage(payload, frameOrigin);
  };

  const pins = useMemo(() => pinsOf(list, activePort, selectedId), [list, activePort, selectedId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        frameOrigin === undefined ||
        event.origin !== frameOrigin ||
        event.source !== frameRef.current?.contentWindow
      ) {
        return;
      }

      const decoded = decodeBridgeMessage(event.data);

      if (Option.isNone(decoded)) {
        return;
      }

      const message = decoded.value;

      if (message.type === "ready") {
        setBridgeReady(true);
        setPagePath(message.path);
        setPageViewport(message.viewport);
      } else if (message.type === "picked") {
        setSentNotice(false);
        setDraft(draftFromTarget(activePort, device, message.target));
      } else if (message.type === "pin-click") {
        setSelectedId(message.id);
        setTrayOpen(true);
      } else if (message.type === "escape") {
        setDraft((current) => {
          if (current !== null) {
            return null;
          }

          setAnnotating(false);

          return null;
        });
      }
    };

    window.addEventListener("message", onMessage);

    return () => window.removeEventListener("message", onMessage);
  }, [frameOrigin, activePort, device]);

  useEffect(() => {
    if (!bridgeReady || frameOrigin === undefined) {
      return;
    }

    frameRef.current?.contentWindow?.postMessage(
      { source: ANNOTATE_HOST, type: "set-mode", active: annotating },
      frameOrigin,
    );
  }, [annotating, bridgeReady, frameOrigin]);

  useEffect(() => {
    if (!bridgeReady || frameOrigin === undefined) {
      return;
    }

    frameRef.current?.contentWindow?.postMessage(
      { source: ANNOTATE_HOST, type: "set-pins", pins },
      frameOrigin,
    );
  }, [pins, bridgeReady, frameOrigin]);

  const openPort = (next: string) => {
    setEditedPort(next);
    setBridgeReady(false);
    setDraft(null);
    setLink({ state: "loading" });
    setAsked((last) => ({ port: next, reload: last.reload + 1 }));
  };

  const launch = async (input?: Command) => {
    setStarting(true);
    setSavedNotice(undefined);

    try {
      const answer = await startPreview(endpoint, input);

      const startedPort = answer.server?.port ?? input?.port;

      if (startedPort !== undefined) {
        setEditedPort(String(startedPort));
        setAsked((last) => ({ port: String(startedPort), reload: last.reload + 1 }));
      }

      setLink({ state: "ready", url: answer.url, server: answer.server });
    } catch (error) {
      setLink({
        state: "failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    if (server === undefined) {
      return;
    }

    try {
      const next = await stopPreview(endpoint, server.port);

      onSandboxChange?.(next);
    } catch (error) {
      setSavedNotice(error instanceof Error ? error.message : String(error));
    }
  };

  const copyUrl = () => {
    if (link.state !== "ready") {
      return;
    }

    void navigator.clipboard.writeText(link.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const addDraft = (note: string) => {
    if (draft === null) {
      return;
    }

    const created: PreviewAnnotation = { ...draft, id: crypto.randomUUID(), note };

    setList([...list, created]);
    setSelectedId(created.id);
    setDraft(null);
    setSentNotice(false);
  };

  const sendItems = async (items: ReadonlyArray<PreviewAnnotation>) => {
    if (onSendFeedback === undefined || items.length === 0 || sending) {
      return;
    }

    setSending(true);
    setSavedNotice(undefined);

    try {
      await onSendFeedback(annotationsMessage(items));
      setList([]);
      setDraft(null);
      setSelectedId(undefined);
      setAnnotating(false);
      setSentNotice(true);
    } catch (error) {
      setSavedNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  const sendDraftNow = (note: string) => {
    if (draft === null) {
      return;
    }

    const created: PreviewAnnotation = { ...draft, id: crypto.randomUUID(), note };

    void sendItems([...list, created]);
  };

  const addToChat = () => {
    if (onAddToChat === undefined || list.length === 0) {
      return;
    }

    onAddToChat(annotationsMessage(list));
    setList([]);
    setDraft(null);
    setSelectedId(undefined);
    setAnnotating(false);
  };

  const selectItem = (item: PreviewAnnotation) => {
    setSelectedId(item.id);

    if (item.selector !== undefined && frameOrigin !== undefined) {
      frameRef.current?.contentWindow?.postMessage(
        { source: ANNOTATE_HOST, type: "focus-pin", selector: item.selector },
        frameOrigin,
      );
    }
  };

  const idle = idleOf(link, server, activePort);

  const serving = link.state === "ready" && server?.state === "serving";

  return (
    <div
      className="changes preview"
      data-state={link.state}
      data-device={device}
      data-annotating={annotating || undefined}
    >
      <form
        className="preview-bar"
        onSubmit={(event) => {
          event.preventDefault();
          openPort(port);
        }}
      >
        <div className="address">
          <span className="address-prefix">port </span>
          <input
            className="tabular"
            inputMode="numeric"
            value={port}
            aria-label="Port"
            onChange={(event) => setEditedPort(event.target.value.replaceAll(/\D/gu, ""))}
          />
          <button
            type="submit"
            className="address-go pressable"
            aria-label="Reload"
            disabled={port === ""}
          >
            <Icon name="refresh" size={13} />
          </button>
        </div>
        {serving ? (
          <button
            type="button"
            className="preview-annotate-toggle pressable"
            aria-label={annotating ? "Stop annotating" : "Annotate preview"}
            title={annotating ? "Exit annotate mode" : "Annotate elements and feed into chat"}
            aria-pressed={annotating}
            onClick={() => {
              setSentNotice(false);
              setAnnotating((value) => {
                if (value) {
                  setDraft(null);
                }

                return !value;
              });
            }}
          >
            <Icon name="pencil" size={13} />
            <span className="preview-annotate-toggle-label">Annotate</span>
            {list.length > 0 ? (
              <span className="preview-annotate-count tabular">{list.length}</span>
            ) : null}
          </button>
        ) : null}
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Start dev server"
          title="Start or restart dev server"
          disabled={starting}
          onClick={() => void launch()}
        >
          {starting ? <Spinner size={13} /> : <Icon name="play" size={13} />}
        </button>
        {server?.state === "serving" ? (
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Stop server"
            title="Stop server on this port"
            onClick={() => void stop()}
          >
            <Icon name="stop" size={12} />
          </button>
        ) : null}
        {server !== undefined ? (
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Server logs"
            title="Toggle server logs"
            aria-pressed={showLogs}
            onClick={() => setShowLogs((open) => !open)}
          >
            <Icon name="terminal" size={13} />
          </button>
        ) : null}
        <div className="preview-device">
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Desktop preview"
            title="Desktop width"
            aria-pressed={device === "desktop"}
            onClick={() => setDevice("desktop")}
          >
            <Icon name="monitor" size={14} />
          </button>
          <button
            type="button"
            className="icon-button pressable"
            aria-label="Phone preview"
            title="Phone width (390px)"
            aria-pressed={device === "phone"}
            onClick={() => setDevice("phone")}
          >
            <Icon name="phone" size={14} />
          </button>
        </div>
        {link.state === "ready" ? (
          <>
            <button
              type="button"
              className="icon-button pressable"
              aria-label="Copy preview link"
              title={copied ? "Copied" : "Copy preview URL"}
              onClick={copyUrl}
            >
              <Icon name={copied ? "check" : "copy"} size={13} />
            </button>
            <a
              className="address-go pressable"
              href={link.url}
              target="_blank"
              rel="noreferrer"
              aria-label="Open in a new tab"
              title="Open in a new tab"
            >
              <Icon name="external" size={13} />
            </a>
          </>
        ) : null}
      </form>
      {savedNotice === undefined ? null : <div className="preview-notice quiet">{savedNotice}</div>}
      {sentNotice ? (
        <div className="preview-notice preview-notice-done" role="status">
          <Icon name="check" size={13} />
          <span>Sent preview feedback to thread.</span>
        </div>
      ) : null}
      {servers !== undefined && servers.length > 0 ? (
        <div className="preview-ports">
          {servers.map((each) => (
            <button
              key={each.port}
              type="button"
              className="preview-port-pill pressable"
              aria-pressed={String(each.port) === activePort}
              data-serving={each.state === "serving" || undefined}
              title={each.command}
              onClick={() => openPort(String(each.port))}
            >
              <span className="preview-port-dot" aria-hidden="true" />
              <span className="tabular">:{each.port}</span>
            </button>
          ))}
        </div>
      ) : null}
      {annotating && serving && draft === null ? (
        <div className="preview-annotate-bar" role="status">
          <span className="preview-annotate-hint">
            {bridgeReady ? "Tap or click an element to annotate" : "Add a note on this page"}
          </span>
          <span className="preview-annotate-path mono quiet">{pagePath}</span>
          <div className="preview-annotate-bar-actions">
            <button
              type="button"
              className="button pressable"
              onClick={() => setDraft(pageDraft(activePort, device, pagePath, pageViewport))}
            >
              Page note
            </button>
            <button
              type="button"
              className="button pressable"
              onClick={() => {
                setAnnotating(false);
                setDraft(null);
              }}
            >
              Done
            </button>
          </div>
        </div>
      ) : null}
      {showLogs && server !== undefined ? (
        <div className="preview-logs">
          <div className="preview-logs-head">
            <span className="mono">{server.command}</span>
            <span className="quiet">{server.state}</span>
          </div>
          <pre>{server.tail.length === 0 ? "(no output yet)" : server.tail.join("\n")}</pre>
        </div>
      ) : null}
      {link.state === "loading" ? (
        <div className="preview-empty quiet">
          <Spinner size={14} />
          <span>Connecting to preview…</span>
        </div>
      ) : null}
      {idle === undefined ? null : (
        <div className="preview-stopped" data-state={idle.state}>
          {starting ? (
            <span className="notice" role="status">
              Preparing the workspace…
            </span>
          ) : (
            <div className="notice" data-tone={idle.state === "failed" ? "error" : undefined}>
              {idle.state === "failed" ? <Icon name="alert" size={14} /> : null}
              <span>{idle.text}</span>
            </div>
          )}
          <StartControls
            starting={starting}
            defaultPort={activePort}
            onStart={(input) => void launch(input)}
          />
          {idle.tail.length === 0 ? null : <pre>{idle.tail.join("\n")}</pre>}
        </div>
      )}
      {serving ? (
        <div className="preview-stage">
          <iframe
            ref={frameRef}
            key={link.url}
            className="preview-frame"
            src={link.url}
            sandbox={SANDBOX}
            title="Preview"
            onLoad={() => {
              postToFrame({ source: ANNOTATE_HOST, type: "ping" });

              if (frameOrigin !== undefined) {
                frameRef.current?.contentWindow?.postMessage(
                  { source: ANNOTATE_HOST, type: "set-mode", active: annotating },
                  frameOrigin,
                );
              }
            }}
          />
        </div>
      ) : null}
      {draft === null ? null : (
        <AnnotateComposer
          draft={draft}
          canSend={onSendFeedback !== undefined}
          sending={sending}
          onAdd={addDraft}
          onSendNow={sendDraftNow}
          onCancel={() => setDraft(null)}
        />
      )}
      {list.length > 0 && draft === null ? (
        <AnnotateTray
          annotations={list}
          selectedId={selectedId}
          open={trayOpen}
          sending={sending}
          canAddToChat={onAddToChat !== undefined}
          canSend={onSendFeedback !== undefined}
          onToggle={() => setTrayOpen((value) => !value)}
          onSelect={selectItem}
          onUpdate={(id, note) =>
            setList(list.map((each) => (each.id === id ? { ...each, note } : each)))
          }
          onRemove={(id) => {
            setList(list.filter((each) => each.id !== id));

            if (selectedId === id) {
              setSelectedId(undefined);
            }
          }}
          onClear={() => {
            setList([]);
            setSelectedId(undefined);
          }}
          onAddToChat={addToChat}
          onSend={() => void sendItems(list)}
        />
      ) : null}
    </div>
  );
};
