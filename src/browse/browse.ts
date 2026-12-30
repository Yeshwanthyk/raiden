import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { Effect, Layer, Option, Result, Schedule, Schema } from "effect";
import { openEdge } from "../core/edge.ts";
import { fileTag } from "../files/media.ts";
import type { Capture as Stored } from "../files/store.ts";
import { PREVIEW_PARAM } from "../session/preview.ts";
import { BrowserFailed, BrowserSlow, Empty, STEP_MS, connect, timed } from "./cdp.ts";
import type { Cdp, Page } from "./cdp.ts";
import { AxTree, snapshotOf } from "./snapshot.ts";
import {
  MAX_ACTIONS,
  MAX_WAIT_MS,
  PublicUrl,
  clipTimings,
  decodeBrowseArgs,
  describe,
  keyPressOf,
  refOf,
  targetName,
  withoutToken,
} from "./steps.ts";
import type { Action, BrowseArgs, KeyPress, Target } from "./steps.ts";

const LAUNCH_MS = 45_000;

const KEEP_ALIVE_MS = 600_000;

const VIEW_LINK_MS = 60_000;

const LOAD_MS = 30_000;

const SETTLE_MS = 5000;

const AFTER_INPUT_MS = 250;

const POLL_MS = 200;

const HOLD_MS = 1000;

const ENCODE_MS = 90_000;

const MAX_FRAMES = 150;

const SLICE = 512 * 1024;

const VIEWPORT = { width: 1280, height: 900 } as const;

export class NoBrowser extends Schema.TaggedError<NoBrowser>()("NoBrowser", {
  said: Schema.String,
}) {
  get reason() {
    return `raiden couldn't start a browser (${this.said}). Browsing works on a deployed stage; local pnpm dev can't hold Browser Run's socket.`;
  }
}

export class NoPreview extends Schema.TaggedError<NoPreview>()("NoPreview", {}) {
  get reason() {
    return "This stage has no preview host, so browse can open only public URLs here.";
  }
}

export class NoPage extends Schema.TaggedError<NoPage>()("NoPage", {}) {
  get reason() {
    return "No page is open; give a target to open one.";
  }
}

export class PageGone extends Schema.TaggedError<PageGone>()("PageGone", {}) {
  get reason() {
    return "That page has closed. Ask raiden to open it again.";
  }
}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  element: Schema.String,
}) {
  get reason() {
    return `Nothing on the page matches ${this.element}.`;
  }
}

export class StaleRef extends Schema.TaggedError<StaleRef>()("StaleRef", { ref: Schema.String }) {
  get reason() {
    return `${this.ref} is not a ref on the current page; take a new snapshot and use its refs.`;
  }
}

export class BadArgs extends Schema.TaggedError<BadArgs>()("BadArgs", { said: Schema.String }) {
  get reason() {
    return `The browse arguments don't fit: ${this.said}`;
  }
}

export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  index: Schema.Number,
  what: Schema.String,
  said: Schema.String,
}) {
  get reason() {
    return `Step ${this.index + 1} (${this.what}) failed: ${this.said}`;
  }
}

const Created = Schema.Struct({ targetId: Schema.String });

const Targets = Schema.Struct({
  targetInfos: Schema.Array(Schema.Struct({ targetId: Schema.String, type: Schema.String })),
});

const Attached = Schema.Struct({ sessionId: Schema.String });

const Navigated = Schema.Struct({ errorText: Schema.optional(Schema.String) });

const FrameTree = Schema.Struct({
  frameTree: Schema.Struct({ frame: Schema.Struct({ loaderId: Schema.String }) }),
});

const Evaluated = Schema.Struct({
  result: Schema.Struct({
    value: Schema.optional(Schema.Unknown),
    objectId: Schema.optional(Schema.String),
  }),
  exceptionDetails: Schema.optional(
    Schema.Struct({
      text: Schema.String,
      exception: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.String) })),
    }),
  ),
});

const Described = Schema.Struct({ node: Schema.Struct({ backendNodeId: Schema.Number }) });

