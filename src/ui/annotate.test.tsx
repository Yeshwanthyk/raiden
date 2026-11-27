import { Option } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ElementTarget, PreviewAnnotation } from "./annotate.ts";
import {
  ANNOTATE_BRIDGE,
  annotationsMessage,
  decodeBridgeMessage,
  draftFromTarget,
  mergeDraft,
  pageDraft,
  pinsOf,
  targetLabel,
} from "./annotate.ts";
import { Preview } from "./preview.tsx";

const SAMPLE_TARGET: ElementTarget = {
  selector: 'button[data-testid="save"]',
  tag: "button",
  role: "button",
  name: "Save changes",
  text: "Save changes",
  path: "/settings?tab=profile",
  rect: { x: 24, y: 120, width: 140, height: 40 },
  viewport: { width: 390, height: 844 },
};

const annotation = (overrides: Partial<PreviewAnnotation> = {}) =>
  ({
    id: "a1",
    port: "5173",
    device: "phone",
    path: "/settings?tab=profile",
    selector: 'button[data-testid="save"]',
    tag: "button",
    label: '<button> "Save changes"',
    text: "Save changes",
    viewport: { width: 390, height: 844 },
    note: "Make full width on mobile",
    ...overrides,
  }) satisfies PreviewAnnotation;

describe("preview annotate protocol and formatting", () => {
  it("decodes valid bridge messages and rejects untrusted shapes", () => {
    expect(
      Option.isSome(
        decodeBridgeMessage({
          source: ANNOTATE_BRIDGE,
          type: "ready",
          path: "/dashboard",
          title: "App",
          viewport: { width: 1280, height: 800 },
        }),
      ),
    ).toBe(true);

    expect(
      Option.isSome(
        decodeBridgeMessage({
          source: ANNOTATE_BRIDGE,
          type: "picked",
          target: SAMPLE_TARGET,
        }),
      ),
    ).toBe(true);

    expect(
      Option.isSome(
        decodeBridgeMessage({
          source: ANNOTATE_BRIDGE,
          type: "pin-click",
          id: "a1",
        }),
      ),
    ).toBe(true);

    expect(
      Option.isSome(
        decodeBridgeMessage({
          source: "other-origin",
          type: "ready",
          path: "/",
          title: "",
          viewport: { width: 100, height: 100 },
        }),
      ),
    ).toBe(false);

    expect(Option.isSome(decodeBridgeMessage({ source: ANNOTATE_BRIDGE, type: "picked" }))).toBe(
      false,
    );
  });

  it("builds readable labels and drafts for elements and pages", () => {
    expect(targetLabel(SAMPLE_TARGET)).toBe('<button> "Save changes"');
    expect(targetLabel({ ...SAMPLE_TARGET, name: undefined, text: undefined })).toBe("<button>");

    const picked = draftFromTarget("5173", "phone", SAMPLE_TARGET);

    expect(picked.selector).toBe('button[data-testid="save"]');
    expect(picked.label).toBe('<button> "Save changes"');

    const page = pageDraft("5173", "desktop", "/billing", { width: 1200, height: 800 });

    expect(page.selector).toBeUndefined();
    expect(page.label).toBe("Page (/billing)");
  });

  it("maps pins for the active port and skips page-level notes", () => {
    const pins = pinsOf(
      [
        annotation({ id: "a1", port: "5173" }),
        annotation({ id: "a2", port: "5173", selector: undefined, label: "Page (/)" }),
        annotation({ id: "a3", port: "3000", selector: "#hero" }),
        annotation({ id: "a4", port: "5173", selector: "main > h1" }),
      ],
      "5173",
      "a4",
    );

    expect(pins).toStrictEqual([
      {
        id: "a1",
        index: 1,
        selector: 'button[data-testid="save"]',
        path: "/settings?tab=profile",
        selected: false,
      },
      {
        id: "a4",
        index: 4,
        selector: "main > h1",
        path: "/settings?tab=profile",
        selected: true,
      },
    ]);
  });

  it("formats collected annotations for chat and merges into an existing draft", () => {
    const message = annotationsMessage([
      annotation(),
      annotation({
        id: "a2",
        selector: undefined,
        tag: undefined,
        label: "Page (/settings?tab=profile)",
        viewport: undefined,
        note: "Increase spacing above the footer",
      }),
    ]);

    expect(message).toBe(
      [
        "Preview feedback (2 annotations, port 5173, phone viewport). Address each:",
        "",
        '1. /settings?tab=profile — `<button> "Save changes"` (`button[data-testid="save"]`) [390×844]',
        "Make full width on mobile",
        "",
        "2. /settings?tab=profile — Page (/settings?tab=profile)",
        "Increase spacing above the footer",
      ].join("\n"),
    );

    expect(mergeDraft("", message)).toBe(message);
    expect(mergeDraft("Also fix dark mode  ", message)).toBe(`Also fix dark mode\n\n${message}`);
  });

  it("renders the collected annotations tray with Add to chat and Send actions", () => {
    const html = renderToStaticMarkup(
      <Preview
        endpoint={{ base: "http://raiden.test", headers: {}, session: "s1" }}
        servers={[{ port: 5173, command: "pnpm dev", state: "serving", tail: [] }]}
        annotations={[annotation()]}
        onAnnotationsChange={() => undefined}
        onAddToChat={() => undefined}
        onSendFeedback={async () => undefined}
      />,
    );

    expect(html).toContain("1 annotation");
    expect(html).toContain("Make full width on mobile");
    expect(html).toContain("Add to chat");
    expect(html).toContain("Send");
    expect(html).toContain("Clear");
  });
});
