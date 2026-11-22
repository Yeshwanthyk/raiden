import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import type { ImageLimits, ImageProcessor } from "@earendil-works/pi-durable/tools";
import { filesBlock, IMAGE_BUDGET } from "./media.ts";
import type { Tile } from "./media.ts";

export type Original = { readonly tile: Tile; readonly bytes: Uint8Array };

export const limitsFor = (images: number) =>
  ({
    ...DEFAULT_IMAGE_LIMITS,
    maxBytes: Math.min(
      DEFAULT_IMAGE_LIMITS.maxBytes,
      Math.floor(IMAGE_BUDGET / Math.max(1, images)),
    ),
  }) satisfies ImageLimits;

const VIDEO_NOTE =
  "The user attached a video. You can't see it; it plays for the user in the transcript.";

export const userInput = async (
  text: string,
  originals: ReadonlyArray<Original>,
  processor: ImageProcessor,
) => {
  const limits = limitsFor(originals.filter((original) => original.tile.kind !== "video").length);

  const fitted = await Promise.all(
    originals.map(async (original) =>
      original.tile.kind === "video"
        ? ({ kind: "omitted", note: VIDEO_NOTE } as const)
        : fitImage(original.bytes, original.tile.type, limits, processor),
    ),
  );

  const notes = fitted.flatMap((each) => (each.kind === "fitted" ? each.notes : [each.note]));

  const images = fitted.flatMap((each) => (each.kind === "fitted" ? [each.image] : []));

  const block = filesBlock(
    originals.map((original) => original.tile),
    notes,
  );

  const head = text.trim() === "" ? block : `${text.trim()}\n\n${block}`;

  const input: Array<TextContent | ImageContent> = [{ type: "text", text: head }, ...images];

  return input;
};