const Resolved = Schema.Struct({
  object: Schema.Struct({ objectId: Schema.optional(Schema.String) }),
});

const Quads = Schema.Struct({ quads: Schema.Array(Schema.Array(Schema.Number)) });

const Shot = Schema.Struct({ data: Schema.String });

const ScreencastFrame = Schema.Struct({
  data: Schema.String,
  sessionId: Schema.Number,
  metadata: Schema.Struct({ timestamp: Schema.optional(Schema.Number) }),
});

const Seen = Schema.Struct({ title: Schema.String, url: Schema.String });

const Encoded = Schema.Struct({ type: Schema.String, chars: Schema.Number, size: Schema.Number });

const SELECT_ALL =
  "function () { if (typeof this.select === 'function') { this.select(); return; } const range = document.createRange(); range.selectNodeContents(this); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }";

const ENCODER = `(async () => {
  const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].filter((type) => MediaRecorder.isTypeSupported(type));
  if (types.length === 0) return { type: "", chars: 0, size: 0 };
  const images = await Promise.all(window.F.map(([data]) => createImageBitmap(new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type: "image/jpeg" }))));
  const canvas = document.createElement("canvas");
  canvas.width = images[0].width;
  canvas.height = images[0].height;
  const draw = canvas.getContext("2d");
  draw.drawImage(images[0], 0, 0);
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: types[0], videoBitsPerSecond: 2500000 });
  const chunks = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const stopped = new Promise((done) => { recorder.onstop = done; });
  recorder.start();
  for (let index = 0; index < images.length; index += 1) {
    draw.drawImage(images[index], 0, 0);
    await new Promise((done) => setTimeout(done, window.F[index][1]));
  }
  recorder.stop();
  await stopped;
  const bytes = new Uint8Array(await new Blob(chunks, { type: "video/webm" }).arrayBuffer());
  let text = "";
  for (let index = 0; index < bytes.length; index += 32768) text += String.fromCharCode(...bytes.subarray(index, index + 32768));
  window.V = btoa(text);
  return { type: types[0], chars: window.V.length, size: bytes.length };
})()`;

export type Browsing = {
  readonly browser: Pick<BrowserRun, "launch" | "connectSession" | "getLiveView">;
  readonly preview: (port: number, path: string) => Promise<string | undefined>;
  readonly fileFor: (callId: string) => Promise<string>;
  readonly save: (file: string, capture: Stored) => Promise<void>;
  readonly processor: ImageProcessor;
  readonly keep: (seat: Seat) => void;
};

const Seat = Schema.Struct({
  session: Schema.optional(Schema.String),
  target: Schema.optional(Schema.String),
  url: Schema.optional(PublicUrl),
  viewport: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
});

export type Seat = typeof Seat.Type;

export const decodeSeat = Schema.decodeUnknownOption(Seat);

type Viewport = Seat["viewport"];

type Held = {
  session: string | undefined;
  target: string | undefined;
  url: string | undefined;
  viewport: Viewport;
  refs: { readonly loader: string; readonly nodes: ReadonlyMap<string, number> } | undefined;
};

type Opened = { readonly cdp: Cdp; readonly page: Page };

type Frame = { readonly data: string; readonly at: number };

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

const scrub = (text: string) =>
  text.replaceAll(new RegExp(`${PREVIEW_PARAM}=[^&\\s"'<>]+`, "gu"), `${PREVIEW_PARAM}=…`);

const evaluated = <S extends Schema.Decoder<unknown>>(
  page: Page,
  schema: S,
  expression: string,
  ms = STEP_MS,
) =>
  page
    .send(
      Evaluated,
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      ms,
    )
    .pipe(
      Effect.flatMap((answer) =>
        answer.exceptionDetails === undefined
          ? Option.match(Schema.decodeUnknownOption(schema)(answer.result.value), {
              onNone: () =>
                Effect.fail(
                  new BrowserFailed({ said: "the page answered in a shape raiden can't read" }),
                ),
              onSome: (value) => Effect.succeed(value),
            })
          : Effect.fail(
              new BrowserFailed({
                said:
                  answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text,
              }),
            ),
      ),
    );

