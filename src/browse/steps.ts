import { Option, Schema } from "effect";
import { PREVIEW_PARAM, portOf } from "../session/preview.ts";

export const MAX_ACTIONS = 30;

export const MAX_WAIT_MS = 15_000;

export const MAX_CLIP_MS = 30_000;

const FRAME_MIN_MS = 40;

const FRAME_MAX_MS = 2000;

const LAST_FRAME_MS = 1000;

const REF = /^@?(e\d{1,5})$/u;

export const PublicUrl = Schema.String.check(
  Schema.isPattern(/^https?:\/\/\S+$/u),
  Schema.isMaxLength(2048),
);

const Path = Schema.String.check(Schema.isPattern(/^\/\S*$/u), Schema.isMaxLength(2048));

const Port = Schema.Int.check(
  Schema.makeFilter((port: number) =>
    Option.isSome(portOf(String(port))) ? undefined : "a port from 1024 to 65535 other than 8080",
  ),
);

export const PreviewTarget = Schema.Struct({ port: Port, path: Schema.optional(Path) });

export type PreviewTarget = typeof PreviewTarget.Type;

export const Target = Schema.Union([PublicUrl, PreviewTarget]);

export type Target = typeof Target.Type;

const Element = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(500));

const Pixels = Schema.Int.check(Schema.isBetween({ minimum: -100_000, maximum: 100_000 }));

const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;

const NAMED = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9, text: "" },
  Escape: { code: "Escape", keyCode: 27, text: "" },
  Backspace: { code: "Backspace", keyCode: 8, text: "" },
  Delete: { code: "Delete", keyCode: 46, text: "" },
  ArrowUp: { code: "ArrowUp", keyCode: 38, text: "" },
  ArrowDown: { code: "ArrowDown", keyCode: 40, text: "" },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37, text: "" },
  ArrowRight: { code: "ArrowRight", keyCode: 39, text: "" },
  Home: { code: "Home", keyCode: 36, text: "" },
  End: { code: "End", keyCode: 35, text: "" },
  PageUp: { code: "PageUp", keyCode: 33, text: "" },
  PageDown: { code: "PageDown", keyCode: 34, text: "" },
  Space: { code: "Space", keyCode: 32, text: " " },
} as const;

const isModifier = (name: string): name is keyof typeof MODIFIERS => Object.hasOwn(MODIFIERS, name);

const isNamed = (name: string): name is keyof typeof NAMED => Object.hasOwn(NAMED, name);

const plainKey = (name: string) => {
  if (isNamed(name)) {
    const named = NAMED[name];

    return Option.some({ key: name === "Space" ? " " : name, ...named });
  }

  if (name.length !== 1) {
    return Option.none();
  }

  const upper = name.toUpperCase();

  const code = /^[A-Z]$/u.test(upper) ? `Key${upper}` : /^\d$/u.test(name) ? `Digit${name}` : "";

  return Option.some({
    key: name,
    code,
    keyCode: code === "" ? 0 : upper.charCodeAt(0),
    text: name,
  });
};

export const keyPressOf = (spec: string) => {
  const at = spec.length < 2 ? -1 : spec.lastIndexOf("+", spec.length - 2);

  const name = spec.slice(at + 1);

  const held = at < 0 ? [] : spec.slice(0, at).split("+");

  if (!held.every(isModifier)) {
    return Option.none();
  }

  const modifiers = [...new Set(held)].reduce((sum, each) => sum + MODIFIERS[each], 0);

  const chord = held.some((each) => each !== "Shift");

  return plainKey(name).pipe(
    Option.map((key) => ({ ...key, modifiers, text: chord ? "" : key.text })),
  );
};

export type KeyPress = Option.Option.Value<ReturnType<typeof keyPressOf>>;

