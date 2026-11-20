import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import type { ConversationWatch } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { createAI } from "agents/models/pi-ai";
import { Data, Option, Schema } from "effect";
import { IdempotencyKey, SubmitBody } from "../protocol/session.ts";
import type { FrameOps } from "../protocol/session.ts";

const MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

const PREAMBLE = "You are raiden, a coding assistant. Answer plainly and briefly.";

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

  #harness = new PiHarness({
    harness: ({ storage, context, onWake }) => {
      const models = createModels();

      models.setProvider(this.#ai.provider);

      return Harness.open(storage, { models, registry: this.#registry, onWake }, context);
    },
    defaults: { model: this.#ai(MODEL), thinkingLevel: "low" },
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS pings (at INTEGER NOT NULL)");
    this.#registry.install({
      name: "raiden",
      sections: [{ key: "preamble", render: () => PREAMBLE, tag: false }],
      tools: [],
    });
    Lifecycle.install(this).use(this.#harness);
  }

  async onStart() {
    for (const socket of this.ctx.getWebSockets()) {
      if (!this.#views.has(socket)) {
        this.#attach(socket, await this.#harness.session().watch());
      }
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