const until = <E>(what: string, ms: number, check: Effect.Effect<boolean, E>) =>
  check.pipe(
    Effect.repeat({ until: (done: boolean) => done, schedule: Schedule.spaced(POLL_MS) }),
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () => Effect.fail(new BrowserSlow({ what, ms })),
    }),
  );

const settle = (page: Page, ms: number) =>
  until(
    "Loading the page",
    ms,
    evaluated(page, Schema.String, "document.readyState").pipe(
      Effect.map((state) => state === "complete"),
      Effect.orElseSucceed(() => false),
    ),
  ).pipe(Effect.ignore);

const loaderOf = (page: Page) =>
  page
    .send(FrameTree, "Page.getFrameTree")
    .pipe(Effect.map((tree) => tree.frameTree.frame.loaderId));

const attach = (cdp: Cdp, targetId: string, viewport: Viewport) =>
  Effect.gen(function* () {
    const attached = yield* cdp.browser.send(Attached, "Target.attachToTarget", {
      targetId,
      flatten: true,
    });

    const page = cdp.page(attached.sessionId);

    yield* page.send(Empty, "Page.enable");
    yield* page.send(Empty, "Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    return page;
  });

const again = (host: Browsing, held: Held) =>
  Effect.gen(function* () {
    const { session, target } = held;

    if (session === undefined || target === undefined) {
      return yield* new NoPage();
    }

    const connection = yield* timed("Reconnecting to the browser", STEP_MS, () =>
      host.browser.connectSession(session),
    );

    const cdp = yield* connect(connection.webSocket);

    const page = yield* attach(cdp, target, held.viewport).pipe(
      Effect.onError(() => Effect.sync(cdp.close)),
    );

    return { cdp, page } satisfies Opened;
  });

const starterTab = (cdp: Cdp) =>
  Effect.gen(function* () {
    const { targetInfos } = yield* cdp.browser.send(Targets, "Target.getTargets");

    return (
      targetInfos.find(({ type }) => type === "page") ??
      (yield* cdp.browser.send(Created, "Target.createTarget", { url: "about:blank" }))
    );
  });

const fresh = (host: Browsing, held: Held) =>
  Effect.gen(function* () {
    const connection = yield* timed("Starting the browser", LAUNCH_MS, () =>
      host.browser.launch({ keepAlive: KEEP_ALIVE_MS }),
    ).pipe(Effect.mapError((error) => new NoBrowser({ said: error.reason })));

    const cdp = yield* connect(connection.webSocket).pipe(
      Effect.mapError((error) => new NoBrowser({ said: error.reason })),
    );

    const opened = yield* Effect.gen(function* () {
      const { targetId } = yield* starterTab(cdp);

      held.session = connection.sessionId;
      held.target = targetId;
      held.viewport = VIEWPORT;
      held.refs = undefined;

      const page = yield* attach(cdp, targetId, held.viewport);

      return { cdp, page } satisfies Opened;
    }).pipe(Effect.onError(() => Effect.sync(cdp.close)));

    return opened;
  });

const seat = (host: Browsing, held: Held, opening: boolean) =>
  again(host, held).pipe(
    Effect.catch(() =>
      Effect.gen(function* () {
        if (!opening) {
          return yield* new NoPage();
        }

        return yield* fresh(host, held);
      }),
    ),
  );

const keep = (host: Browsing, { session, target, url, viewport }: Held) =>
  Effect.sync(() => host.keep({ session, target, url, viewport }));

const nodeOfRef = (page: Page, held: Held, ref: string) =>
  Effect.gen(function* () {
    const loader = yield* loaderOf(page);

    const node = held.refs?.loader === loader ? held.refs.nodes.get(ref) : undefined;

    if (node === undefined) {
      return yield* new StaleRef({ ref });
    }

    return node;
  });

const nodeOfSelector = (page: Page, element: string) =>
  Effect.gen(function* () {
    const found = yield* page.send(Evaluated, "Runtime.evaluate", {
      expression: `document.querySelector(${JSON.stringify(element)})`,
    });

    if (found.exceptionDetails !== undefined) {
      return yield* new BrowserFailed({
        said: `${element} is neither a ref like e3 nor a valid CSS selector`,
      });
    }

    const objectId = found.result.objectId;

    if (objectId === undefined) {
      return yield* new NotFound({ element });
    }

    const described = yield* page.send(Described, "DOM.describeNode", { objectId });

    return described.node.backendNodeId;
  });

const nodeOf = (page: Page, held: Held, element: string) =>
  Effect.gen(function* () {
    const ref = refOf(element);

    if (Option.isSome(ref)) {
      return yield* nodeOfRef(page, held, ref.value);
    }

    return yield* nodeOfSelector(page, element);
  });

const centerOf = (quad: ReadonlyArray<number>) => {
  const xs = quad.filter((_, index) => index % 2 === 0);

  const ys = quad.filter((_, index) => index % 2 === 1);

  return {
    x: xs.reduce((sum, each) => sum + each, 0) / xs.length,
    y: ys.reduce((sum, each) => sum + each, 0) / ys.length,
  };
};

const afterInput = (page: Page) =>
  Effect.sleep(AFTER_INPUT_MS).pipe(Effect.andThen(settle(page, SETTLE_MS)));

const click = (page: Page, node: number) =>
  Effect.gen(function* () {
    yield* page.send(Empty, "DOM.scrollIntoViewIfNeeded", { backendNodeId: node });

    const { quads } = yield* page.send(Quads, "DOM.getContentQuads", { backendNodeId: node });

    const quad = quads[0];

    if (quad === undefined || quad.length < 8) {
      return yield* new BrowserFailed({ said: "the element has no visible box to click" });
    }

    const { x, y } = centerOf(quad);

    yield* page.send(Empty, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    yield* page.send(Empty, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    yield* page.send(Empty, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  });

const press = (page: Page, key: KeyPress) =>
  Effect.gen(function* () {
    const base = {
      key: key.key,
      code: key.code,
      windowsVirtualKeyCode: key.keyCode,
      modifiers: key.modifiers,
    };

    yield* page.send(
      Empty,
      "Input.dispatchKeyEvent",
      key.text === ""
        ? { ...base, type: "rawKeyDown" }
        : { ...base, type: "keyDown", text: key.text },
    );
    yield* page.send(Empty, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  });

const keyFor = (spec: string) =>
  Effect.fromOption(keyPressOf(spec), () => new BadArgs({ said: `${spec} is not a key` }));

const fill = (page: Page, node: number, text: string) =>
  Effect.gen(function* () {
    yield* page.send(Empty, "DOM.focus", { backendNodeId: node });

    const resolved = yield* page.send(Resolved, "DOM.resolveNode", { backendNodeId: node });

    const objectId = resolved.object.objectId;

    if (objectId !== undefined) {
      yield* page.send(Empty, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: SELECT_ALL,
      });
    }

    if (text === "") {
      yield* press(page, yield* keyFor("Delete"));

      return;
    }

    yield* page.send(Empty, "Input.insertText", { text });
  });

const snapshot = (page: Page, held: Held) =>
  Effect.gen(function* () {
    const tree = yield* page.send(AxTree, "Accessibility.getFullAXTree");

    const taken = snapshotOf(tree.nodes);

    held.refs = { loader: yield* loaderOf(page), nodes: taken.refs };

    return taken.text;
  });

const waitForElement = (page: Page, held: Held, element: string) =>
  Option.isSome(refOf(element))
    ? nodeOf(page, held, element).pipe(Effect.asVoid)
    : until(
        `Waiting for ${element}`,
        MAX_WAIT_MS,
        evaluated(
          page,
          Schema.Boolean,
          `document.querySelector(${JSON.stringify(element)}) !== null`,
        ).pipe(Effect.orElseSucceed(() => false)),
      ).pipe(Effect.asVoid);

const waitForText = (page: Page, text: string) =>
  until(
    `Waiting for the text ${JSON.stringify(text)}`,
    MAX_WAIT_MS,
    evaluated(
      page,
      Schema.Boolean,
      `(document.body?.innerText ?? "").includes(${JSON.stringify(text)})`,
    ).pipe(Effect.orElseSucceed(() => false)),
  ).pipe(Effect.asVoid);

const nothing = Effect.succeed(Option.none<string>());

const step = (page: Page, held: Held, action: Action) => {
  switch (action.do) {
    case "click":
      return nodeOf(page, held, action.element).pipe(
        Effect.flatMap((node) => click(page, node)),
        Effect.andThen(afterInput(page)),
        Effect.andThen(nothing),
      );
    case "fill":
      return nodeOf(page, held, action.element).pipe(
        Effect.flatMap((node) => fill(page, node, action.text)),
        Effect.andThen(nothing),
      );
    case "press":
      return Effect.gen(function* () {
        const key = yield* keyFor(action.key);

        if (action.element !== undefined) {
          yield* page.send(Empty, "DOM.focus", {
            backendNodeId: yield* nodeOf(page, held, action.element),
          });
        }

        yield* press(page, key);
        yield* afterInput(page);

        return Option.none<string>();
      });
    case "waitFor":
      return (
        "element" in action
          ? waitForElement(page, held, action.element)
          : "text" in action
            ? waitForText(page, action.text)
            : Effect.sleep(action.ms)
      ).pipe(Effect.andThen(nothing));
    case "scroll":
      return (
        "element" in action
          ? nodeOf(page, held, action.element).pipe(
              Effect.flatMap((node) =>
                page.send(Empty, "DOM.scrollIntoViewIfNeeded", { backendNodeId: node }),
              ),
            )
          : evaluated(page, Schema.Boolean, `scrollBy(${action.x ?? 0}, ${action.y}); true`)
      ).pipe(Effect.andThen(nothing));
    case "viewport":
      return page
        .send(Empty, "Emulation.setDeviceMetricsOverride", {
          width: action.width,
          height: action.height,
          deviceScaleFactor: 1,
          mobile: false,
        })
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              held.viewport = { width: action.width, height: action.height };
            }),
          ),
          Effect.andThen(nothing),
        );
    case "snapshot":
      return snapshot(page, held).pipe(Effect.map(Option.some));
  }
};

