import { Predicate } from "effect";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ClipboardEvent, DragEvent, PointerEvent, RefObject } from "react";
import type { Tile } from "../files/media.ts";
import { baseType, kindOf, MAX_FILES, MAX_IMAGES } from "../files/media.ts";
import type { Endpoint } from "../protocol/client.ts";
import { fileUrl, upload } from "../protocol/client.ts";
import { Icon } from "./icon.tsx";
import { still } from "./motion.tsx";
import "./tiles.css";

export const Tiles = ({
  endpoint,
  files,
  onOpen,
}: {
  endpoint: Endpoint;
  files: ReadonlyArray<Tile>;
  onOpen: (index: number) => void;
}) => (
  <div className="attachments">
    {files.map((tile, index) => {
      const src = fileUrl(endpoint, tile.file);

      return (
        <figure className="attachment" data-kind={tile.kind} key={tile.file}>
          {tile.kind === "video" ? (
            <video controls playsInline preload="metadata" src={src} />
          ) : (
            <button
              type="button"
              className="attachment-open"
              aria-label={`Open ${tile.name}`}
              onClick={() => onOpen(index)}
            >
              <img src={src} alt={tile.name} loading="lazy" />
            </button>
          )}
          <figcaption>
            {tile.kind === "video" ? (
              <button type="button" onClick={() => onOpen(index)} aria-label={`Open ${tile.name}`}>
                {tile.name}
              </button>
            ) : (
              tile.name
            )}
          </figcaption>
        </figure>
      );
    })}
  </div>
);

export type OriginRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

const LIGHTBOX_CLOSE_MS = 180;

