import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import type { ConversationWatch } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import type { LifecycleJob, LifecycleJobContext } from "agents/lifecycle";
import { createAI } from "agents/models/pi-ai";
import { Data, Option, Schema } from "effect";
import { transcript } from "../protocol/conversation.ts";
import type { Transcript } from "../protocol/conversation.ts";
import { OWNER } from "../home/object.ts";
import { IdempotencyKey, SubmitBody } from "../protocol/session.ts";
import type { FrameOps } from "../protocol/session.ts";
import { publish, view } from "./fold.ts";
import { Lock, Phase, Ship, Ui } from "./state.ts";
import type { Observed, Published, State } from "./state.ts";

const MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

const PREAMBLE = "You are raiden, a coding assistant. Answer plainly and briefly.";

const TITLE_PROMPT =
  "You name things for a list. Reply with a title of two to six words for the text the user sends: what it is about, in sentence case, with no quotes and no final period. Reply with the title alone.";

const TITLE_CHARS = 60;

const INPUT_CHARS = 6000;

const PUBLISH = "publish";

const RETRY_FIRST = 1000;

const RETRY_MOST = 60_000;

export const retryAt = (job: LifecycleJob, now: number) =>
  now + Math.min(RETRY_MOST, Math.max(RETRY_FIRST, now - job.createdAt * 1000));

export const UNCLONED_READY: State = {
  keys: [],
  phase: Phase.cases.ready.make({
    repo: "",
    branch: "",
    base: "",
    lock: Lock.cases.free.make({}),
    ship: Ship.cases.idle.make({}),
    recovering: false,
  }),
};

const IDLE = { busy: false, answered: false, changes: false, ahead: false } satisfies Observed;

export const observe = (model: Transcript) => {
  const seen = {
    ...IDLE,
    busy: model.busy,
    answered: model.lines.some((line) => line.role === "assistant"),
  } satisfies Observed;

  return model.failure === undefined
    ? seen
    : ({ ...seen, failure: model.failure } satisfies Observed);
};