const run = (page: Page, held: Held, actions: ReadonlyArray<Action>) =>
  Effect.forEach(actions, (action, index) =>
    step(page, held, action).pipe(
      Effect.mapError(
        (error) => new StepFailed({ index, what: describe(action), said: error.reason }),
      ),
    ),
  ).pipe(Effect.map((said) => said.flatMap((each) => Option.toArray(each))));

const record = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    const frames: Array<Frame> = [];

    const stop = page.on(ScreencastFrame, "Page.screencastFrame", (frame) => {
      const kept = { data: frame.data, at: frame.metadata.timestamp ?? Date.now() / 1000 };

      if (frames.length < MAX_FRAMES) {
        frames.push(kept);
      } else {
        frames[frames.length - 1] = kept;
      }

      page.fire("Page.screencastFrameAck", { sessionId: frame.sessionId });
    });

    yield* page
      .send(Empty, "Page.startScreencast", {
        format: "jpeg",
        quality: 70,
        maxWidth: viewport.width,
        maxHeight: viewport.height,
        everyNthFrame: 1,
      })
      .pipe(Effect.onError(() => Effect.sync(stop)));

    return { frames, stop };
  });

const encode = (cdp: Cdp, frames: ReadonlyArray<Frame>) =>
  Effect.acquireUseRelease(
    cdp.browser.send(Created, "Target.createTarget", { url: "about:blank" }),
    (created) =>
      Effect.gen(function* () {
        const attached = yield* cdp.browser.send(Attached, "Target.attachToTarget", {
          targetId: created.targetId,
          flatten: true,
        });

        const encoder = cdp.page(attached.sessionId);

        const timings = clipTimings(frames.map((frame) => frame.at));

        yield* evaluated(encoder, Schema.Boolean, "window.F = []; true");
        yield* Effect.forEach(
          frames,
          (frame, index) =>
            evaluated(
              encoder,
              Schema.Boolean,
              `window.F.push([${JSON.stringify(frame.data)}, ${timings[index] ?? 40}]); true`,
            ),
          { discard: true },
        );

        const made = yield* evaluated(encoder, Encoded, ENCODER, ENCODE_MS);

        if (!made.type.startsWith("video/webm") || made.size === 0) {
          return yield* new BrowserFailed({ said: "the browser couldn't record a WebM video" });
        }

        const slices = yield* Effect.forEach(
          Array.from({ length: Math.ceil(made.chars / SLICE) }, (_, index) => index),
          (index) =>
            evaluated(
              encoder,
              Schema.String,
              `window.V.slice(${index * SLICE}, ${(index + 1) * SLICE})`,
            ),
        );

        return bytesOf(slices.join(""));
      }),
    (created) =>
      Effect.ignore(cdp.browser.send(Empty, "Target.closeTarget", { targetId: created.targetId })),
  );

