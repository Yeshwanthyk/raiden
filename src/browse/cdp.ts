import { Effect, Option, Schema } from "effect";

export const STEP_MS = 30_000;

export class BrowserFailed extends Schema.TaggedError<BrowserFailed>()("BrowserFailed", {
  said: Schema.String,
}) {
  get reason() {
    return `The browser failed: ${this.said}`;
  }
}

export class BrowserSlow extends Schema.TaggedError<BrowserSlow>()("BrowserSlow", {
  what: Schema.String,
  ms: Schema.Number,
}) {
  get reason() {
    return `${this.what} took longer than ${this.ms / 1000} s.`;
  }
}

const Said = Schema.Struct({ message: Schema.String });

const decodeSaid = Schema.decodeUnknownOption(Said);

export const failure = (cause: unknown) =>
  new BrowserFailed({
    said: Option.match(decodeSaid(cause), {
      onNone: () => String(cause),
      onSome: (each) => each.message,
    }),
  });

export const timed = <A>(what: string, ms: number, work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: failure }).pipe(
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () => Effect.fail(new BrowserSlow({ what, ms })),
    }),
  );

const Frame = Schema.Struct({
  id: Schema.optional(Schema.Number),
  method: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
  params: Schema.optional(Schema.Unknown),
  error: Schema.optional(Said),
});

type Frame = typeof Frame.Type;

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Frame));

export type Params = Readonly<Record<string, string | number | boolean>>;

type Listener = (frame: Frame) => void;

const CLOSED = { error: { message: "the browser connection closed" } } satisfies Frame;

export const Empty = Schema.Struct({});

export const openCdp = (socket: WebSocket) => {
  const waiting = new Map<number, Listener>();

  const listeners = new Set<Listener>();

  const state = { last: 0, open: true };

  const shut = () => {
    state.open = false;

    for (const reply of waiting.values()) {
      reply(CLOSED);
    }

    waiting.clear();
  };

  socket.addEventListener("message", (event) => {
    const frame = decodeFrame(event.data);

    if (Option.isNone(frame)) {
      return;
    }

    const id = frame.value.id;

    if (id === undefined) {
      for (const listener of listeners) {
        listener(frame.value);
      }

      return;
    }

    const reply = waiting.get(id);

    waiting.delete(id);
    reply?.(frame.value);
  });

  socket.addEventListener("close", shut);
  socket.addEventListener("error", shut);

  const post = (method: string, params: Params, session: string | undefined) => {
    state.last += 1;

    const id = state.last;

    socket.send(
      JSON.stringify(
        session === undefined ? { id, method, params } : { id, method, params, sessionId: session },
      ),
    );

    return id;
  };

  const call = (method: string, params: Params, session: string | undefined, ms: number) =>
    Effect.callback<Frame, BrowserFailed>((resume) => {
      if (!state.open) {
        resume(Effect.succeed(CLOSED));

        return;
      }

      const id = state.last + 1;

      waiting.set(id, (frame) => resume(Effect.succeed(frame)));

      try {
        post(method, params, session);
      } catch (error) {
        waiting.delete(id);
        resume(Effect.fail(failure(error)));

        return;
      }

      return Effect.sync(() => {
        waiting.delete(id);
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: ms,
        orElse: () => Effect.fail(new BrowserSlow({ what: method, ms })),
      }),
    );

  const at = (session: string | undefined) => ({
    send: <S extends Schema.Decoder<unknown>>(
      schema: S,
      method: string,
      params: Params = {},
      ms = STEP_MS,
    ) =>
      call(method, params, session, ms).pipe(
        Effect.flatMap((frame) =>
          frame.error === undefined
            ? Option.match(Schema.decodeUnknownOption(schema)(frame.result ?? {}), {
                onNone: () =>
                  Effect.fail(
                    new BrowserFailed({ said: `${method} answered in a shape raiden can't read` }),
                  ),
                onSome: (value) => Effect.succeed(value),
              })
            : Effect.fail(new BrowserFailed({ said: `${method}: ${frame.error.message}` })),
        ),
      ),
    fire: (method: string, params: Params) => {
      if (state.open) {
        Option.liftThrowable(() => post(method, params, session))();
      }
    },
    on: <S extends Schema.Decoder<unknown>>(
      schema: S,
      method: string,
      listener: (value: S["Type"]) => void,
    ) => {
      const decode = Schema.decodeUnknownOption(schema);

      const each: Listener = (frame) => {
        if (frame.method !== method || frame.sessionId !== session) {
          return;
        }

        Option.map(decode(frame.params), listener);
      };

      listeners.add(each);

      return () => {
        listeners.delete(each);
      };
    },
  });

  return {
    browser: at(undefined),
    page: at,
    close: () => {
      shut();
      Option.liftThrowable(() => socket.close())();
    },
  };
};

export type Cdp = ReturnType<typeof openCdp>;

export type Page = ReturnType<Cdp["page"]>;

export const connect = (fetcher: Fetcher) =>
  Effect.gen(function* () {
    const answer = yield* timed("Opening the browser connection", STEP_MS, () =>
      fetcher.fetch("https://browser/", { headers: { Upgrade: "websocket" } }),
    );

    const socket = answer.webSocket;

    if (socket === null) {
      return yield* new BrowserFailed({
        said: `the browser answered ${answer.status} instead of opening a connection`,
      });
    }

    socket.accept();

    return openCdp(socket);
  });
