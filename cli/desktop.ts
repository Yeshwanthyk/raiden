import { openAsBlob } from "node:fs";
import { basename, extname } from "node:path";
import { MAX_FILE_BYTES, MAX_FILES } from "../src/files/media.ts";
import { createInterface } from "node:readline";
import { NodeRuntime } from "@effect/platform-node";
import { Ui } from "../src/session/state.ts";
import { capture, child, failure, served } from "./client.ts";
import { Effect, Option, Schema, Stream } from "effect";
import { avatarOf } from "../src/protocol/avatar.ts";
import {
  answerAsk,
  createSession,
  feedView,
  followSession,
  followList,
  interrupt,
  listUrl,
  liveUrl,
  modelsStatus,
  reviewFeed,
  setModel,
  submit,
  upload,
} from "../src/protocol/client.ts";
import type { Origin } from "../src/protocol/client.ts";
import type { FeedRequest, FeedView } from "../src/protocol/feed.ts";
import { transcript } from "../src/protocol/conversation.ts";
import { fenceDiffs } from "../src/protocol/markdown.ts";
import { desktopLine } from "./desktop-line.ts";
import { slotOf, slotToneOf, subtitleOf } from "../src/protocol/sidebar.ts";
import { asksOf, workingOf } from "../src/protocol/desk.ts";
import type { Row } from "../src/protocol/home.ts";
import {
  ago,
  captainsOf,
  crewOf,
  displayName,
  sidebarBoxes,
  retainOrder,
  groups,
  threadsOf,
} from "../src/protocol/list.ts";
import type { SessionList } from "../src/protocol/list.ts";
import { choiceIn, MODELS, ModelChoice, unlocked } from "../src/providers/contract.ts";
import { address, connectTo, developmentServer } from "./common.ts";

const Command = Schema.Union([
  Schema.Struct({ op: Schema.Literal("refresh") }),
  Schema.Struct({ op: Schema.Literal("login") }),
  Schema.Struct({
    op: Schema.Literal("web"),
    route: Schema.Literals(["settings", "box", "newBox", "desk", "home", "chat", "new"]),
    id: Schema.String,
    item: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("feed") }),
  Schema.Struct({
    op: Schema.Literal("review"),
    id: Schema.String,
    version: Schema.Number,
    action: Schema.Literals(["done", "later"]),
    until: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({ op: Schema.Literal("open"), id: Schema.String }),
  Schema.Struct({ op: Schema.Literal("stop"), id: Schema.String }),
  Schema.Struct({ op: Schema.Literal("model"), id: Schema.String, model: ModelChoice }),
  Schema.Struct({
    op: Schema.Literal("send"),
    id: Schema.String,
    text: Schema.String,
    key: Schema.String,
    files: Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_FILES)),
    repo: Schema.NullOr(Schema.String),
    captain: Schema.Boolean,
    call: Schema.NullOr(Schema.String),
    model: Schema.NullOr(ModelChoice),
  }),
]);

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Command));
const emit = (message: Schema.Json) => process.stdout.write(JSON.stringify(message) + "\n");
const problem = (message: string) => emit({ type: "problem", message });
const DAY_MS = 24 * 60 * 60 * 1000;

const previewOf = (card: FeedView["cards"][number]) => {
  for (const block of card.blocks) {
    if (block.kind === "draft" || block.kind === "summary" || block.kind === "quote") {
      return block.text;
    }

    if (block.kind === "context") {
      return block.label;
    }
  }

  return card.draft || card.title;
};

const pendingFeed = (view: FeedView, now: number) =>
  view.cards.flatMap((card) =>
    card.status === "open" && card.until <= now
      ? [
          {
            id: card.id,
            version: card.version,
            title: card.title,
            body: previewOf(card),
            action: card.source?.action !== undefined,
            age: ago(card.at, now),
          },
        ]
      : [],
  );

const item = (row: Row) => ({
  id: row.id,
  title: displayName(row),
  repo: row.repo ?? "No project",
  status: row.ui._tag,
  slot: slotOf(row, Date.now()),
  tone: slotToneOf(row, Date.now()),
  avatar: row.kind === "captain" ? avatarOf(row.id, row.avatar).portrait : null,
  summary: row.activity ?? row.summary ?? "",
  age: ago(row.updated, Date.now()),
  question: Ui.guards.waiting(row.ui) ? row.ui.question : "",
  call: Ui.guards.waiting(row.ui) ? (row.ui.call ?? null) : null,
});