const still = (page: Page) =>
  page
    .send(Shot, "Page.captureScreenshot", { format: "png" })
    .pipe(Effect.map((shot) => bytesOf(shot.data)));

const film = (opened: Opened, clip: { readonly frames: Array<Frame>; readonly stop: () => void }) =>
  Effect.gen(function* () {
    yield* Effect.sleep(HOLD_MS);
    clip.stop();
    yield* Effect.ignore(opened.page.send(Empty, "Page.stopScreencast"));

    if (clip.frames.length === 0) {
      const shot = yield* opened.page.send(Shot, "Page.captureScreenshot", {
        format: "jpeg",
        quality: 70,
      });

      clip.frames.push({ data: shot.data, at: Date.now() / 1000 });
    }

    const last = bytesOf(clip.frames.at(-1)?.data ?? "");

    const video = yield* encode(opened.cdp, clip.frames);

    return { video, last };
  });

const urlOf = (host: Browsing, target: Target) =>
  Schema.is(PublicUrl)(target)
    ? Effect.succeed(target)
    : timed("Opening a preview link", STEP_MS, () =>
        host.preview(target.port, target.path ?? "/"),
      ).pipe(
        Effect.flatMap((link) =>
          link === undefined ? Effect.fail(new NoPreview()) : Effect.succeed(link),
        ),
      );

