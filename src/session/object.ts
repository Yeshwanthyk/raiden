import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";

const ClientFrame = Schema.Struct({ type: Schema.Literal("ping") });

const frameOf = Schema.decodeUnknownOption(Schema.fromJsonString(ClientFrame));

const countOf = Schema.decodeUnknownOption(Schema.Struct({ count: Schema.Number }));

export class Session extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS pings (at INTEGER NOT NULL)");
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

  override async fetch(request: Request) {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/live")) {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected a WebSocket upgrade.", { status: 426 });
      }

      const pair = new WebSocketPair();

      this.ctx.acceptWebSocket(pair[1]);

      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (url.pathname.endsWith("/ping") && request.method === "POST") {
      return Response.json(this.#pong());
    }

    return new Response("Not found.", { status: 404 });
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    const answer = Option.match(frameOf(message), {
      onNone: () => ({ type: "error", message: "raiden expects a ping frame." }) as const,
      onSome: () => this.#pong(),
    });

    socket.send(JSON.stringify(answer));
  }
}