const cleanTitle = (reply: string) => {
  const line =
    reply
      .trim()
      .split("\n")
      .find((part) => part.trim() !== "")
      ?.trim() ?? "";

  const bare = line
    .replace(/^title\s*:\s*/iu, "")
    .replaceAll(/^[#*_`>\s-]+|[*_`\s]+$/gu, "")
    .replace(/^["'“‘](.*)["'”’]$/u, "$1")
    .trim();

  return bare.length > TITLE_CHARS ? `${bare.slice(0, TITLE_CHARS - 1)}…` : bare;
};

const publishedOf = Schema.decodeUnknownOption(
  Schema.Struct({ rev: Schema.Number, ui: Schema.fromJsonString(Ui), acked: Schema.Number }),
);

const countOf = Schema.decodeUnknownOption(Schema.Struct({ count: Schema.Number }));

const keyOf = Schema.decodeUnknownOption(IdempotencyKey);

const bodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(SubmitBody));

export const READ_ONLY = "The live socket is read-only.";

type Outgoing = Data.TaggedEnum<{
  snapshot: { readonly view: ConversationWatch["value"]; readonly rev: number };
  ops: { readonly ops: FrameOps; readonly rev: number };
}>;

const Frame = Data.taggedEnum<Outgoing>();

const refuse = (message: string, status: number) => Response.json({ error: message }, { status });

type Live = { readonly watch: ConversationWatch; rev: number };

export class Session extends DurableObject<Env> {
  #ai = createAI({ binding: this.env.AI });

  #registry = createRegistry();

  #views = new Map<WebSocket, Live>();

  #mirror: ConversationWatch | undefined;

  #pushes = Promise.resolve();

  #titling = false;

  #harness = new PiHarness({
    harness: ({ storage, context, onWake }) => {
      const models = createModels();

      models.setProvider(this.#ai.provider);

      return Harness.open(storage, { models, registry: this.#registry, onWake }, context);
    },
    defaults: { model: this.#ai(MODEL), thinkingLevel: "low" },
  });

  #lifecycle = Lifecycle.install(this);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS pings (at INTEGER NOT NULL)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS published (slot INTEGER PRIMARY KEY CHECK (slot = 0), rev INTEGER NOT NULL, ui TEXT NOT NULL, acked INTEGER NOT NULL)",
    );
    this.#registry.install({
      name: "raiden",
      sections: [{ key: "preamble", render: () => PREAMBLE, tag: false }],
      tools: [],
    });
    this.#lifecycle.use(this.#harness);
  }

  async onStart() {
    for (const socket of this.ctx.getWebSockets()) {
      if (!this.#views.has(socket)) {
        this.#attach(socket, await this.#harness.session().watch());
      }
    }

    if (this.#mirror === undefined) {
      const mirror = await this.#harness.session().watch();

      this.#mirror = mirror;
      this.#observe(mirror.value);
      mirror.start(async (call) => {
        if (call.kind === "value") {
          this.#observe(call.value);
        }
      });
    }
  }

  async begin(text: string, key: string) {
    await this.#lifecycle.start();

    const receipt = await this.#harness.session().submit(text, { operationId: key });

    return { operationId: receipt.operationId, accepted: receipt.accepted };
  }

  #published() {
    const [row] = this.ctx.storage.sql
      .exec("SELECT rev, ui, acked FROM published WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(publishedOf(raw)));

    return row;
  }

  #observe(value: ConversationWatch["value"]) {
    const id = this.ctx.id.name;

    const model = transcript(value);

    if (id === undefined || Option.isNone(model)) {
      return;
    }

    const last = this.#published();

    const next = publish(last, view(UNCLONED_READY, observe(model.value)));

    if (next !== last) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO published (slot, rev, ui, acked) VALUES (0, ?, ?, 0)",
        next.rev,
        JSON.stringify(next.ui),
      );
    }

    this.#pushes = this.#pushes
      .then(() => this.#push(id))
      .catch(() => this.#owe())
      .catch(() => undefined);
  }

  async #owe() {
    if (this.#lifecycle.jobs.get(PUBLISH) === undefined) {
      await this.#lifecycle.jobs.push({ id: PUBLISH, fn: PUBLISH, time: Date.now() + RETRY_FIRST });
    }
  }

  async onJob({ job }: LifecycleJobContext) {
    const id = this.ctx.id.name;

    if (job.id !== PUBLISH || id === undefined) {
      return undefined;
    }

    const pushed = await this.#push(id).then(
      () => true,
      () => false,
    );

    return pushed ? undefined : { rescheduleAt: retryAt(job, Date.now()) };
  }

  async #push(id: string) {
    const row = this.#published();

    if (row === undefined || row.acked === 1) {
      return;
    }

    const published = { rev: row.rev, ui: row.ui } satisfies Published;

    const ack = await this.env.Home.getByName(OWNER).publish(id, published);

    this.ctx.storage.sql.exec("UPDATE published SET acked = 1 WHERE rev = ?", row.rev);

    if (ack.known && !ack.titled && Ui.guards.settled(row.ui)) {
      this.ctx.waitUntil(this.#title(id).catch(() => undefined));
    }
  }

  async #title(id: string) {
    const model = this.#mirror === undefined ? Option.none() : transcript(this.#mirror.value);

    const first = Option.isSome(model)
      ? model.value.lines.find((line) => line.role === "user")?.text
      : undefined;

    if (first === undefined || this.#titling) {
      return;
    }

    this.#titling = true;

    const models = createModels();

    models.setProvider(this.#ai.provider);

    const reply = await models
      .completeSimple(this.#ai(MODEL), {
        systemPrompt: TITLE_PROMPT,
        messages: [{ role: "user", content: first.slice(0, INPUT_CHARS), timestamp: Date.now() }],
      })
      .finally(() => {
        this.#titling = false;
      });

    const title = cleanTitle(
      reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
    );

    if (reply.stopReason !== "error" && title !== "") {
      await this.env.Home.getByName(OWNER).title(id, title);
    }
  }

  #pong() {
    const sql = this.ctx.storage.sql;

    sql.exec("INSERT INTO pings (at) VALUES (?)", Date.now());

    const pings = Option.match(countOf(sql.exec("SELECT count(*) AS count FROM pings").one()), {
      onNone: () => 0,
      onSome: (row) => row.count,
    });

    return { type: "pong", session: this.ctx.id.name ?? null, pings } as const;
  }

  #attach(socket: WebSocket, watch: ConversationWatch) {
    const live: Live = { watch, rev: 0 };

    this.#views.set(socket, live);
    socket.send(JSON.stringify(Frame.snapshot({ view: watch.value, rev: live.rev })));

    watch.start(async (call) => {
      if (this.#views.get(socket) !== live) {
        return;
      }

      if (call.kind === "failed") {
        void this.#end(socket, 1011, "The live view failed.");

        return;
      }

      live.rev += 1;
      socket.send(JSON.stringify(Frame.ops({ ops: call.ops, rev: live.rev })));
    });

    void watch.closed.then(async () => {
      if (this.#views.get(socket) === live) {
        await this.#end(socket, 1011, "The live view ended.");
      }
    });
  }

  async #detach(socket: WebSocket) {
    const live = this.#views.get(socket);

    this.#views.delete(socket);
    await live?.watch.stop();
  }

  async #end(socket: WebSocket, code: number, reason: string) {
    await this.#detach(socket);
    socket.close(code, reason);
  }

  async #submit(request: Request) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return refuse("Idempotency-Key must be non-blank and at most 256 characters.", 400);
    }

    const body = bodyOf(await request.text());

    if (Option.isNone(body)) {
      return refuse('The body must be {"text": <non-empty string>}.', 400);
    }

    const receipt = await this.#harness
      .session()
      .submit(body.value.text, { operationId: key.value });

    return Response.json(
      { operationId: receipt.operationId, accepted: receipt.accepted },
      { status: 202 },
    );
  }

  async #live(request: Request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }

    const watch = await this.#harness.session().watch();

    const pair = new WebSocketPair();

    this.ctx.acceptWebSocket(pair[1]);
    this.#attach(pair[1], watch);

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async fetch(request: Request) {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/live")) {
      return this.#live(request);
    }

    if (url.pathname.endsWith("/messages") && request.method === "POST") {
      return this.#submit(request);
    }

    if (url.pathname.endsWith("/ping") && request.method === "POST") {
      return Response.json(this.#pong());
    }

    return new Response("Not found.", { status: 404 });
  }

  override async webSocketMessage(socket: WebSocket) {
    await this.#end(socket, 1008, READ_ONLY);
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string) {
    await this.#detach(socket);

    if (socket.readyState !== WebSocket.CLOSED && code !== 1005 && code !== 1006) {
      socket.close(code, reason);
    }
  }

  override async webSocketError(socket: WebSocket) {
    await this.#detach(socket);
  }
}
