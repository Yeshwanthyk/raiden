import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { CreateProject, CreateSession, ListFrame, Row } from "../protocol/home.ts";
import type { Listing } from "../protocol/home.ts";
import { IdempotencyKey } from "../protocol/session.ts";
import { keep } from "../session/fold.ts";
import { Ui } from "../session/state.ts";
import type { Published } from "../session/state.ts";
import { answer, BadBody, Conflict, NoKey } from "./contract.ts";

export const OWNER = "owner";

export const LIST_READ_ONLY = "The session list is read-only.";

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({ ...Row.fields, ui: Schema.fromJsonString(Ui) }),
);

const repoOf = Schema.decodeUnknownOption(Schema.Struct({ repo: Schema.String }));

const keyRowOf = Schema.decodeUnknownOption(Schema.Struct({ key: Schema.String }));

const keyOf = Schema.decodeUnknownOption(IdempotencyKey);

const projectOf = Schema.decodeUnknownOption(Schema.fromJsonString(CreateProject));

const sessionOf = Schema.decodeUnknownOption(Schema.fromJsonString(CreateSession));

export class Home extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS projects (repo TEXT PRIMARY KEY)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, repo TEXT NOT NULL, prompt TEXT NOT NULL, title TEXT, rev INTEGER NOT NULL, ui TEXT NOT NULL, updated INTEGER NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS creates (id TEXT PRIMARY KEY, key TEXT NOT NULL)",
    );
  }

  #row(id: string) {
    const [row] = this.ctx.storage.sql
      .exec("SELECT * FROM sessions WHERE id = ?", id)
      .toArray()
      .flatMap((raw) => Option.toArray(rowOf(raw)));

    return row;
  }

  #write(row: Row) {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, ?, ?, ?, ?, ?, ?)",
      row.id,
      row.repo,
      row.prompt,
      row.title,
      row.rev,
      JSON.stringify(row.ui),
      row.updated,
    );
  }

  #broadcast(row: Row) {
    const frame = JSON.stringify(ListFrame.cases.row.make({ row }));

    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(frame);
      }
    }
  }

  #listing() {
    const sql = this.ctx.storage.sql;

    return {
      projects: sql
        .exec("SELECT repo FROM projects ORDER BY repo")
        .toArray()
        .flatMap((raw) => Option.toArray(Option.map(repoOf(raw), (project) => project.repo))),
      sessions: sql
        .exec("SELECT * FROM sessions ORDER BY updated DESC")
        .toArray()
        .flatMap((raw) => Option.toArray(rowOf(raw))),
    } satisfies Listing;
  }

  #keyFor(id: string) {
    const [stored] = this.ctx.storage.sql
      .exec("SELECT key FROM creates WHERE id = ?", id)
      .toArray()
      .flatMap((raw) => Option.toArray(keyRowOf(raw)));

    return stored?.key;
  }

  async #project(request: Request) {
    if (Option.isNone(keyOf(request.headers.get("Idempotency-Key")))) {
      return answer(new NoKey());
    }

    const body = projectOf(await request.text());

    if (Option.isNone(body)) {
      return answer(new BadBody());
    }

    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO projects (repo) VALUES (?)", body.value.repo);

    return Response.json({ repo: body.value.repo });
  }

  async #create(request: Request) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return answer(new NoKey());
    }

    const body = sessionOf(await request.text());

    if (Option.isNone(body)) {
      return answer(new BadBody());
    }

    const { id, repo, text } = body.value;

    const existing = this.#row(id);

    if (existing === undefined) {
      const row = {
        id,
        repo,
        prompt: text,
        title: null,
        rev: 0,
        ui: Ui.cases.new.make({}),
        updated: Date.now(),
      } satisfies Row;

      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO projects (repo) VALUES (?)", repo);
      this.ctx.storage.sql.exec("INSERT INTO creates (id, key) VALUES (?, ?)", id, key.value);
      this.#write(row);
      this.#broadcast(row);
    } else if (existing.repo !== repo || this.#keyFor(id) !== key.value) {
      return answer(new Conflict({ id }));
    }

    const receipt = await this.env.Session.getByName(id).begin(text, key.value);

    return Response.json({ id, accepted: receipt.accepted }, { status: 202 });
  }

  #live(request: Request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }

    const pair = new WebSocketPair();

    this.ctx.acceptWebSocket(pair[1]);

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  publish(id: string, incoming: Published) {
    const stored = this.#row(id);

    if (stored === undefined) {
      return { known: false, titled: false };
    }

    if (keep({ rev: stored.rev, ui: stored.ui }, incoming) === incoming) {
      const row = { ...stored, rev: incoming.rev, ui: incoming.ui, updated: Date.now() };

      this.#write(row);
      this.#broadcast(row);
    }

    return { known: true, titled: stored.title !== null };
  }

  title(id: string, title: string) {
    const written = this.ctx.storage.sql.exec(
      "UPDATE sessions SET title = ? WHERE id = ? AND title IS NULL",
      title,
      id,
    ).rowsWritten;

    const row = this.#row(id);

    if (written > 0 && row !== undefined) {
      this.#broadcast(row);
    }

    return written > 0;
  }

  override async fetch(request: Request) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/live") {
      return this.#live(request);
    }

    if (pathname === "/api/sessions" && request.method === "GET") {
      return Response.json(this.#listing());
    }

    if (pathname === "/api/sessions" && request.method === "POST") {
      return this.#create(request);
    }

    if (pathname === "/api/projects" && request.method === "POST") {
      return this.#project(request);
    }

    return Response.json({ error: "Not found." }, { status: 404 });
  }

  override webSocketMessage(socket: WebSocket) {
    socket.close(1008, LIST_READ_ONLY);
  }

  override webSocketClose(socket: WebSocket, code: number, reason: string) {
    if (socket.readyState !== WebSocket.CLOSED && code !== 1005 && code !== 1006) {
      socket.close(code, reason);
    }
  }
}
