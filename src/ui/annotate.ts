import { Schema } from "effect";

export const ANNOTATE_HOST = "raiden-preview-host" as const;

export const ANNOTATE_BRIDGE = "raiden-preview-bridge" as const;

const Viewport = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
});

const Rect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});

export const ElementTarget = Schema.Struct({
  selector: Schema.String,
  tag: Schema.String,
  role: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  path: Schema.String,
  rect: Rect,
  viewport: Viewport,
});

export type ElementTarget = typeof ElementTarget.Type;

export const BridgeMessage = Schema.Union([
  Schema.Struct({
    source: Schema.Literal(ANNOTATE_BRIDGE),
    type: Schema.Literal("ready"),
    path: Schema.String,
    title: Schema.String,
    viewport: Viewport,
  }),
  Schema.Struct({
    source: Schema.Literal(ANNOTATE_BRIDGE),
    type: Schema.Literal("picked"),
    target: ElementTarget,
  }),
  Schema.Struct({
    source: Schema.Literal(ANNOTATE_BRIDGE),
    type: Schema.Literal("pin-click"),
    id: Schema.String,
  }),
  Schema.Struct({
    source: Schema.Literal(ANNOTATE_BRIDGE),
    type: Schema.Literal("escape"),
  }),
]);

export type BridgeMessage = typeof BridgeMessage.Type;

export const decodeBridgeMessage = Schema.decodeUnknownOption(BridgeMessage);

export type PreviewDevice = "desktop" | "phone";

export type PreviewAnnotation = {
  readonly id: string;
  readonly port: string;
  readonly device: PreviewDevice;
  readonly path: string;
  readonly selector: string | undefined;
  readonly tag: string | undefined;
  readonly label: string;
  readonly text: string | undefined;
  readonly viewport: typeof Viewport.Type | undefined;
  readonly note: string;
};

export type AnnotationDraft = Omit<PreviewAnnotation, "id" | "note">;

export type PinSpec = {
  readonly id: string;
  readonly index: number;
  readonly selector: string;
  readonly path: string;
  readonly selected: boolean;
};

const LABEL_CHARS = 48;

const clip = (value: string, max: number) => {
  const clean = value.replaceAll(/\s+/gu, " ").trim();

  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

export const targetLabel = (target: ElementTarget) => {
  const hint = clip(target.name ?? target.text ?? "", LABEL_CHARS);

  return hint === "" ? `<${target.tag}>` : `<${target.tag}> "${hint}"`;
};

export const draftFromTarget = (port: string, device: PreviewDevice, target: ElementTarget) =>
  ({
    port,
    device,
    path: target.path,
    selector: target.selector,
    tag: target.tag,
    label: targetLabel(target),
    text: target.text,
    viewport: target.viewport,
  }) satisfies AnnotationDraft;

export const pageDraft = (
  port: string,
  device: PreviewDevice,
  path: string,
  viewport: typeof Viewport.Type | undefined,
) =>
  ({
    port,
    device,
    path,
    selector: undefined,
    tag: undefined,
    label: `Page (${path})`,
    text: undefined,
    viewport,
  }) satisfies AnnotationDraft;

export const pinsOf = (
  annotations: ReadonlyArray<PreviewAnnotation>,
  port: string,
  selectedId: string | undefined,
) => {
  const pins: Array<PinSpec> = [];

  for (const [index, each] of annotations.entries()) {
    if (each.port === port && each.selector !== undefined) {
      pins.push({
        id: each.id,
        index: index + 1,
        selector: each.selector,
        path: each.path,
        selected: each.id === selectedId,
      });
    }
  }

  return pins;
};

export const annotationsMessage = (annotations: ReadonlyArray<PreviewAnnotation>) => {
  const ports = new Set(annotations.map((each) => each.port));

  const devices = new Set(annotations.map((each) => each.device));

  const scope = [
    `${annotations.length} ${annotations.length === 1 ? "annotation" : "annotations"}`,
    ...(ports.size === 1 ? [`port ${annotations[0]?.port ?? ""}`] : []),
    ...(devices.size === 1
      ? [annotations[0]?.device === "phone" ? "phone viewport" : "desktop viewport"]
      : []),
  ].join(", ");

  const items = annotations.map((each, index) => {
    const where =
      each.selector === undefined
        ? `${each.path} — ${each.label}`
        : `${each.path} — \`${each.label}\` (\`${each.selector}\`)`;

    const size =
      each.viewport === undefined ? "" : ` [${each.viewport.width}×${each.viewport.height}]`;

    const portNote = ports.size > 1 ? ` (:${each.port})` : "";

    return `${index + 1}. ${where}${portNote}${size}\n${each.note.trim()}`;
  });

  return `Preview feedback (${scope}). Address each:\n\n${items.join("\n\n")}`;
};

export const mergeDraft = (existing: string, addition: string) => {
  const trimmed = existing.trimEnd();

  return trimmed === "" ? addition : `${trimmed}\n\n${addition}`;
};
