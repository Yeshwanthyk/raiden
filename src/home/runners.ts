import { localReply } from "../runner/mcp.ts";
import type { Bridge, LocalReply, LocalMcp } from "../runner/mcp.ts";
import { Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import { sha256 } from "../core/sha256.ts";
import {
  BadPair,
  bearer,
  CODE_TTL_MS,
  CodeRefused,
  Down,
  NoRunner,
  OUTDATED,
  PairBody,
  PING,
  PONG,
  PROTOCOL,
  REPLACED,
  REVOKED,
  Relay,
  refuse,
  RunnerName,
  runnerOf,
  runnerTag,
  Unauthorized,
  UpgradeRequired,
  Up,
  upOf,
} from "../runner/contract.ts";
import type { ExecFrame, Hello, NewCode, RunnerView } from "../runner/contract.ts";

export const RUNNER_PATH = /^\/api\/runner\/([^/]{1,64})$/u;

export const RUNNERS_PATH = /^\/api\/runners\/([^/]{1,64})$/u;

const pairOf = Schema.decodeUnknownOption(Schema.fromJsonString(PairBody));

const nameOf = Schema.decodeUnknownOption(RunnerName);

const textOf = Schema.decodeUnknownOption(Schema.String);

const toolsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

const StoredRunner = Schema.Struct({
  name: RunnerName,
  token_hash: Schema.String,
  paired_at: Schema.Number,
  last_hello: Schema.NullOr(Schema.Number),
  os: Schema.NullOr(Schema.String),
  arch: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  tools: Schema.String,
  online: Schema.Number,
});

const storedOf = Schema.decodeUnknownOption(StoredRunner);

type Pending = {
  readonly name: string;
  readonly socket: WebSocket;
  readonly writer: WritableStreamDefaultWriter<Uint8Array>;
};

const secret = (bytes: number) => Hex.encode(crypto.getRandomValues(new Uint8Array(bytes)));

const lineOf = (frame: Relay) => new TextEncoder().encode(`${JSON.stringify(frame)}\n`);

const open = (socket: WebSocket) => socket.readyState === WebSocket.OPEN;

export const openRunners = (ctx: DurableObjectState) => {
  const sql = ctx.storage.sql;

  sql.exec(
    "CREATE TABLE IF NOT EXISTS runners (name TEXT PRIMARY KEY, token_hash TEXT NOT NULL, paired_at INTEGER NOT NULL, last_hello INTEGER, os TEXT, arch TEXT, version TEXT, tools TEXT NOT NULL DEFAULT '[]', online INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS runner_codes (code_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  );
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));

  const pending = new Map<string, Pending>();

  const stored = (name: string) =>
    sql
      .exec("SELECT * FROM runners WHERE name = ?", name)
      .toArray()
      .flatMap((raw) => Option.toArray(storedOf(raw)))[0];

  const sockets = (name: string) => ctx.getWebSockets(runnerTag(name)).filter(open);

  const greeted = (name: string) =>
    (stored(name)?.online ?? 0) === 1 ? sockets(name)[0] : undefined;

  const waiting = new Map<
    string,
    { socket: WebSocket; finish: (value: LocalReply["result"]) => void }
  >();

  const bridge: Bridge = async (name, server, call) => {
    const socket = greeted(name);

    if (!socket) {
      return { ok: false, reason: "MCP runner is offline." };
    }

    const id = crypto.randomUUID();
    const frame = { mcp: "request", server, id, ...(call && { call }) } satisfies LocalMcp;
    const relay = Promise.withResolvers<LocalReply["result"]>();

    const timer = setTimeout(
      () => relay.resolve({ ok: false, reason: "MCP runner timed out. The outcome is unknown." }),
      115_000,
    );

    waiting.set(id, { socket, finish: relay.resolve });

    try {
      socket.send(JSON.stringify(frame));

      return await relay.promise;
    } finally {
      waiting.delete(id);
      clearTimeout(timer);
    }
  };

  const lose = (socket: WebSocket, reason: string) => {
    for (const call of waiting.values()) {
      if (call.socket === socket) {
        call.finish({ ok: false, reason });
      }
    }

    for (const [id, entry] of pending) {
      if (entry.socket === socket) {
        pending.delete(id);
        void entry.writer
          .write(lineOf(Relay.cases.lost.make({ id, reason })))
          .then(async () => entry.writer.close())
          .catch(() => undefined);
      }
    }
  };

  const view = (runner: typeof StoredRunner.Type) => {
    const live = sockets(runner.name);

    const seen = live
      .map((socket) => ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0)
      .reduce((latest, at) => Math.max(latest, at), runner.last_hello ?? 0);

    return {
      name: runner.name,
      os: runner.os,
      arch: runner.arch,
      version: runner.version,
      tools: Option.getOrElse(toolsOf(runner.tools), () => []),
      pairedAt: runner.paired_at,
      lastSeen: seen === 0 ? null : seen,
      online: runner.online === 1 && live.length > 0,
    } satisfies RunnerView;
  };

  const list = () =>
    sql
      .exec("SELECT * FROM runners ORDER BY name")
      .toArray()
      .flatMap((raw) => Option.toArray(storedOf(raw)))
      .map(view);

  const mint = async () => {
    const code = secret(16);

    const expiresAt = Date.now() + CODE_TTL_MS;

    const hash = await sha256(code);

    sql.exec("DELETE FROM runner_codes WHERE expires <= ?", Date.now());
    sql.exec("INSERT INTO runner_codes (code_hash, expires) VALUES (?, ?)", hash, expiresAt);

    return { code, expiresAt } satisfies NewCode;
  };

  const pair = async (request: Request) => {
    const body = pairOf(await request.text());

    if (Option.isNone(body)) {
      return refuse(new BadPair());
    }

    const hash = await sha256(body.value.code);

    const token = secret(32);

    const tokenHash = await sha256(token);

    const consumed = sql.exec(
      "DELETE FROM runner_codes WHERE code_hash = ? AND expires > ?",
      hash,
      Date.now(),
    ).rowsWritten;

    if (consumed === 0) {
      return refuse(new CodeRefused());
    }

    sql.exec(
      "INSERT INTO runners (name, token_hash, paired_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET token_hash = excluded.token_hash, paired_at = excluded.paired_at",
      body.value.name,
      tokenHash,
      Date.now(),
    );

    for (const socket of sockets(body.value.name)) {
      lose(socket, "the runner was paired again");
      socket.close(REPLACED, "replaced");
    }

    return Response.json({ name: body.value.name, token });
  };

  const remove = (name: string) => {
    const known = stored(name);

    if (known === undefined) {
      return refuse(new NoRunner({ name }));
    }

    sql.exec("DELETE FROM runners WHERE name = ?", name);

    for (const socket of sockets(name)) {
      lose(socket, "the runner was revoked");
      socket.send(JSON.stringify(Down.cases.revoked.make({ reason: "revoked" })));
      socket.close(REVOKED, "REVOKED");
    }

    return new Response(null, { status: 204 });
  };

  const connect = async (request: Request, raw: string) => {
    const name = nameOf(decodeURIComponent(raw));

    const token = bearer(request);

    const known = Option.isSome(name) ? stored(name.value) : undefined;

    if (known === undefined || token === undefined || (await sha256(token)) !== known.token_hash) {
      return refuse(new Unauthorized());
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return refuse(new UpgradeRequired());
    }

    for (const socket of sockets(known.name)) {
      lose(socket, "the runner connected again");
      socket.close(REPLACED, "replaced");
    }

    sql.exec("UPDATE runners SET online = 0 WHERE name = ?", known.name);

    const pair = new WebSocketPair();

    ctx.acceptWebSocket(pair[1], [runnerTag(known.name)]);

    return new Response(null, { status: 101, webSocket: pair[0] });
  };

  const hello = (socket: WebSocket, name: string, frame: Hello) => {
    if (frame.protocol !== PROTOCOL) {
      socket.close(OUTDATED, `raiden speaks runner protocol ${PROTOCOL}`);

      return;
    }

    sql.exec(
      "UPDATE runners SET last_hello = ?, os = ?, arch = ?, version = ?, tools = ?, online = 1 WHERE name = ?",
      Date.now(),
      frame.os,
      frame.arch,
      frame.version,
      JSON.stringify(frame.tools),
      name,
    );
  };

  const relay = (
    socket: WebSocket,
    name: string,
    frame: Exclude<Up, { readonly _tag: "hello" | "ping" }>,
  ) => {
    const entry = pending.get(frame.id);

    if (entry === undefined || entry.socket !== socket || entry.name !== name) {
      return;
    }

    void entry.writer.write(lineOf(frame)).catch(() => undefined);

    if (Up.guards.exit(frame) || Up.guards.refused(frame)) {
      pending.delete(frame.id);
      void entry.writer.close().catch(() => undefined);
    }
  };

  return {
    bridge,
    route: async (request: Request, pathname: string) => {
      const socket = RUNNER_PATH.exec(pathname)?.[1];

      if (socket !== undefined) {
        return connect(request, socket);
      }

      if (pathname === "/api/runners" && request.method === "GET") {
        return Response.json({ runners: list() });
      }

      if (pathname === "/api/runners/codes" && request.method === "POST") {
        return Response.json(await mint());
      }

      if (pathname === "/api/runners/pair" && request.method === "POST") {
        return pair(request);
      }

      const named = RUNNERS_PATH.exec(pathname)?.[1];

      if (named !== undefined && request.method === "DELETE") {
        return remove(decodeURIComponent(named));
      }

      return undefined;
    },
    owns: (socket: WebSocket) => runnerOf(ctx.getTags(socket)) !== undefined,
    message: (socket: WebSocket, data: string | ArrayBuffer) => {
      const name = runnerOf(ctx.getTags(socket));

      const reply = Option.flatMap(textOf(data), localReply);

      if (Option.isSome(reply)) {
        const call = waiting.get(reply.value.id);

        if (call?.socket === socket) {
          call.finish(reply.value.result);
        }

        return;
      }

      const frame = Option.flatMap(textOf(data), upOf);

      if (name === undefined || Option.isNone(frame) || stored(name) === undefined) {
        socket.close(1008, "Unexpected frame.");

        return;
      }

      Up.match(frame.value, {
        hello: (each) => hello(socket, name, each),
        ping: () => socket.send(PONG),
        need: (each) => relay(socket, name, each),
        output: (each) => relay(socket, name, each),
        changed: (each) => relay(socket, name, each),
        exit: (each) => relay(socket, name, each),
        refused: (each) => relay(socket, name, each),
      });
    },
    closed: (socket: WebSocket) => {
      const name = runnerOf(ctx.getTags(socket));

      lose(socket, "the runner disconnected");

      if (name !== undefined && sockets(name).every((each) => each === socket)) {
        sql.exec("UPDATE runners SET online = 0 WHERE name = ?", name);
      }
    },
    known: (name: string) => stored(name) !== undefined,
    exec: (name: string, frame: ExecFrame) => {
      const socket = greeted(name);

      if (socket === undefined || pending.has(frame.id)) {
        return null;
      }

      const stream = new TransformStream<Uint8Array, Uint8Array>();

      pending.set(frame.id, { name, socket, writer: stream.writable.getWriter() });
      socket.send(JSON.stringify(frame));

      return stream.readable;
    },
    send: (name: string, frame: Down) => {
      const socket = greeted(name);

      if (socket === undefined) {
        return false;
      }

      socket.send(JSON.stringify(frame));

      return true;
    },
  };
};
