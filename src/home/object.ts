import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { CreateSession, ListFrame, Row, VaultBody } from "../protocol/home.ts";
import type { Listing } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { IdempotencyKey } from "../protocol/session.ts";
import { keep } from "../session/fold.ts";
import { Ui } from "../session/state.ts";
import type { Published } from "../session/state.ts";
import { answer, BadBody, Conflict, NoKey } from "./contract.ts";
import { checkToken, openVault } from "./vault.ts";

export const OWNER = "owner";

export const LIST_READ_ONLY = "The session list is read-only.";

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({ ...Row.fields, ui: Schema.fromJsonString(Ui) }),
);

const repoOf = Schema.decodeUnknownOption(Schema.Struct({ repo: Schema.String }));

const createOf = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String, key: Schema.String, body: Schema.String }),
);

const PROMPT_CHARS = 120;

export const digest = async (repo: string, text: string) => {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([repo, text])),
  );

  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

const keyOf = Schema.decodeUnknownOption(IdempotencyKey);

const sessionOf = Schema.decodeUnknownOption(Schema.fromJsonString(CreateSession));

const vaultOf = Schema.decodeUnknownOption(Schema.fromJsonString(VaultBody));

export class Home extends DurableObject<Env> {
  #vault = openVault(this.ctx.storage.sql);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS projects (repo TEXT PRIMARY KEY)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, repo TEXT NOT NULL, prompt TEXT NOT NULL, title TEXT, rev INTEGER NOT NULL, ui TEXT NOT NULL, updated INTEGER NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS creates (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, body TEXT NOT NULL)",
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

  #createFor(id: string, key: string) {
    const [stored] = this.ctx.storage.sql
      .exec("SELECT id, key, body FROM creates WHERE id = ? OR key = ?", id, key)
      .toArray()
      .flatMap((raw) => Option.toArray(createOf(raw)));

    return stored;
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

    const hash = await digest(repo, text);

    const stored = this.#createFor(id, key.value);

    if (stored === undefined && this.#row(id) === undefined) {
      const row = {
        id,
        repo,
        prompt: firstLine(text).slice(0, PROMPT_CHARS),
        title: null,
        rev: 0,
        ui: Ui.cases.new.make({}),
        updated: Date.now(),
      } satisfies Row;

      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO projects (repo) VALUES (?)", repo);
      this.ctx.storage.sql.exec(
        "INSERT INTO creates (id, key, body) VALUES (?, ?, ?)",
        id,
        key.value,
        hash,
      );
      this.#write(row);
      this.#broadcast(row);
    } else if (stored?.id !== id || stored.key !== key.value || stored.body !== hash) {
      return answer(new Conflict({ id }));
    }

    const receipt = await this.env.Session.getByName(id).begin(repo, text, key.value);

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

  tokenForProxy(id: string) {
    return { repo: this.#row(id)?.repo ?? null, token: this.#vault.token() };
  }

  repo(id: string) {
    return this.#row(id)?.repo ?? null;
  }

  refused(token: string) {
    this.#vault.refuse(token);
  }

  async #store(request: Request) {
    const body = vaultOf(await request.text());

    if (Option.isNone(body)) {
      return Response.json({ error: 'The body must be {"token": <string>}.' }, { status: 400 });
    }

    const status = await checkToken(body.value.token);

    if (status === 401) {
      return Response.json({ error: "GitHub refused this token." }, { status: 422 });
    }

    if (status !== 200) {
      return Response.json({ error: `GitHub answered ${status}.` }, { status: 502 });
    }

    this.#vault.store(body.value.token);

    return Response.json({ github: this.#vault.status() });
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

    if (pathname === "/api/vault" && request.method === "GET") {
      return Response.json({ github: this.#vault.status() });
    }

    if (pathname === "/api/vault/github" && request.method === "PUT") {
      return this.#store(request);
    }

    if (pathname === "/api/sessions" && request.method === "GET") {
      return Response.json(this.#listing());
    }

    if (pathname === "/api/sessions" && request.method === "POST") {
      return this.#create(request);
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
