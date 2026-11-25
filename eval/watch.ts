import { Data, Effect, Option, Queue, Schedule, Stream } from "effect";
import { decodeFrame, decodeListFrame, listUrl, liveUrl } from "../src/protocol/client.ts";
import type { Endpoint, Origin } from "../src/protocol/client.ts";
import { ListFrame } from "../src/protocol/home.ts";
import type { Row } from "../src/protocol/home.ts";
import { advance } from "../src/protocol/live.ts";
import type { Held } from "../src/protocol/live.ts";
import type { View } from "../src/protocol/session.ts";

export type Signal = Data.TaggedEnum<{
  Listed: { readonly row: Row };
  Seen: { readonly id: string; readonly view: View };
}>;

export const Signal = Data.taggedEnum<Signal>();

const socket = (url: URL, headers: Origin["headers"]) =>
  Stream.callback<string>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const opened = new WebSocket(url, { headers: { ...headers } });

        opened.addEventListener("message", (event) => {
          Queue.offerUnsafe(queue, String(event.data));
        });

        opened.addEventListener("close", () => {
          Queue.endUnsafe(queue);
        });

        opened.addEventListener("error", () => {
          Queue.endUnsafe(queue);
        });

        return opened;
      }),
      (opened) => Effect.sync(() => opened.close()),
    ),
  );

const REDIAL = Schedule.spaced("2 seconds");

export const watchList = (origin: Origin, bus: Queue.Queue<Signal>) =>
  socket(listUrl(origin), origin.headers).pipe(
    Stream.runForEach((text) =>
      Option.match(Option.filter(decodeListFrame(text), ListFrame.guards.row), {
        onNone: () => Effect.void,
        onSome: ({ row }) => Queue.offer(bus, Signal.Listed({ row })),
      }),
    ),
    Effect.repeat(REDIAL),
  );

const views = (texts: Stream.Stream<string>) =>
  texts.pipe(
    Stream.mapAccum(
      () => Option.none<Held>(),
      (held, text) => {
        const next = Option.flatMap(decodeFrame(text), (frame) =>
          advance(Option.getOrUndefined(held), frame),
        );

        return [next, [next]] as const;
      },
    ),
    Stream.takeWhile(Option.isSome),
    Stream.map(({ value }) => value.view),
  );

export const watchSession = (endpoint: Endpoint, bus: Queue.Queue<Signal>) =>
  views(socket(liveUrl(endpoint), endpoint.headers)).pipe(
    Stream.runForEach((view) => Queue.offer(bus, Signal.Seen({ id: endpoint.session, view }))),
    Effect.repeat(REDIAL),
  );