export const Lightbox = ({
  src,
  name,
  video,
  previous,
  next,
  from,
  onClose,
}: {
  src: string;
  name?: string;
  video?: boolean;
  previous?: (() => void) | undefined;
  next?: (() => void) | undefined;
  from?: OriginRect | undefined;
  onClose: () => void;
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();

    return () => dialog?.close();
  }, []);
  const imgRef = useRef<HTMLImageElement>(null);

  const [closing, setClosing] = useState(false);

  const [dragY, setDragY] = useState(0);

  const [dragging, setDragging] = useState(false);

  const gesture = useRef<{ id: number; y0: number; t0: number; moved: boolean }>(undefined);

  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const finishClose = useCallback(() => {
    if (closing) {
      return;
    }

    if (still()) {
      onClose();

      return;
    }

    setClosing(true);
    timerRef.current = setTimeout(onClose, LIGHTBOX_CLOSE_MS);
  }, [closing, onClose]);

  useEffect(
    () => () => {
      clearTimeout(timerRef.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const img = imgRef.current;

    if (img === null || from === undefined || still()) {
      return;
    }

    const to = img.getBoundingClientRect();

    if (to.width === 0 || to.height === 0) {
      return;
    }

    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const scale = Math.max(0.2, Math.min(1, from.width / to.width));

    img.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`, opacity: 0.7 },
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
      ],
      { duration: 280, easing: "cubic-bezier(0.22, 1.12, 0.36, 1)" },
    );
  }, [from]);

  const onPointerDown = (event: PointerEvent<HTMLDialogElement>) => {
    if (
      event.button !== 0 ||
      closing ||
      (event.target !== event.currentTarget && event.target !== imgRef.current)
    ) {
      return;
    }

    gesture.current = {
      id: event.pointerId,
      y0: event.clientY,
      t0: performance.now(),
      moved: false,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDialogElement>) => {
    const active = gesture.current;

    if (active === undefined || active.id !== event.pointerId) {
      return;
    }

    const dy = event.clientY - active.y0;

    if (!active.moved && Math.abs(dy) > 8) {
      active.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }

    if (active.moved) {
      setDragY(dy);
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDialogElement>) => {
    const active = gesture.current;

    if (active === undefined || active.id !== event.pointerId) {
      return;
    }

    gesture.current = undefined;
    setDragging(false);

    if (!active.moved) {
      finishClose();

      return;
    }

    const dy = event.clientY - active.y0;
    const vy = Math.abs(dy) / Math.max(1, performance.now() - active.t0);

    if (Math.abs(dy) >= 110 || (vy > 0.5 && Math.abs(dy) > 48)) {
      finishClose();

      return;
    }

    setDragY(0);
  };

  const progress = Math.min(1, Math.abs(dragY) / 320);
  const scale = closing ? 0.92 : 1 - progress * 0.14;
  const backdropAlpha = closing ? 0 : Math.max(0.15, 0.92 * (1 - progress * 0.85));

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        finishClose();
      }}
      onKeyDown={(event) => {
        if (
          closing ||
          event.target === event.currentTarget.querySelector("video") ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey
        ) {
          return;
        }

        const move = new Map([
          ["ArrowLeft", previous],
          ["ArrowRight", next],
        ]).get(event.key);

        if (move !== undefined) {
          event.preventDefault();
          move();
        }
      }}
      aria-label="Media viewer"
      className="lightbox"
      aria-modal="true"
      data-closing={closing ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      style={{ background: `rgb(11 11 10 / ${backdropAlpha})` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        gesture.current = undefined;
        setDragging(false);
        setDragY(0);
      }}
    >
      {video ? (
        <video key={src} aria-label={name} controls playsInline src={src} />
      ) : (
        <img
          ref={imgRef}
          src={src}
          alt={name ?? ""}
          draggable={false}
          style={{
            transform: `translate3d(0, ${dragY}px, 0) scale(${scale})`,
          }}
        />
      )}
      <div className="lightbox-controls">
        {name === undefined ? null : (
          <>
            <button type="button" aria-disabled={!previous} onClick={previous}>
              Previous
            </button>
            <span aria-live="polite">{name}</span>
            <button type="button" aria-disabled={!next} onClick={next}>
              Next
            </button>
          </>
        )}
        <button type="button" onClick={finishClose}>
          Close
        </button>
      </div>
    </dialog>
  );
};

export type Attached = {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "video";
  readonly preview: string;
  readonly blob?: Blob;
  readonly file?: string;
  readonly failed?: string;
};

export type Picked = { readonly blob: Blob; readonly name: string };

const refusalOf = (picked: ReadonlyArray<Picked>, held: ReadonlyArray<Attached>) => {
  const kinds = picked.map((each) => kindOf(each.blob.type));

  const images = [...held.map((each) => each.kind), ...kinds].filter((kind) => kind === "image");

  return kinds.includes(undefined)
    ? "Attach images (JPEG, PNG, WebP, GIF) or videos (MP4, WebM, QuickTime)."
    : held.length + picked.length > MAX_FILES || images.length > MAX_IMAGES
      ? `A message takes at most ${MAX_FILES} files.`
      : undefined;
};

type ComposerState = {
  text: string;
  held: ReadonlyArray<Attached>;
  sending: boolean;
  note: string | undefined;
};

const release = (held: ReadonlyArray<Attached>) => {
  for (const each of held) {
    if (each.blob !== undefined) {
      URL.revokeObjectURL(each.preview);
    }
  }
};

export const createComposer = (endpoint: Endpoint) => {
  let state: ComposerState = { text: "", held: [], sending: false, note: undefined };
  let failed: { text: string; files: string; key: string } | undefined;
  const listeners = new Set<() => void>();

  const update = (change: Partial<typeof state>) => {
    state = { ...state, ...change };

    for (const listener of listeners) {
      listener();
    }
  };

  const setHeld = (change: (held: ReadonlyArray<Attached>) => ReadonlyArray<Attached>) =>
    update({ held: change(state.held) });

  const settle = (id: string, change: Partial<Attached>) =>
    setHeld((now) => now.map((each) => (each.id === id ? { ...each, ...change } : each)));

  const add = (picked: ReadonlyArray<Picked>) => {
    const refused = refusalOf(picked, state.held);

    if (refused !== undefined) {
      return refused;
    }

    const added = picked.map(
      ({ blob, name }) =>
        ({
          id: crypto.randomUUID(),
          name,
          kind: kindOf(blob.type) ?? "image",
          preview: URL.createObjectURL(blob),
          blob,
        }) satisfies Attached,
    );

    setHeld((now) => [...now, ...added]);

    for (const each of added) {
      void (async () => {
        try {
          settle(each.id, { file: (await upload(endpoint, each.blob, each.name)).file });
        } catch (error) {
          settle(each.id, { failed: error instanceof Error ? error.message : String(error) });
        }
      })();
    }

    return undefined;
  };

  const setText = (change: string | ((text: string) => string)) =>
    update({ text: Predicate.isString(change) ? change : change(state.text) });

  const restore = (tiles: ReadonlyArray<Tile>) =>
    setHeld((now) => [
      ...now,
      ...tiles.flatMap(({ kind, file, name }) =>
        now.some((each) => each.file === file)
          ? []
          : [
              {
                id: file,
                name,
                kind: kind === "video" ? "video" : "image",
                preview: fileUrl(endpoint, file),
                file,
              } satisfies Attached,
            ],
      ),
    ]);

  const remove = (id: string) => {
    release(state.held.filter((each) => each.id === id));
    setHeld((now) => now.filter((each) => each.id !== id));
  };

  const clear = () => {
    release(state.held);
    setHeld(() => []);
  };

  const begin = () => {
    const text = state.text.trim();
    const held = state.held;

    if (
      state.sending ||
      held.length > MAX_FILES ||
      held.some((each) => each.file === undefined) ||
      (text === "" && held.length === 0)
    ) {
      return undefined;
    }

    const files = held.flatMap((each) => (each.file === undefined ? [] : [each.file]));
    const joined = files.join(",");
    const key = failed?.text === text && failed.files === joined ? failed.key : crypto.randomUUID();
    update({ text: "", held: [], sending: true, note: undefined });

    let finished = false;

    return {
      text,
      files,
      key,
      finish: (error?: string) => {
        if (finished) {
          return;
        }

        finished = true;

        if (error === undefined) {
          failed = undefined;
          release(held);
          update({ sending: false });
        } else {
          failed = { text, files: joined, key };
          update({
            text: [text, state.text].filter((part) => part !== "").join("\n\n"),
            held: [...held, ...state.held],
            sending: false,
            note: error,
          });
        }
      },
    };
  };

  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setText,
    add,
    restore,
    remove,
    clear,
    begin,
  };
};

const composers = new Map<string, ReturnType<typeof createComposer>>();

export const composerFor = (endpoint: Endpoint) => {
  const key = `${endpoint.base}/${endpoint.session}`;
  const previous = composers.get(key);

  if (previous !== undefined) {
    return previous;
  }

  const made = createComposer(endpoint);
  composers.set(key, made);

  return made;
};

export const useAttachments = (store: ReturnType<typeof createComposer>) => {
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const { held } = state;

  const over =
    held.length > MAX_FILES
      ? `A message takes at most ${MAX_FILES} files. Remove ${held.length - MAX_FILES} to send.`
      : undefined;

  return {
    ...store,
    ...state,
    files: held.flatMap((each) => (each.file === undefined ? [] : [each.file])),
    failure: held.find((each) => each.failed !== undefined)?.failed ?? over,
    ready: !state.sending && over === undefined && held.every((each) => each.file !== undefined),
  };
};

export const attachmentInput = (
  attach: (picked: ReadonlyArray<Picked>) => void,
  disabled = false,
) => {
  const pick = (files: FileList) => {
    if (!disabled && files.length > 0) {
      attach(Array.from(files, (file) => ({ blob: file, name: file.name || "Pasted image" })));
    }
  };

  return {
    onDragOver: (event: DragEvent<HTMLFormElement>) => {
      if (event.dataTransfer.types.includes("Files")) {
        event.preventDefault();
      }
    },
    onDrop: (event: DragEvent<HTMLFormElement>) => {
      if (event.dataTransfer.files.length > 0) {
        event.preventDefault();
        pick(event.dataTransfer.files);
      }
    },
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
      if (event.clipboardData.files.length > 0) {
        event.preventDefault();
        pick(event.clipboardData.files);
      }
    },
    button: (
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
          disabled={disabled}
          onChange={(event) => {
            if (event.target.files !== null) {
              pick(event.target.files);
            }

            event.target.value = "";
          }}
        />
      </label>
    ),
  };
};

const fitDraft = (field: HTMLTextAreaElement) => {
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
};

export const useComposerSize = (ref: RefObject<HTMLTextAreaElement | null>, text: string) => {
  useLayoutEffect(() => {
    const field = ref.current;

    if (field && !CSS.supports("field-sizing", "content")) {
      fitDraft(field);
    }
  }, [ref, text]);

  useLayoutEffect(() => {
    const field = ref.current;

    if (!field || CSS.supports("field-sizing", "content")) {
      return;
    }

    let width = field.clientWidth;

    const observer = new ResizeObserver(() => {
      if (field.clientWidth !== width) {
        width = field.clientWidth;
        fitDraft(field);
      }
    });

    observer.observe(field);

    return () => observer.disconnect();
  }, [ref]);
};

export const Strip = ({
  held,
  onRemove,
}: {
  held: ReadonlyArray<Attached>;
  onRemove: (id: string) => void;
}) => {
  const [preview, setPreview] = useState<string>();
  const index = held.findIndex((item) => item.id === preview);
  const item = held[index];

  return held.length === 0 ? null : (
    <div className="prompt-images">
      {held.map((each) => (
        <figure
          key={each.id}
          data-state={
            each.failed === undefined ? (each.file === undefined ? "uploading" : "ready") : "failed"
          }
          title={each.failed ?? each.name}
        >
          <button
            type="button"
            className="preview-attachment pressable"
            aria-label={`Preview ${each.name}`}
            onClick={() => setPreview(each.id)}
          >
            {each.kind === "video" ? (
              <video src={each.preview} muted playsInline preload="metadata" />
            ) : (
              <img src={each.preview} alt={each.name} />
            )}
          </button>
          <button
            type="button"
            className="remove-attachment pressable"
            aria-label={`Remove ${each.name}`}
            onClick={() => onRemove(each.id)}
          >
            <Icon name="x" size={11} />
          </button>
        </figure>
      ))}
      {item === undefined ? null : (
        <Lightbox
          src={item.preview}
          name={item.name}
          video={item.kind === "video"}
          previous={index > 0 ? () => setPreview(held[index - 1]?.id) : undefined}
          next={index + 1 < held.length ? () => setPreview(held[index + 1]?.id) : undefined}
          onClose={() => setPreview(undefined)}
        />
      )}
    </div>
  );
};

const RECORDING_TYPES = ["video/webm", "video/mp4"];

const captureStream = async () => {
  try {
    return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch {
    return navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  }
};

export const useRecorder = (onClip: (picked: Picked) => void) => {
  const [recorder, setRecorder] = useState<MediaRecorder>();

  const clip = useRef(onClip);

  useEffect(() => {
    clip.current = onClip;
  }, [onClip]);

  const start = async () => {
    const stream = await captureStream();

    const chunks: Array<Blob> = [];

    const type = RECORDING_TYPES.find((each) => MediaRecorder.isTypeSupported(each));

    const made = new MediaRecorder(stream, type === undefined ? {} : { mimeType: type });

    made.addEventListener("dataavailable", (event) => chunks.push(event.data));
    made.addEventListener("stop", () => {
      for (const track of stream.getTracks()) {
        track.stop();
      }

      const kind = baseType(made.mimeType) || "video/webm";

      clip.current({
        blob: new Blob(chunks, { type: kind }),
        name: `Recording.${kind === "video/mp4" ? "mp4" : "webm"}`,
      });
      setRecorder(undefined);
    });

    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (made.state !== "inactive") {
          made.stop();
        }
      });
    }

    made.start(1000);
    setRecorder(made);
  };

  return {
    recording: recorder !== undefined,
    start,
    stop: () => recorder?.stop(),
  };
};