const go = (page: Page, url: string, shown: string) =>
  Effect.gen(function* () {
    const went = yield* page.send(Navigated, "Page.navigate", { url }, LOAD_MS);

    if (went.errorText !== undefined && went.errorText !== "") {
      return yield* new BrowserFailed({ said: `couldn't open ${shown}: ${went.errorText}` });
    }

    yield* settle(page, LOAD_MS);
  });

const fitted = (host: Browsing, bytes: Uint8Array, type: "image/png" | "image/jpeg") =>
  timed("Preparing the image", STEP_MS, () =>
    fitImage(bytes, type, DEFAULT_IMAGE_LIMITS, host.processor),
  ).pipe(
    Effect.map((fit) => (fit.kind === "fitted" ? [fit.image] : [])),
    Effect.orElseSucceed(() => []),
  );

const kept = (host: Browsing, callId: string, capture: Stored) =>
  Effect.gen(function* () {
    const file = yield* timed("Naming the capture", STEP_MS, () => host.fileFor(callId));

    yield* timed("Saving the capture", STEP_MS, () => host.save(file, capture));

    return file;
  });

const captured = (
  host: Browsing,
  opened: Opened,
  clip: Option.Option<{ readonly frames: Array<Frame>; readonly stop: () => void }>,
  args: BrowseArgs,
  name: string,
  callId: string,
) =>
  Effect.gen(function* () {
    if (args.capture === "none") {
      return { lines: [], images: [] };
    }

    if (Option.isSome(clip)) {
      const { video, last } = yield* film(opened, clip.value);

      const file = yield* kept(host, callId, { bytes: video, type: "video/webm", name });

      return {
        lines: [
          fileTag({ kind: "video", file, type: "video/webm", name }),
          `Saved a ${clip.value.frames.length}-frame video of the session as file ${file}. The user sees it inline; you get its last frame.`,
        ],
        images: yield* fitted(host, last, "image/jpeg"),
      };
    }

    const png = yield* still(opened.page);

    const file = yield* kept(host, callId, { bytes: png, type: "image/png", name });

    return {
      lines: [
        fileTag({ kind: "screenshot", file, type: "image/png", name }),
        `Saved the screenshot as file ${file}. The user sees it inline.`,
      ],
      images: yield* fitted(host, png, "image/png"),
    };
  });