const Key = Schema.String.check(
  Schema.isMaxLength(40),
  Schema.makeFilter((spec: string) =>
    Option.isSome(keyPressOf(spec))
      ? undefined
      : "a key such as Enter, Tab, Escape, ArrowDown, a, or Control+a",
  ),
);

export const Action = Schema.Union([
  Schema.Struct({ do: Schema.Literal("click"), element: Element }),
  Schema.Struct({
    do: Schema.Literal("fill"),
    element: Element,
    text: Schema.String.check(Schema.isMaxLength(10_000)),
  }),
  Schema.Struct({ do: Schema.Literal("press"), key: Key, element: Schema.optional(Element) }),
  Schema.Struct({ do: Schema.Literal("waitFor"), element: Element }),
  Schema.Struct({
    do: Schema.Literal("waitFor"),
    text: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(500)),
  }),
  Schema.Struct({
    do: Schema.Literal("waitFor"),
    ms: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_WAIT_MS })),
  }),
  Schema.Struct({ do: Schema.Literal("scroll"), element: Element }),
  Schema.Struct({ do: Schema.Literal("scroll"), y: Pixels, x: Schema.optional(Pixels) }),
  Schema.Struct({
    do: Schema.Literal("viewport"),
    width: Schema.Int.check(Schema.isBetween({ minimum: 320, maximum: 3840 })),
    height: Schema.Int.check(Schema.isBetween({ minimum: 240, maximum: 2160 })),
  }),
  Schema.Struct({ do: Schema.Literal("snapshot") }),
]);

export type Action = typeof Action.Type;

export const Capture = Schema.Literals(["none", "screenshot", "video"]);

export type Capture = typeof Capture.Type;

export const BrowseArgs = Schema.Struct({
  target: Schema.optional(Target),
  actions: Schema.optional(Schema.Array(Action).check(Schema.isMaxLength(MAX_ACTIONS))),
  capture: Schema.optional(Capture),
});

export type BrowseArgs = typeof BrowseArgs.Type;

export const decodeBrowseArgs = Schema.decodeUnknownResult(BrowseArgs);

export const refOf = (element: string) => Option.fromNullishOr(REF.exec(element.trim())?.[1]);

export const describe = (action: Action) => {
  switch (action.do) {
    case "click":
      return `click ${action.element}`;
    case "fill":
      return `fill ${action.element}`;
    case "press":
      return action.element === undefined
        ? `press ${action.key}`
        : `press ${action.key} on ${action.element}`;
    case "waitFor":
      return "element" in action
        ? `wait for ${action.element}`
        : "text" in action
          ? `wait for text ${JSON.stringify(action.text)}`
          : `wait ${action.ms} ms`;
    case "scroll":
      return "element" in action
        ? `scroll to ${action.element}`
        : `scroll by ${action.x ?? 0},${action.y}`;
    case "viewport":
      return `viewport ${action.width}x${action.height}`;
    case "snapshot":
      return "snapshot";
  }
};

export const withoutToken = (url: string) =>
  Option.match(Option.liftThrowable(() => new URL(url))(), {
    onNone: () => url,
    onSome: (parsed) => {
      parsed.searchParams.delete(PREVIEW_PARAM);

      return parsed.href;
    },
  });

export const targetName = (target: Target) =>
  Schema.is(PublicUrl)(target) ? target : `preview :${target.port}${target.path ?? "/"}`;

export const clipTimings = (timestamps: ReadonlyArray<number>) => {
  const raw = timestamps.map((at, index) => {
    const next = timestamps[index + 1];

    return next === undefined
      ? LAST_FRAME_MS
      : Math.min(FRAME_MAX_MS, Math.max(FRAME_MIN_MS, Math.round((next - at) * 1000)));
  });

  const total = raw.reduce((sum, each) => sum + each, 0);

  const scale = total > MAX_CLIP_MS ? MAX_CLIP_MS / total : 1;

  return raw.map((each) => Math.max(FRAME_MIN_MS, Math.floor(each * scale)));
};
