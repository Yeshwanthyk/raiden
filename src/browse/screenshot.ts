import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { Effect, Layer, Schema } from "effect";
import type { Option } from "effect";
import { openEdge } from "../core/edge.ts";
import { fileTag } from "../files/media.ts";

const OPERATION_MS = 45_000;

const NAVIGATION_MS = 30_000;

const VIEWPORT = { width: 1280, height: 900 } as const;

export class Failed extends Schema.TaggedError<Failed>()("Failed", { said: Schema.String }) {
  get reason() {
    return `The screenshot failed: ${this.said}`;
  }
}

export class TookTooLong extends Schema.TaggedError<TookTooLong>()("TookTooLong", {
  what: Schema.String,
  ms: Schema.Number,
}) {
  get reason() {
    return `${this.what} took longer than ${this.ms / 1000} s.`;
  }
}

export class NotWebUrl extends Schema.TaggedError<NotWebUrl>()("NotWebUrl", {}) {
  get reason() {
    return "Give a full http:// or https:// URL.";
  }
}

const failed = (cause: unknown) =>
  new Failed({ said: cause instanceof Error ? cause.message : String(cause) });

const within = <A>(ms: number, what: string, work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: failed }).pipe(
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () => Effect.fail(new TookTooLong({ what, ms })),
    }),
  );

export type Target = (url: string) => Effect.Effect<string, Failed>;

export const publicTarget: Target = (url) => Effect.succeed(url);

const Args = Schema.Struct({
  url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/u), Schema.isMaxLength(2048)),
});

const decodeArgs = Schema.decodeUnknownOption(Args);

export type Shooter = {
  readonly browser: BrowserRun;
  readonly target: Target;
  readonly fileFor: (callId: string) => Promise<string>;
  readonly load: (file: string) => Promise<Uint8Array | undefined>;
  readonly save: (file: string, png: Uint8Array) => Promise<void>;
  readonly processor: ImageProcessor;
};

const capture = (shooter: Shooter, asked: typeof Args.Type, file: string) =>
  Effect.gen(function* () {
    const url = yield* shooter.target(asked.url);

    const response = yield* within(OPERATION_MS, "Loading the page", () =>
      shooter.browser.quickAction("screenshot", {
        url,
        viewport: VIEWPORT,
        gotoOptions: { waitUntil: "networkidle2", timeout: NAVIGATION_MS },
      }),
    );

    const bytes = yield* within(
      OPERATION_MS,
      "Reading the screenshot",
      async () => new Uint8Array(await response.arrayBuffer()),
    );

    if (!response.ok) {
      return yield* new Failed({
        said: `Browser Run answered ${response.status}: ${new TextDecoder().decode(bytes.slice(0, 300))}`,
      });
    }

    yield* within(OPERATION_MS, "Saving the screenshot", () => shooter.save(file, bytes));

    return bytes;
  });

const shoot = (shooter: Shooter, asked: typeof Args.Type, callId: string) =>
  Effect.gen(function* () {
    const file = yield* within(OPERATION_MS, "Naming the screenshot", () =>
      shooter.fileFor(callId),
    );

    const kept = yield* within(OPERATION_MS, "Reading the saved screenshot", () =>
      shooter.load(file),
    );

    const bytes = kept ?? (yield* capture(shooter, asked, file));

    const fitted = yield* within(OPERATION_MS, "Preparing the screenshot", () =>
      fitImage(bytes, "image/png", DEFAULT_IMAGE_LIMITS, shooter.processor),
    );

    const tag = fileTag({ kind: "screenshot", file, type: "image/png", name: asked.url });

    const output: Array<TextContent | ImageContent> = [
      {
        type: "text",
        text: `${tag}\nScreenshot of ${asked.url} saved as file ${file}. The user sees it inline in the transcript.`,
      },
      ...(fitted.kind === "fitted" ? [fitted.image] : []),
    ];

    return output;
  });

export const screenshot = async (
  shooter: Shooter,
  asked: Option.Option<typeof Args.Type>,
  callId: string,
) => {
  const edge = openEdge(Layer.empty);

  try {
    return await edge.runPromise(
      Effect.fromOption(asked, () => new NotWebUrl()).pipe(
        Effect.flatMap((each) => shoot(shooter, each, callId)),
        Effect.match({
          onSuccess: (output) => ({ output, isError: false }),
          onFailure: (error) => ({
            output: [{ type: "text", text: error.reason } as const],
            isError: true,
          }),
        }),
      ),
    );
  } finally {
    await edge.dispose();
  }
};

export const createScreenshotTool = (shooter: Shooter) => {
  const registration: ToolRegistration = {
    name: "screenshot",
    description:
      "Take a PNG screenshot (1280x900) of a public web page. The user sees it inline in the transcript, and you get the image.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "The page's full http(s) URL." } },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async (args, api) => screenshot(shooter, decodeArgs(args), api.callId),
  };

  return registration;
};