const browse = (host: Browsing, held: Held, args: BrowseArgs, callId: string) =>
  Effect.gen(function* () {
    const target = args.target;

    const url =
      target === undefined ? Option.none<string>() : Option.some(yield* urlOf(host, target));

    const actions = args.actions ?? [];

    return yield* Effect.acquireUseRelease(
      seat(host, held, target !== undefined),
      (opened) =>
        Effect.gen(function* () {
          const clip =
            args.capture === "video"
              ? Option.some(yield* record(opened.page, held.viewport))
              : Option.none();

          if (Option.isSome(url) && target !== undefined) {
            yield* go(opened.page, url.value, targetName(target));
          }

          const ran = yield* Effect.result(run(opened.page, held, actions));

          const seen = yield* evaluated(
            opened.page,
            Seen,
            "({ title: document.title, url: location.href })",
          );

          const name = withoutToken(seen.url);

          const isPublic =
            target === undefined ? held.url !== undefined : Schema.is(PublicUrl)(target);

          held.url = isPublic && Schema.is(PublicUrl)(seen.url) ? seen.url : undefined;

          const shown = yield* captured(host, opened, clip, args, name, callId);

          const done = Result.isFailure(ran) ? ran.failure.index : actions.length;

          const text = [
            ...shown.lines,
            `Page: ${JSON.stringify(seen.title)} at ${name}`,
            ...(actions.length === 0
              ? []
              : [
                  `Steps done: ${done}/${actions.length}`,
                  ...actions
                    .slice(0, done)
                    .map((action, index) => `${index + 1}. ${describe(action)}`),
                ]),
            ...(Result.isFailure(ran) ? [ran.failure.reason] : []),
            ...(Result.isSuccess(ran) ? ran.success : []),
          ].join("\n");

          const output: Array<TextContent | ImageContent> = [
            { type: "text", text: scrub(text) },
            ...shown.images,
          ];

          return { output, isError: Result.isFailure(ran) };
        }),
      (opened) => keep(host, held).pipe(Effect.andThen(Effect.sync(opened.cdp.close))),
    );
  });

const reopen = (host: Browsing, held: Held) =>
  Effect.gen(function* () {
    const { url } = held;

    if (url === undefined) {
      return yield* new PageGone();
    }

    const opened = yield* fresh(host, held);

    yield* go(opened.page, url, url).pipe(Effect.onError(() => Effect.sync(opened.cdp.close)));

    return opened;
  });

const view = (host: Browsing, held: Held) =>
  Effect.acquireUseRelease(
    again(host, held).pipe(Effect.catch(() => reopen(host, held))),
    () =>
      Effect.gen(function* () {
        const { session, target } = held;

        if (session === undefined || target === undefined) {
          return yield* new PageGone();
        }

        const link = yield* timed("Opening the page for you", STEP_MS, () =>
          host.browser.getLiveView(session, {
            mode: "full",
            targetId: target,
            expiresInMs: VIEW_LINK_MS,
          }),
        );

        return link.devtoolsFrontendUrl;
      }),
    (opened) => keep(host, held).pipe(Effect.andThen(Effect.sync(opened.cdp.close))),
  );

export const viewOnce = async (host: Browsing, held: Held) => {
  const edge = openEdge(Layer.empty);

  try {
    return await edge.runPromise(
      view(host, held).pipe(
        Effect.match({
          onSuccess: (url) => ({ url }),
          onFailure: (error) => ({ error: scrub(error.reason) }),
        }),
      ),
    );
  } finally {
    await edge.dispose();
  }
};

