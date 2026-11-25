import { useEffect, useRef, useState } from "react";
import type { Tile } from "../files/media.ts";
import { baseType, kindOf, MAX_FILES, MAX_IMAGES } from "../files/media.ts";
import type { Endpoint } from "../protocol/client.ts";
import { fileUrl, upload } from "../protocol/client.ts";
import { Icon } from "./icon.tsx";
import "./tiles.css";

export const Tiles = ({
  endpoint,
  files,
  onOpen,
}: {
  endpoint: Endpoint;
  files: ReadonlyArray<Tile>;
  onOpen: (src: string) => void;
}) => (
  <div className="attachments">
    {files.map((tile) => {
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
              onClick={() => onOpen(src)}
            >
              <img src={src} alt={tile.name} loading="lazy" />
            </button>
          )}
          <figcaption>{tile.name}</figcaption>
        </figure>
      );
    })}
  </div>
);

export const Lightbox = ({ src, onClose }: { src: string; onClose: () => void }) => {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <img src={src} alt="" />
    </div>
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

export const useAttachments = (endpoint: Endpoint) => {
  const [held, setHeld] = useState<ReadonlyArray<Attached>>([]);

  const settle = (id: string, change: Partial<Attached>) =>
    setHeld((now) => now.map((each) => (each.id === id ? { ...each, ...change } : each)));

  const add = (picked: ReadonlyArray<Picked>) => {
    const refused = refusalOf(picked, held);

    if (refused !== undefined) {
      return refused;
    }

    const added = picked.map(({ blob, name }) => {
      const each: Attached = {
        id: crypto.randomUUID(),
        name,
        kind: kindOf(blob.type) ?? "image",
        preview: URL.createObjectURL(blob),
        blob,
      };

      return { each, blob };
    });

    setHeld((now) => [...now, ...added.map(({ each }) => each)]);

    for (const { each, blob } of added) {
      void (async () => {
        try {
          settle(each.id, { file: (await upload(endpoint, blob, each.name)).file });
        } catch (error) {
          settle(each.id, { failed: error instanceof Error ? error.message : String(error) });
        }
      })();
    }

    return undefined;
  };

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

  const remove = (id: string) => setHeld((now) => now.filter((each) => each.id !== id));

  const files = held.flatMap((each) => (each.file === undefined ? [] : [each.file]));

  const over =
    held.length > MAX_FILES
      ? `A message takes at most ${MAX_FILES} files. Remove ${held.length - MAX_FILES} to send.`
      : undefined;

  return {
    held,
    add,
    restore,
    remove,
    clear: () => setHeld([]),
    files,
    failure: held.find((each) => each.failed !== undefined)?.failed ?? over,
    ready: over === undefined && held.every((each) => each.file !== undefined),
  };
};

export const Strip = ({
  held,
  onRemove,
}: {
  held: ReadonlyArray<Attached>;
  onRemove: (id: string) => void;
}) =>
  held.length === 0 ? null : (
    <div className="prompt-images">
      {held.map((each) => (
        <figure
          key={each.id}
          data-state={
            each.failed === undefined ? (each.file === undefined ? "uploading" : "ready") : "failed"
          }
          title={each.failed ?? each.name}
        >
          {each.kind === "video" ? (
            <video src={each.preview} muted playsInline preload="metadata" />
          ) : (
            <img src={each.preview} alt={each.name} />
          )}
          <button
            type="button"
            className="pressable"
            aria-label={`Remove ${each.name}`}
            onClick={() => onRemove(each.id)}
          >
            <Icon name="x" size={11} />
          </button>
        </figure>
      ))}
    </div>
  );

const RECORDING_TYPES = ["video/webm", "video/mp4"];

const captureStream = async () =>
  navigator.mediaDevices
    .getDisplayMedia({ video: true, audio: false })
    .catch(async () => navigator.mediaDevices.getUserMedia({ video: true, audio: true }));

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