const sidebar = ({ rows, projects, boxes }: SessionList, previous: ReadonlyMap<string, number>) => {
  const captains = retainOrder(captainsOf(rows), previous, (row) => row.id);
  const working = workingOf(rows);

  const details = (row: Row) => {
    if (row.kind !== "captain") {
      return item(row);
    }

    const crew = crewOf(rows, row.id);

    const latest = working.find(
      (active) => active.id === row.id || crew.some((kid) => kid.id === active.id),
    );

    return { ...item(row), summary: subtitleOf(row, crew, Date.now(), latest) };
  };

  const folders = retainOrder(groups(rows, projects), previous, (group) => "repo:" + group.repo);

  const roots = folders.flatMap((group) =>
    retainOrder(
      group.rows.filter((row) => row.kind !== "captain"),
      previous,
      (row) => row.id,
    ),
  );

  const crew = retainOrder(
    captains.flatMap((captain) =>
      threadsOf(rows, captain.id).filter((row) => row.settled !== true),
    ),
    previous,
    (row) => row.id,
  );

  emit({
    type: "sidebar",
    boxes: sidebarBoxes(boxes).map(({ id, name, repo, projects: shared }) => ({
      id,
      name,
      repo,
      shared: shared.length,
      projects: shared,
    })),
    items: [...captains, ...roots].map(details),
    crew: crew.map((row) => ({ parent: row.parent ?? null, ...item(row) })),
    asks: asksOf(rows).map((ask) => item(ask.row)),
    recent: [...captains, ...roots]
      .toSorted((a, b) => b.updated - a.updated)
      .slice(0, 4)
      .map(details),
  });

  const ids = [
    ...folders.map((group) => "repo:" + group.repo),
    ...[...captains, ...roots, ...crew].map((row) => row.id),
  ];

  return new Map(ids.map((id, i) => [id, i]));
};

const stream = (origin: Origin, id: string) => {
  const socket = new WebSocket(liveUrl({ ...origin, session: id }), {
    headers: { ...origin.headers },
  });

  let closed = false;

  const close = () => {
    closed = true;
    socket.close();
  };

  followSession(
    socket,
    (held) => {
      const chat = Option.getOrUndefined(transcript(held.view));

      if (chat === undefined) {
        return;
      }

      const current = Option.getOrUndefined(choiceIn(held.view));
      emit({
        type: "chat",
        id,
        busy: chat.busy,
        stream: fenceDiffs(chat.streaming),
        failure: chat.failure ?? "",
        model: current?.model ?? "",
        lines: chat.lines.slice(-200).map(desktopLine),
      });
    },
    () => {
      close();
      problem("Conversation lost sync. Refresh to reconnect.");
    },
  );
  socket.addEventListener("close", () => {
    if (!closed) {
      problem("Conversation disconnected. Refresh to reconnect.");
    }
  });

  return close;
};

const media = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".mp4", "video/mp4"],
  [".mov", "video/quicktime"],
  [".webm", "video/webm"],
]);

const uploaded = new Map<string, ReadonlyArray<string>>();

const uploadFiles = async (
  origin: Origin,
  session: string,
  key: string,
  paths: ReadonlyArray<string>,
) => {
  const cached = uploaded.get(key);

  if (cached !== undefined) {
    return cached;
  }

  const ids: Array<string> = [];

  for (const path of paths) {
    const type = media.get(extname(path).toLowerCase());

    if (type === undefined) {
      throw new Error("Choose an image or video.");
    }

    const blob = await openAsBlob(path, { type });

    if (blob.size > MAX_FILE_BYTES) {
      throw new Error("File exceeds 95 MiB.");
    }

    const result = await upload({ ...origin, session }, blob, basename(path));
    ids.push(result.file);
  }

  if (ids.length > 0) {
    uploaded.set(key, ids);
  }

  return ids;
};