export const browseOnce = async (
  host: Browsing,
  held: Held,
  asked: ReturnType<typeof decodeBrowseArgs>,
  callId: string,
) => {
  const edge = openEdge(Layer.empty);

  try {
    return await edge.runPromise(
      Effect.fromResult(asked).pipe(
        Effect.mapError((issue) => new BadArgs({ said: issue.message })),
        Effect.flatMap((each) => browse(host, held, each, callId)),
        Effect.match({
          onSuccess: (done) => done,
          onFailure: (error) => ({
            output: [{ type: "text", text: scrub(error.reason) } as const],
            isError: true,
          }),
        }),
      ),
    );
  } finally {
    await edge.dispose();
  }
};

export const newSeat = (seat?: Seat) => {
  const held: Held = {
    session: seat?.session,
    target: seat?.target,
    url: seat?.url,
    viewport: seat?.viewport ?? VIEWPORT,
    refs: undefined,
  };

  return held;
};

export const isSeated = ({ session, target }: Held) =>
  session !== undefined && target !== undefined;

const ELEMENT = {
  type: "string",
  description: "A ref from the latest snapshot, such as e3, or a CSS selector.",
} as const;

type Property = {
  readonly type?: string;
  readonly description?: string;
  readonly maximum?: number;
};

const action = (
  name: string,
  properties: Readonly<Record<string, Property>>,
  required: ReadonlyArray<string>,
) => ({
  type: "object",
  properties: { do: { const: name }, ...properties },
  required: ["do", ...required],
  additionalProperties: false,
});

export const createBrowseTool = (host: Browsing, held = newSeat()) => {
  const registration: ToolRegistration = {
    name: "browse",
    description: [
      "Drive a real Chromium page and show the user what happened.",
      "target opens a page: a full http(s) URL, or {port, path} for a dev server running in the container.",
      "Leave target out to keep working on the page the last browse call left open.",
      `actions run in order (up to ${MAX_ACTIONS}): click, fill, press, waitFor, scroll, viewport, and snapshot, which lists the page's accessible elements with refs such as e3 for later actions in this call or the next.`,
      "Refs last until the page navigates; an element can also be a CSS selector.",
      "capture is screenshot (default, PNG), video (WebM of the whole call, up to 30 s), or none. The user sees captures inline; you get the image or the video's last frame and the file id.",
      "If a page needs the owner to sign in or pass a check, leave it open and ask the owner with browser: true. They do it in this browser, then you continue without a target. Never ask for or type their password.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        target: {
          anyOf: [
            { type: "string", description: "A full http:// or https:// URL." },
            {
              type: "object",
              properties: {
                port: { type: "integer", description: "The dev server's port in the container." },
                path: { type: "string", description: "The path to open, such as /settings." },
              },
              required: ["port"],
              additionalProperties: false,
            },
          ],
        },
        actions: {
          type: "array",
          maxItems: MAX_ACTIONS,
          items: {
            anyOf: [
              action("click", { element: ELEMENT }, ["element"]),
              action("fill", { element: ELEMENT, text: { type: "string" } }, ["element", "text"]),
              action(
                "press",
                {
                  key: {
                    type: "string",
                    description: "Enter, Tab, Escape, ArrowDown, a, Control+a…",
                  },
                  element: ELEMENT,
                },
                ["key"],
              ),
              action("waitFor", { element: ELEMENT }, ["element"]),
              action("waitFor", { text: { type: "string" } }, ["text"]),
              action("waitFor", { ms: { type: "integer", maximum: MAX_WAIT_MS } }, ["ms"]),
              action("scroll", { element: ELEMENT }, ["element"]),
              action("scroll", { x: { type: "integer" }, y: { type: "integer" } }, ["y"]),
              action("viewport", { width: { type: "integer" }, height: { type: "integer" } }, [
                "width",
                "height",
              ]),
              action("snapshot", {}, []),
            ],
          },
        },
        capture: { type: "string", enum: ["none", "screenshot", "video"] },
      },
      additionalProperties: false,
    },
    replay: "unsafe",
    executionMode: "sequential",
    execute: async (args, api) => browseOnce(host, held, decodeBrowseArgs(args), api.callId),
  };

  return registration;
};