const start = async (origin: Origin) => {
  const socket = new WebSocket(listUrl(origin), { headers: { ...origin.headers } });
  let current: SessionList | undefined;
  let order = new Map<string, number>();
  let closed = false;
  let closeChat: (() => void) | undefined;
  let feedCards: ReturnType<typeof pendingFeed> = [];
  let feedBusy = false;
  let feedAgain = false;
  let generation = 0;

  const publishFeed = (view: FeedView) => {
    feedCards = pendingFeed(view, Date.now());
    emit({ type: "feed", cards: feedCards, error: "" });
  };

  const failFeed = (message: string) => {
    emit({ type: "feed", cards: feedCards, error: message });
  };

  const loadFeed = async () => {
    if (feedBusy) {
      feedAgain = true;

      return;
    }

    feedBusy = true;

    try {
      do {
        feedAgain = false;

        try {
          const ticket = generation;
          const view = await feedView(origin);

          if (!closed && ticket === generation) {
            publishFeed(view);
          }
        } catch (error) {
          if (!closed) {
            failFeed(error instanceof Error ? error.message : "The server did not answer.");
          }
        }
      } while (feedAgain && !closed);
    } finally {
      feedBusy = false;
    }
  };

  const timer = setInterval(() => {
    if (current !== undefined) {
      sidebar(current, order);
    }
  }, 30_000);

  const close = () => {
    clearInterval(timer);
    closed = true;
    closeChat?.();
    socket.close();
  };

  socket.addEventListener("close", () => {
    if (!closed) {
      problem("Session list disconnected. Refresh to reconnect.");
    }
  });

  try {
    await followList(origin, socket, (list, refreshDesk) => {
      if (current !== list) {
        current = list;
        order = sidebar(list, order);
      }

      if (refreshDesk) {
        void loadFeed();
      }
    });
  } catch (error) {
    close();
    throw error;
  }

  void modelsStatus(origin)
    .then((status) => {
      if (!closed) {
        emit({
          type: "models",
          models: MODELS.filter((entry) => unlocked(status, entry.provider)),
        });
      }
    })
    .catch(() => {
      if (!closed) {
        emit({ type: "models", models: [] });
      }
    });

  const run = async (command: typeof Command.Type) => {
    if (command.op === "feed") {
      await loadFeed();

      return;
    }

    if (command.op === "refresh" || command.op === "login" || command.op === "web") {
      return;
    }

    const { id } = command;
    const endpoint = { ...origin, session: id };

    switch (command.op) {
      case "review": {
        try {
          const request: FeedRequest =
            command.action === "later"
              ? {
                  id,
                  version: command.version,
                  action: "later",
                  until: command.until ?? Date.now() + DAY_MS,
                }
              : { id, version: command.version, action: "done" };

          const view = await reviewFeed(origin, request);
          generation++;

          if (!closed) {
            publishFeed(view);
          }
        } catch (error) {
          if (!closed) {
            failFeed(error instanceof Error ? error.message : "The server did not answer.");
          }
        }

        break;
      }

      case "open": {
        closeChat?.();
        closeChat = id === "" ? undefined : stream(origin, id);
        break;
      }

      case "stop": {
        await interrupt(endpoint);
        break;
      }

      case "model": {
        await setModel(endpoint, command.model);
        break;
      }

      case "send": {
        const { key, text, call } = command;
        const files = await uploadFiles(origin, id || key, key, command.files);

        if (id === "") {
          const created = await createSession(
            origin,
            {
              id: key,
              files,
              repo: command.repo,
              text,
              kind: command.captain ? "captain" : "session",
              model: command.model ?? undefined,
            },
            key,
          );

          uploaded.delete(key);
          emit({ type: "sent", id: created.id });

          return;
        }

        if (call !== null) {
          const result = await answerAsk(endpoint, { text, call, files, by: "chat" }, key);

          if (!result.sent) {
            uploaded.delete(key);
            emit({ type: "rejected", message: result.error + " Your answer was not sent." });

            return;
          }
        } else {
          await submit(endpoint, text, key, files);
        }

        uploaded.delete(key);
        emit({ type: "sent", id });
        break;
      }
    }
  };

  return { run, close };
};

const input = createInterface({ input: process.stdin });
let client: Awaited<ReturnType<typeof start>> | undefined;

const handle = (line: string) => {
  const parsed = decode(line);

  if (Option.isNone(parsed)) {
    return Effect.sync(() => {
      problem("Unexpected desktop command.");
    });
  }

  const command = parsed.value;

  return Effect.gen(function* () {
    if (command.op === "web" || command.op === "refresh" || command.op === "login") {
      const base = new URL(yield* address);
      const loopback = developmentServer(base);

      emit({ type: "host", name: base.host, local: loopback });

      if (command.op === "web") {
        const paths = {
          settings: "/settings",
          newBox: "/b/new",
          box: "/b/" + encodeURIComponent(command.id),
          desk: "/desk",
          home: "/",
          chat: "/s/" + encodeURIComponent(command.id),
          new: "/new",
        };

        const path =
          command.route === "desk" && command.item !== undefined && command.item !== ""
            ? `/desk?item=${encodeURIComponent(command.item)}`
            : paths[command.route];

        emit({ type: "web", url: new URL(path, base.origin).href });

        return;
      }

      if (command.op === "login" && !loopback) {
        const result = yield* capture(child("cloudflared", ["access", "login", base.origin])).pipe(
          Effect.timeout("3 minutes"),
          Effect.mapError(() =>
            failure(
              "access",
              "Cloudflare sign-in did not finish.",
              "Check cloudflared and try again.",
            ),
          ),
        );

        if (!result.ok) {
          return yield* failure("access", "Cloudflare sign-in failed.", "Try signing in again.");
        }
      }

      client?.close();
      client = undefined;
      const origin = yield* connectTo(base.origin);
      client = yield* served("Refresh to reconnect.", () => start(origin));

      return;
    }

    const active = client;

    if (active === undefined) {
      if (command.op === "send") {
        emit({ type: "rejected", message: "Refresh to connect." });
      } else {
        problem("Refresh to connect.");
      }

      return;
    }

    yield* served("Refresh to reconnect.", () => active.run(command));
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        const message = error.message + " " + error.hint;

        if (command.op === "send") {
          emit({ type: "rejected", message });
        } else {
          problem(message);
        }
      }),
    ),
  );
};

NodeRuntime.runMain(
  Stream.fromAsyncIterable(input, String).pipe(
    Stream.runForEach(handle),
    Effect.ensuring(Effect.sync(() => client?.close())),
  ),
);
