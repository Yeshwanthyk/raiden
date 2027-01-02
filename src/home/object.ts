import type { Usage } from "@earendil-works/pi-ai";
import type { Assignment, Base } from "../session/handoff.ts";
import { createAI } from "agents/models/pi-ai";
import { generateSubtitle } from "./subtitle.ts";
import { DurableObject } from "cloudflare:workers";
import { sha256 } from "../core/sha256.ts";
import { keyOf as fileKey } from "../files/store.ts";
import { Effect, Layer, Option, Predicate, Record as Dict, Result, Schema } from "effect";
import { openEdge } from "../core/edge.ts";
import {
  CreateSession,
  ForkSession,
  homeApi,
  ListFrame,
  PageQuery,
  Preferences,
  Row,
  Spend,
  ScanBody,
  SessionIdentity,
  SECRETS_SCAN,
  VaultBody,
} from "../protocol/home.ts";
import type { Deleted, Listing, RepoPage, ScanAnswer, SessionKind } from "../protocol/home.ts";
import { captainName, firstLine } from "../protocol/list.ts";
import { IdempotencyKey } from "../protocol/session.ts";
import { keep } from "../session/fold.ts";
import { isWorking, Ui } from "../session/state.ts";
import { notInCrew, unfinished } from "../session/subagents.ts";
import type { Published } from "../session/state.ts";
import { answer, BadBody, Busy, Conflict, NoKey, Unforkable } from "./contract.ts";
import { probeModel, testCall } from "../providers/catalog.ts";
import { bridgesOf } from "../providers/bridges.ts";
import {
  afterRenew,
  begin,
  DEVICE_CODE_TTL_MS,
  poll,
  POLL_BACKOFF_CAP_MS,
  renew,
  RENEW_BEFORE_MS,
} from "../providers/chatgpt.ts";
import type { ChatGptLogin, Fetch } from "../providers/chatgpt.ts";
import {
  available,
  bedrockKeyOf,
  DEFAULT_MODEL,
  localDefault,
  startingModel,
  KeyBody,
  lockedOut,
  Login,
  offered,
  unmatched,
  unlocked,
  Vendor,
  VERIFICATION_URL,
} from "../providers/contract.ts";
import type { ModelChoice, ModelsStatus } from "../providers/contract.ts";
import { localRuntime } from "../access/contract.ts";
import { checkToken, openVault } from "./vault.ts";
import { AutomationArgs, FOLLOW_KEY, TASK_KEY } from "../protocol/automation.ts";
import { openFeed } from "./feed.ts";
import { openAutomations } from "./automations.ts";
import { evaluateCheck } from "./check.ts";
import { openDesk } from "./desk.ts";
import { openReceiver } from "./event-receiver.ts";
import { openMcpEvents } from "./mcp-events.ts";
import { blockersOf, DismissBody, FeedbackBody } from "../protocol/desk.ts";
import type { AnsweredBy, DeskView, Posted, Tracked, TrackPosted } from "../protocol/desk.ts";
import { listRepos } from "../github/repos.ts";
import { Instructions, SkillSource } from "../protocol/skills.ts";
import { openOptMem } from "./optmem.ts";
import { MEMO_BOX } from "./memo.ts";
import type { OptMemArgs } from "../protocol/optmem.ts";
import { openSkills, syncSkills } from "./skills.ts";
import { openRunners } from "./runners.ts";
import type { Down, ExecFrame } from "../runner/contract.ts";
import { NoRunner, refuse } from "../runner/contract.ts";
import { openMcp, executeMcp, mcpRoute, sessionTools, feedTools } from "./mcp.ts";
import { BoxRow, CreateBoxBody, UpdateBoxBody } from "../protocol/box.ts";
import { MCP_SERVERS_PATH, MCP_CALLBACK, MCP_ANSWER } from "../protocol/mcp.ts";
import { Repo, sameRepo } from "../protocol/repo.ts";

export const OWNER = "owner";

export const LIST_READ_ONLY = "The session list is read-only.";

const dbRowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Row.fields,
    ui: Schema.fromJsonString(Ui),
    spend: Schema.optional(Schema.NullOr(Schema.fromJsonString(Spend))),
    settled: Schema.optional(Schema.NullOr(Schema.Union([Schema.Boolean, Schema.Number]))),
  }),
);

const rowOf = (raw: Readonly<Record<string, SqlStorageValue>>) =>
  Option.map(
    dbRowOf(raw.avatar === "capy" ? { ...raw, avatar: "amber" } : raw),
    (row) =>
      ({
        ...row,
        repo: row.repo === "" ? null : row.repo,
        settled: row.settled === true || row.settled === 1,
      }) satisfies Row,
  );

const repoOf = Schema.decodeUnknownOption(Schema.Struct({ repo: Schema.String }));

const operations = new Map<string, keyof typeof homeApi>(
  Dict.toEntries(homeApi).map(([name, [path, method]]) => [`${method} ${path}`, name] as const),
);

const createOf = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String, key: Schema.String, body: Schema.String }),
);

const PROMPT_CHARS = 120;

const feedbackOf = Schema.decodeUnknownOption(Schema.fromJsonString(FeedbackBody));

const dismissOf = Schema.decodeUnknownOption(Schema.fromJsonString(DismissBody));

type ChildKind = Exclude<SessionKind, "captain">;

type Placed = {
  readonly title?: string | undefined;
  readonly parent?: string | null | undefined;
};

export const digest = async (
  repo: Row["repo"],
  text: string,
  model?: ModelChoice,
  placed: Placed = {},
  files: ReadonlyArray<string> = [],
) => {
  const payload = [
    repo,
    text,
    ...(model === undefined ? [] : [model.provider, model.model]),
    ...(model?.effort === undefined ? [] : [model.effort]),
    ...(placed.title === undefined ? [] : [{ title: placed.title }]),
    ...(placed.parent === undefined || placed.parent === null ? [] : [{ parent: placed.parent }]),
    ...(files.length === 0 ? [] : [{ files }]),
  ];

  return sha256(JSON.stringify(payload));
};

const spawnRefusal = (parent: Row, grandparent: Row | undefined, childKind: ChildKind) => {
  if (parent.kind === "subagent") {
    return "Subagents cannot spawn further children.";
  }

  if (childKind === "session" && parent.kind !== "captain") {
    return "Only a Captain can spawn a Thread.";
  }

  const nested = parent.parent !== undefined && parent.parent !== null;

  return nested && (parent.kind !== "session" || grandparent?.kind !== "captain")
    ? "Only a Captain or its direct Threads can spawn children."
    : undefined;
};

const keyOf = Schema.decodeUnknownOption(IdempotencyKey);

const sessionOf = Schema.decodeUnknownOption(Schema.fromJsonString(CreateSession));

const forkOf = Schema.decodeUnknownOption(Schema.fromJsonString(ForkSession));

const vaultOf = Schema.decodeUnknownOption(Schema.fromJsonString(VaultBody));

const keyBodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(KeyBody));

const vendorOf = Schema.decodeUnknownOption(Vendor);

const KEY_PATH = /^\/api\/models\/keys\/([a-z-]+)$/u;

const IDENTITY_PATH = /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})$/u;

const identityOf = Schema.decodeUnknownOption(Schema.fromJsonString(SessionIdentity));

const preferencesOf = Schema.decodeUnknownOption(Schema.fromJsonString(Preferences));

const defaultModel = { provider: DEFAULT_MODEL.provider, model: DEFAULT_MODEL.id };

const SETTLE_PATH = /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})\/(settle|unsettle)$/u;

const EXPIRED = "The code expired before it was entered. Start again.";

const scanOf = Schema.decodeUnknownOption(Schema.fromJsonString(ScanBody));

const pageOf = Schema.decodeUnknownOption(PageQuery);

const sourceOf = Schema.decodeUnknownOption(Schema.fromJsonString(SkillSource));

const instructionsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Instructions));

const boxRowOf = Schema.decodeUnknownOption(
  Schema.Struct({
    ...BoxRow.fields,
    projects: Schema.fromJsonString(Schema.Array(Repo)),
  }),
);

const BOXES =
  "SELECT id, repo, name, kind, description, setup, command, port, updated, guide, (SELECT json_group_array(repo) FROM (SELECT repo FROM box_projects WHERE box_id = boxes.id ORDER BY repo)) AS projects FROM boxes";

const VISIBLE =
  "(repo = ? COLLATE NOCASE OR id IN (SELECT box_id FROM box_projects WHERE repo = ? COLLATE NOCASE))";

const RESPELLED =
  "SELECT later.repo FROM projects later JOIN projects first ON first.repo = later.repo COLLATE NOCASE AND first.rowid < later.rowid";

export const writeActivity = (
  sql: SqlStorage,
  id: string,
  generation: number,
  activity: string | null,
) =>
  sql.exec(
    "UPDATE sessions SET activity = ? WHERE id = ? AND EXISTS (SELECT 1 FROM activity_clock WHERE id = ? AND generation = ?)",
    activity,
    id,
    id,
    generation,
  ).rowsWritten > 0;

export const respell = (sql: SqlStorage) => {
  if (sql.exec("PRAGMA index_info(projects_repo)").toArray().length > 0) {
    return;
  }

  for (const table of ["sessions", "boxes", "box_projects"]) {
    sql.exec(
      `UPDATE OR IGNORE ${table} SET repo = (SELECT first.repo FROM projects first WHERE first.repo = ${table}.repo COLLATE NOCASE ORDER BY first.rowid LIMIT 1) WHERE repo IN (${RESPELLED})`,
    );
  }

  sql.exec(`DELETE FROM box_projects WHERE repo IN (${RESPELLED})`);
  sql.exec(
    "DELETE FROM box_projects WHERE EXISTS (SELECT 1 FROM boxes WHERE boxes.id = box_id AND boxes.repo = box_projects.repo COLLATE NOCASE)",
  );
  sql.exec(`DELETE FROM projects WHERE repo IN (${RESPELLED})`);
  sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS projects_repo ON projects (repo COLLATE NOCASE)");
};

const clashOf = (a: BoxRow, b: BoxRow, repo: string) => {
  if (a.id === b.id) {
    return undefined;
  }

  if (a.name === b.name) {
    return `A Box named "${a.name}" is already visible in ${repo}.`;
  }

  return a.name === b.id || a.id === b.name
    ? `Box name "${a.name === b.id ? a.name : b.name}" matches another Box's id in ${repo}.`
    : undefined;
};

const createBoxOf = Schema.decodeUnknownOption(Schema.fromJsonString(CreateBoxBody));

const updateBoxOf = Schema.decodeUnknownOption(Schema.fromJsonString(UpdateBoxBody));

const BOX_PATH = /^\/api\/boxes\/(box_[A-Za-z0-9_-]{1,56})$/u;

const network: Fetch = async (input, init) => fetch(input, init);

export class Home extends DurableObject<Env> {
  #ai = createAI({ binding: this.env.AI });

  #vault = openVault(this.ctx.storage.sql);

  #edge = openEdge(Layer.empty);

  #renewing: Promise<string | null> | undefined;

  #optmem = openOptMem(this.ctx.storage.sql, async (job) =>
    this.env.Box.getByName(MEMO_BOX).memo(job),
  );

  #memoryRoot(session: string) {
    const row = this.#row(session);

    if (
      !row ||
      row.parent !== null ||
      (row.kind !== "session" && row.kind !== "captain") ||
      Ui.guards.deleted(row.ui)
    ) {
      return undefined;
    }

    const task = this.ctx.storage.sql
      .exec("SELECT 1 FROM creates WHERE id = ? AND key = ?", session, TASK_KEY + session)
      .toArray();

    return task.length === 0 ? row : undefined;
  }

  optmemScopes(session: string) {
    return this.#optmem.scopes(this.#memoryRoot(session));
  }

  optmemSelection(session: string, ids: ReadonlyArray<string>) {
    return this.#optmem.select(this.#memoryRoot(session), ids);
  }

  async optmem(session: string, args: OptMemArgs) {
    try {
      return await this.#optmem.call(this.#memoryRoot(session), args);
    } catch {
      return "OptMem unavailable. Continue without shared memory.";
    }
  }

  #skills = openSkills(this.ctx.storage);

  #syncing = false;

  #runners = openRunners(this.ctx);

  #mcp = openMcp(this.ctx.storage.sql, {
    local: localRuntime(this.env),
    bridge: this.#runners.bridge,
    notify: () => this.#broadcastFrame(JSON.stringify(ListFrame.cases.mcp.make({}))),
  });

  #desk = openDesk(this.ctx.storage.sql);

  #events = openMcpEvents(network, this.#mcp, this.#vault);
  #receiver: ReturnType<typeof openReceiver> = openReceiver(
    this.ctx.storage,
    this.#vault,
    (id, revision, event) => this.#checks.signal(id, revision, event),
  );

  #feed = openFeed(this.ctx.storage, {
    tools: (source) => {
      const tools = feedTools(this.#mcp, this.#vault, { source });
      const server = source.action?.server;

      return server && server !== source.server
        ? [
            ...tools,
            ...feedTools(this.#mcp, this.#vault, { server, audience: source.audience ?? "main" }),
          ]
        : tools;
    },
    invoke: async (id, server, name, args, audience, revision, authorized) =>
      executeMcp(
        network,
        this.#mcp,
        this.#vault,
        "feed:" + id,
        audience,
        server,
        name,
        args,
        revision,
        authorized,
      ),
    active: (id, revision) => this.#checks.enabled(id, revision),
    changed: () => {
      this.#deskChanged();
      this.ctx.waitUntil(this.#arm());
    },
  });
  async recordPattern(target: string, text: string) {
    const row = this.#row(target);

    if (row && row.kind !== "subagent" && !this.resting(target)) {
      await this.#feed.record(target, text);
    }
  }
  #checks = openAutomations(this.ctx.storage, {
    feed: this.#feed,
    events: this.#events,
    receiver: this.#receiver,
    dismiss: (id) => this.#desk.dismiss(id, Date.now()),
    resurface: (id) => this.#desk.resurface(id, Date.now()),
    lookup: async (rule, operation) =>
      this.env.Session.getByName(rule.target).lookupFollow(rule.id, operation),
    follow: async (rule, operation) =>
      this.env.Session.getByName(rule.target).followAutomation(
        rule.id,
        rule.revision,
        operation,
        rule.prompt,
      ),
    row: (id) => this.#row(id),
    crew: (id) => this.#crew(id),
    resting: (id) => this.resting(id),
    desk: () => this.#desk.view(Date.now()),
    models: () => this.models(),
    githubToken: () => this.#vault.token(),
    startTask: async (rule, id, target) => {
      const key = TASK_KEY + id;

      const text = `Scheduled task · ${rule.name}\n\n${rule.prompt}`.replaceAll(
        /<(?=raiden-)/giu,
        "<\u200B",
      );

      this.#register(key, id, {
        id,
        repo: target.repo,
        prompt: firstLine(rule.prompt).slice(0, PROMPT_CHARS),
        title: `Run · ${rule.name}`.slice(0, 80).trim(),
        parent: null,
        kind: "session",
        runner: target.runner ?? null,
      });

      const result = await this.env.Session.getByName(id).begin(
        target.repo,
        text,
        key,
        undefined,
        rule.choice,
        target.runner ?? undefined,
        "session",
      );

      if (!result.accepted) {
        throw new Error("Task Thread was not started.");
      }
    },
    stopTask: async (id) => this.env.Session.getByName(id).stopTask(),
    evaluate: async (rule, facts, signal) =>
      evaluateCheck(this.env, this.#ai, async (id) => this.modelKey(id), rule, facts, signal),
    post: (target, call, brief) => this.#desk.brief(target, call, brief, Date.now()),
    changed: () => {
      this.#deskChanged();
      this.ctx.waitUntil(this.#arm());
    },
    later: (work) => this.ctx.waitUntil(work),
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS projects (repo TEXT PRIMARY KEY)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, repo TEXT NOT NULL, prompt TEXT NOT NULL, title TEXT, rev INTEGER NOT NULL, ui TEXT NOT NULL, updated INTEGER NOT NULL, parent TEXT, kind TEXT NOT NULL DEFAULT 'session', settled INTEGER NOT NULL DEFAULT 0, forkedFrom TEXT, runner TEXT, summary TEXT, avatar TEXT, spend TEXT)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS creates (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, body TEXT NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS boxes (id TEXT PRIMARY KEY, repo TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'container', description TEXT NOT NULL, setup TEXT NOT NULL, command TEXT NOT NULL, port INTEGER NOT NULL, updated INTEGER NOT NULL, guide TEXT NOT NULL DEFAULT '', UNIQUE(repo, name))",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS box_projects (box_id TEXT NOT NULL, repo TEXT NOT NULL, PRIMARY KEY (box_id, repo))",
    );

    const boxCols = new Set(
      ctx.storage.sql
        .exec("PRAGMA table_info(boxes)")
        .toArray()
        .map((col) => String(col.name)),
    );

    if (!boxCols.has("guide")) {
      ctx.storage.sql.exec("ALTER TABLE boxes ADD COLUMN guide TEXT NOT NULL DEFAULT ''");
    }

    if (!boxCols.has("kind")) {
      ctx.storage.sql.exec("ALTER TABLE boxes ADD COLUMN kind TEXT NOT NULL DEFAULT 'container'");
    }

    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS preferences (slot INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    );

    const cols = new Set(
      ctx.storage.sql
        .exec("PRAGMA table_info(sessions)")
        .toArray()
        .map((col) => String(col.name)),
    );

    if (!cols.has("parent")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN parent TEXT");
    }

    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent)");

    if (!cols.has("kind")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'session'");
    }

    if (!cols.has("settled")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN settled INTEGER NOT NULL DEFAULT 0");
    }

    if (!cols.has("forkedFrom")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN forkedFrom TEXT");
    }

    if (!cols.has("runner")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN runner TEXT");
    }

    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS activity_clock (id TEXT PRIMARY KEY, generation INTEGER NOT NULL, fact TEXT NOT NULL)",
    );

    if (!cols.has("activity")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN activity TEXT");
    }

    if (!cols.has("summary")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN summary TEXT");
    }

    if (!cols.has("avatar")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN avatar TEXT");
    }

    if (!cols.has("spend")) {
      ctx.storage.sql.exec("ALTER TABLE sessions ADD COLUMN spend TEXT");
    }

    respell(ctx.storage.sql);
  }

  #decoded = new Map<string, { raw: Readonly<Record<string, SqlStorageValue>>; row: Row }>();

  #decode(raw: Readonly<Record<string, SqlStorageValue>>) {
    const id = String(raw.id);
    const cached = this.#decoded.get(id);

    if (cached !== undefined && Object.keys(raw).every((key) => cached.raw[key] === raw[key])) {
      return Option.some(cached.row);
    }

    const row = rowOf(raw);

    if (Option.isSome(row)) {
      if (this.#decoded.size >= 256) {
        this.#decoded.clear();
      }

      this.#decoded.set(id, { raw, row: row.value });
    }

    return row;
  }

  #row(id: string) {
    const [row] = this.ctx.storage.sql
      .exec("SELECT * FROM sessions WHERE id = ?", id)
      .toArray()
      .flatMap((raw) => Option.toArray(this.#decode(raw)));

    return row;
  }

  #leads(id: string, repo: Row["repo"]) {
    const row = this.#row(id);

    return (
      row?.kind === "captain" &&
      !Ui.guards.deleted(row.ui) &&
      (repo === null) === (row.repo === null)
    );
  }

  #write(row: Row) {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind, settled, forkedFrom, runner, activity, summary, avatar, spend) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      row.id,
      row.repo ?? "",
      row.prompt,
      row.title,
      row.rev,
      JSON.stringify(row.ui),
      row.updated,
      row.parent ?? null,
      row.kind ?? "session",
      row.settled === true ? 1 : 0,
      row.forkedFrom ?? null,
      row.runner ?? null,
      row.activity ?? null,
      row.summary ?? null,
      row.avatar ?? null,
      (row.spend ?? null) === null ? null : JSON.stringify(row.spend),
    );
  }

  #broadcastFrame(frame: string) {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN && !this.#runners.owns(socket)) {
        socket.send(frame);
      }
    }
  }

  #broadcast(row: Row) {
    this.#broadcastFrame(JSON.stringify(ListFrame.cases.row.make({ row })));
  }

  #refreshActivity(source: Row) {
    const parent = source.parent ? this.#row(source.parent) : undefined;

    const captain =
      source.kind === "captain"
        ? source
        : parent?.kind === "captain"
          ? parent
          : parent?.parent
            ? this.#row(parent.parent)
            : undefined;

    if (captain?.kind !== "captain" || Ui.guards.deleted(captain.ui) || captain.settled === true) {
      return;
    }

    const active = [
      ...this.crew(captain.id).toSorted((a, b) => a.id.localeCompare(b.id)),
      captain,
    ].filter((each) => !each.settled && isWorking(each.ui));

    const track = this.#desk.activeTrack(active.map((each) => each.id));
    const step = track?.steps.find((each) => each.state === "now");
    const [work] = active;

    const fact = track
      ? `${track.title}${step ? `: ${step.label}` : ""}`
      : work === undefined
        ? null
        : work.kind === "captain" || !work.title
          ? "Working on the current request"
          : `Working on ${work.title}`;

    const activity = fact !== null && fact.length > 120 && step ? step.label : fact;
    const key = JSON.stringify([track?.id ?? work?.id ?? null, activity]);

    const [next] = this.ctx.storage.sql
      .exec<{ generation: number }>(
        "INSERT INTO activity_clock (id, generation, fact) VALUES (?, 1, ?) ON CONFLICT(id) DO UPDATE SET generation = generation + 1, fact = excluded.fact WHERE fact != excluded.fact RETURNING generation",
        captain.id,
        key,
      )
      .toArray();

    if (!next) {
      return;
    }

    const { generation } = next;
    this.#applyActivity(captain.id, generation, activity);

    if (
      this.env.SUBTITLE_MODEL &&
      activity !== null &&
      (track || (work?.title && work.kind !== "captain"))
    ) {
      this.ctx.waitUntil(
        generateSubtitle(this.#ai, activity, this.env.SUBTITLE_MODEL)
          .then((line) => {
            if (line) {
              this.#applyActivity(captain.id, generation, line);
            }
          })
          .catch(() => undefined),
      );
    }
  }

  #applyActivity(id: string, generation: number, activity: string | null) {
    const row = this.#row(id);

    if (row === undefined || Ui.guards.deleted(row.ui) || row.settled === true) {
      return;
    }

    if (writeActivity(this.ctx.storage.sql, id, generation, activity)) {
      this.#broadcast({ ...row, activity });
    }
  }

  #reviews() {
    const count = this.ctx.storage.sql
      .exec(
        "SELECT count(*) AS n FROM (SELECT state,wake FROM feed_cards ORDER BY state='open' DESC,rowid DESC LIMIT 100) WHERE state='open' AND wake IS NULL",
      )
      .one();

    return this.#desk.reviews() + Number(count.n);
  }

  #deskChanged() {
    this.#broadcastFrame(JSON.stringify(ListFrame.cases.desk.make({ reviews: this.#reviews() })));
  }

  track(session: string, call: string, posted: TrackPosted) {
    const row = this.#row(session);

    if (row === undefined || Ui.guards.deleted(row.ui)) {
      return "gone" satisfies Tracked;
    }

    const tracking = this.#desk.track(session, call, posted, Date.now());

    if (tracking === "tracked") {
      this.#refreshActivity(row);
      this.#deskChanged();
    }

    return tracking;
  }

  brief(session: string, call: string, posted: Posted) {
    const row = this.#row(session);

    if (row === undefined || Ui.guards.deleted(row.ui)) {
      return false;
    }

    if (this.#desk.brief(session, call, posted, Date.now())) {
      this.#deskChanged();
    }

    return true;
  }

  deskAnswered(session: string, call: string, by: AnsweredBy) {
    if (this.#desk.answered(session, call, by, Date.now())) {
      if (this.#checks.published(session)) {
        this.ctx.waitUntil(this.#arm());
      }

      this.#deskChanged();
    }
  }

  deskStale(session: string, call: string) {
    this.#desk.stale(session, call, Date.now());
    this.#deskChanged();
  }

  deskGuidance(session: string) {
    const repo = this.#row(session)?.repo;

    if (repo === undefined) {
      return "";
    }

    if (repo === null) {
      return this.#desk.guidance([session]);
    }

    const peers = this.ctx.storage.sql
      .exec("SELECT id FROM sessions WHERE repo = ? COLLATE NOCASE", repo)
      .toArray()
      .map((each) => String(each["id"]));

    return this.#desk.guidance(peers);
  }

  #deskView() {
    return Response.json(this.#desk.view(Date.now()) satisfies DeskView);
  }

  async #deskFeedback(request: Request) {
    const body = feedbackOf(await request.text());

    if (Option.isNone(body)) {
      return Response.json(
        { error: 'The body must be {"session", "call", "verdict": "useful" | "noise", "note"?}.' },
        { status: 400 },
      );
    }

    const { session, call, verdict, note = "" } = body.value;

    this.#desk.feedback(session, call, verdict, note, Date.now());
    this.#deskChanged();

    return Response.json({ ok: true });
  }

  async #deskDismiss(request: Request) {
    const body = dismissOf(await request.text());

    if (Option.isNone(body)) {
      return Response.json({ error: 'The body must be {"id"}.' }, { status: 400 });
    }

    const dismissed = this.#desk.dismiss(body.value.id, Date.now());

    if (dismissed) {
      const [session] = body.value.id.split("/");
      const source = session ? this.#row(session) : undefined;

      if (source) {
        this.#refreshActivity(source);
      }

      this.#deskChanged();
    }

    return Response.json({ ok: dismissed });
  }

  #boxes() {
    return this.ctx.storage.sql
      .exec(`${BOXES} ORDER BY updated DESC`)
      .toArray()
      .flatMap((raw) => Option.toArray(boxRowOf(raw)));
  }

  boxById(id: string) {
    const [found] = this.ctx.storage.sql
      .exec(`${BOXES} WHERE id = ?`, id)
      .toArray()
      .flatMap((raw) => Option.toArray(boxRowOf(raw)));

    return found;
  }

  #spelled(repo: string) {
    const [known] = this.ctx.storage.sql
      .exec("SELECT repo FROM projects WHERE repo = ? COLLATE NOCASE", repo)
      .toArray()
      .flatMap((raw) => Option.toArray(repoOf(raw)));

    return known?.repo ?? repo;
  }

  boxesForRepo(repo: string) {
    return this.ctx.storage.sql
      .exec(`${BOXES} WHERE ${VISIBLE} ORDER BY name ASC, id ASC`, repo, repo)
      .toArray()
      .flatMap((raw) => Option.toArray(boxRowOf(raw)));
  }

  boxByRef(repo: string, ref: string) {
    const [found] = this.ctx.storage.sql
      .exec(`${BOXES} WHERE ${VISIBLE} AND (id = ? OR name = ?)`, repo, repo, ref, ref)
      .toArray()
      .flatMap((raw) => Option.toArray(boxRowOf(raw)));

    return found ?? null;
  }

  #clash(box: BoxRow, repos: ReadonlyArray<string>) {
    for (const repo of repos) {
      for (const other of this.boxesForRepo(repo)) {
        const reason = clashOf(box, other, repo);

        if (reason !== undefined) {
          return reason;
        }
      }
    }

    return undefined;
  }

  createBox(input: CreateBoxBody) {
    const now = Date.now();

    const box = {
      id: `box_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      repo: this.#spelled(input.repo),
      name: input.name,
      kind: input.kind ?? "container",
      description: input.description?.trim() ?? "",
      setup: input.setup?.trim() ?? "",
      command: input.command?.trim() ?? "",
      port: input.port ?? 5173,
      updated: now,
      guide: input.guide?.trim() ?? "",
      projects: [],
    } satisfies BoxRow;

    const clash = this.#clash(box, [box.repo]);

    if (clash !== undefined) {
      return { ok: false, reason: clash } as const;
    }

    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO projects (repo) VALUES (?)", box.repo);
    this.ctx.storage.sql.exec(
      "INSERT INTO boxes (id, repo, name, kind, description, setup, command, port, updated, guide) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      box.id,
      box.repo,
      box.name,
      box.kind,
      box.description,
      box.setup,
      box.command,
      box.port,
      box.updated,
      box.guide,
    );
    this.#broadcastFrame(JSON.stringify(ListFrame.cases.box.make({ box })));

    return { ok: true, box } as const;
  }

  #updateBox(id: string, input: UpdateBoxBody) {
    const current = this.boxById(id);

    if (current === undefined) {
      return null;
    }

    const projects =
      input.projects === undefined
        ? current.projects
        : input.projects
            .map((repo) => this.#spelled(repo))
            .filter(
              (repo, index, all) =>
                !sameRepo(repo, current.repo) &&
                all.findIndex((other) => sameRepo(other, repo)) === index,
            )
            .toSorted();

    const clash = this.#clash(current, projects);

    if (clash !== undefined) {
      return { ok: false, reason: clash } as const;
    }

    const next = {
      ...current,
      description: input.description === undefined ? current.description : input.description.trim(),
      setup: input.setup === undefined ? current.setup : input.setup.trim(),
      command: input.command === undefined ? current.command : input.command.trim(),
      port: input.port ?? current.port,
      updated: Date.now(),
      guide: input.guide === undefined ? current.guide : input.guide.trim(),
      projects,
    } satisfies BoxRow;

    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;

      sql.exec(
        "UPDATE boxes SET description = ?, setup = ?, command = ?, port = ?, updated = ?, guide = ? WHERE id = ?",
        next.description,
        next.setup,
        next.command,
        next.port,
        next.updated,
        next.guide,
        id,
      );
      sql.exec("DELETE FROM box_projects WHERE box_id = ?", id);

      for (const repo of projects) {
        sql.exec("INSERT INTO box_projects (box_id, repo) VALUES (?, ?)", id, repo);
      }
    });
    this.#broadcastFrame(JSON.stringify(ListFrame.cases.box.make({ box: next })));

    return { ok: true, box: next } as const;
  }

  async deleteBox(id: string) {
    if (this.boxById(id) === undefined) {
      return { ok: true, deleted: false } as const;
    }

    try {
      await this.env.Box.getByName(id).remove();
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } as const;
    }

    const written = this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM box_projects WHERE box_id = ?", id);

      return this.ctx.storage.sql.exec("DELETE FROM boxes WHERE id = ?", id).rowsWritten;
    });

    if (written > 0) {
      this.#broadcastFrame(JSON.stringify(ListFrame.cases.boxRemoved.make({ id })));
    }

    return { ok: true, deleted: written > 0 } as const;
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
        .flatMap((raw) => Option.toArray(this.#decode(raw))),
      boxes: this.#boxes(),
      reviews: this.#reviews(),
    } satisfies Listing;
  }

  #createFor(id: string, key: string) {
    const [stored] = this.ctx.storage.sql
      .exec("SELECT id, key, body FROM creates WHERE id = ? OR key = ?", id, key)
      .toArray()
      .flatMap((raw) => Option.toArray(createOf(raw)));

    return stored;
  }

  #creation(id: string, key: string, hash: string) {
    const stored = this.#createFor(id, key);

    if (stored === undefined) {
      return this.#row(id) === undefined ? "fresh" : "conflict";
    }

    return stored.id === id && stored.key === key && stored.body === hash ? "replay" : "conflict";
  }

  #register(key: string, hash: string, initial: Omit<Row, "rev" | "ui" | "updated">) {
    const row = { ...initial, rev: 0, ui: Ui.cases.new.make({}), updated: Date.now() };

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "INSERT INTO creates (id, key, body) VALUES (?, ?, ?)",
        row.id,
        key,
        hash,
      );
      this.#write(row);
    });
    this.#broadcast(row);

    if (row.parent || row.kind === "captain") {
      this.#refreshActivity(row);
    }
  }

  async #create(request: Request) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return answer(new NoKey());
    }

    if (key.value.startsWith(TASK_KEY) || key.value.startsWith(FOLLOW_KEY)) {
      return answer(new BadBody());
    }

    const body = sessionOf(await request.text());

    if (Option.isNone(body)) {
      return answer(new BadBody());
    }

    const {
      id,
      repo: typed = null,
      text,
      kind,
      title,
      parent,
      model: requested,
      runner,
      files = [],
    } = body.value;

    const model =
      requested ??
      (localRuntime(this.env)
        ? startingModel(
            this.#preferences()[kind === "captain" ? "captain" : "thread"],
            this.models(),
          )
        : undefined);

    if (typed === null && runner !== undefined && runner !== null) {
      return Response.json({ error: "A paired runner requires a project." }, { status: 400 });
    }

    if (runner !== undefined && runner !== null && !this.#runners.known(runner)) {
      return refuse(new NoRunner({ name: runner }));
    }

    if (model !== undefined) {
      if (!offered(model.provider, model.model)) {
        return answer(new BadBody());
      }

      const misfit = unmatched(model);

      if (misfit !== undefined) {
        return Response.json({ error: misfit }, { status: 400 });
      }

      if (!unlocked(this.models(), model.provider)) {
        return Response.json({ error: lockedOut(model.provider) }, { status: 409 });
      }
    }

    const hash = await digest(typed, text, requested, { title, parent }, files);

    if (
      files.length > 0 &&
      this.#createFor(id, key.value) === undefined &&
      this.#row(id) === undefined
    ) {
      const found = await Promise.all(files.map((file) => this.env.FILES.head(fileKey(id, file))));

      if (found.some((file) => file === null)) {
        return Response.json(
          { error: "A file isn't in this session; upload it again." },
          { status: 400 },
        );
      }
    }

    const creation = this.#creation(id, key.value, hash);

    if (creation === "fresh") {
      if (
        parent !== undefined &&
        parent !== null &&
        (kind === "captain" || !this.#leads(parent, typed))
      ) {
        return answer(new BadBody());
      }

      const repo = typed === null ? null : this.#spelled(typed);

      if (repo !== null) {
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO projects (repo) VALUES (?)", repo);
      }

      this.#register(key.value, hash, {
        id,
        repo,
        prompt: firstLine(text).slice(0, PROMPT_CHARS),
        title: title ?? (kind === "captain" ? captainName(repo) : null),
        parent: parent ?? null,
        kind: kind ?? "session",
        settled: false,
        runner: runner ?? null,
      });
    } else if (creation === "conflict") {
      return answer(new Conflict({ id }));
    }

    const held = this.#row(id);

    const receipt = await this.env.Session.getByName(id).begin(
      held?.repo ?? typed,
      text,
      key.value,
      held?.parent ?? undefined,
      model,
      held?.runner ?? undefined,
      held?.kind,
      files,
    );

    return Response.json({ id, accepted: receipt.accepted }, { status: 202 });
  }

  #unfork(id: string) {
    this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id = ?", id);
    this.ctx.storage.sql.exec("DELETE FROM creates WHERE id = ?", id);

    const frame = JSON.stringify(ListFrame.cases.removed.make({ id }));

    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(frame);
      }
    }
  }

  async #fork(request: Request) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return answer(new NoKey());
    }

    const body = forkOf(await request.text());

    if (Option.isNone(body)) {
      return answer(new BadBody());
    }

    const { id, from, at } = body.value;

    const parent = this.#row(from);

    if (parent === undefined || Ui.guards.deleted(parent.ui)) {
      return answer(new Unforkable({ id: from, reason: "not_found" }));
    }

    if (parent.kind === "subagent") {
      return answer(new Unforkable({ id: from, reason: "subagent" }));
    }

    const hash = await digest(parent.repo, JSON.stringify(["fork", from, at ?? null]));

    const creation = this.#creation(id, key.value, hash);
    const fresh = creation === "fresh";

    if (fresh) {
      this.#register(key.value, hash, {
        id,
        repo: parent.repo,
        prompt: parent.prompt,
        title: parent.title,
        parent: null,
        kind: "session",
        forkedFrom: from,
      });
    } else if (creation === "conflict") {
      return answer(new Conflict({ id }));
    }

    const held = this.#row(id);

    if (!fresh && held !== undefined && !Ui.guards.new(held.ui)) {
      return Response.json({ id, accepted: false }, { status: 202 });
    }

    const forked = await this.env.Session.getByName(from).fork(id, key.value, at);

    if (!forked.ok) {
      if (fresh) {
        this.#unfork(id);
      }

      return forked.reason === "conflict"
        ? answer(new Conflict({ id }))
        : answer(new Unforkable({ id: from, reason: forked.reason }));
    }

    return Response.json({ id, accepted: forked.accepted }, { status: 202 });
  }

  #access = new Map<
    string,
    { until: number; pending: Promise<{ reason?: string; usage?: Usage }> }
  >();

  async #checkGo(model: string, credential: string) {
    const result = await this.#edge.runPromise(
      Effect.result(probeModel("opencode-go", credential, model)),
    );

    if (Result.isFailure(result)) {
      return { reason: "Model access could not be checked." };
    }

    const { stopReason, usage } = result.success;

    return stopReason === "stop" || stopReason === "length"
      ? { usage }
      : {
          reason: `Could not confirm access to opencode-go/${model}. Check access or select another model.`,
          usage,
        };
  }

  async #goAccess(model: string, credential: string) {
    const prior = this.#access.get(model);
    const fresh = prior === undefined || prior.until <= Date.now();

    const held = fresh
      ? { until: Date.now() + 300_000, pending: this.#checkGo(model, credential) }
      : prior;

    this.#access.set(model, held);
    const result = await held.pending;

    if (this.#access.get(model) !== held || credential !== this.#vault.key("opencode-go")) {
      return { reason: "Model credentials changed. Retry the assignment." };
    }

    if (result.reason !== undefined) {
      held.until = Math.min(held.until, Date.now() + 30_000);
    }

    return fresh ? result : { reason: result.reason };
  }

  async spawnChild(
    parentId: string,
    childId: string,
    key: string,
    title: string,
    text: string,
    childKind: ChildKind = "subagent",
    model?: ModelChoice,
    brief: {
      readonly text: string;
      readonly files: ReadonlyArray<string>;
      readonly assignment?: Assignment;
    } = { text, files: [] },
    sparse?: ReadonlyArray<string>,
    base?: Base,
  ) {
    const parent = this.#row(parentId);

    if (parent === undefined) {
      return { ok: false, reason: "Parent session not found." } as const;
    }

    const refused = spawnRefusal(parent, this.#row(parent.parent ?? ""), childKind);

    if (refused !== undefined) {
      return { ok: false, reason: refused } as const;
    }

    if (parent.repo === null && sparse !== undefined) {
      return { ok: false, reason: "Sparse checkout requires a project." } as const;
    }

    const hash =
      brief.assignment === undefined
        ? await digest(parent.repo, text)
        : await digest(
            parent.repo,
            JSON.stringify([
              childKind,
              text,
              brief.text,
              brief.assignment,
              sparse,
              ...(base === undefined ? [] : [base.sha]),
            ]),
            model,
            { parent: parentId, title },
            brief.files,
          );

    let probe: Usage | undefined;

    if (model !== undefined && this.#creation(childId, key, hash) === "fresh") {
      if (!offered(model.provider, model.model) || unmatched(model) !== undefined) {
        return { ok: false, reason: "Unsupported child model or effort." } as const;
      }

      if (
        model.provider === "opencode-go" &&
        "RAIDEN_PROBE_GO" in this.env &&
        this.env.RAIDEN_PROBE_GO === "1"
      ) {
        const credential = this.#vault.key(model.provider);

        if (credential === null) {
          return { ok: false, reason: lockedOut(model.provider) } as const;
        }

        const access = await this.#goAccess(model.model, credential);
        probe = "usage" in access ? access.usage : undefined;

        if (access.reason !== undefined) {
          return { ok: false, reason: access.reason, probe } as const;
        }
      }
    }

    const creation = this.#creation(childId, key, hash);

    if (creation === "fresh") {
      if (model !== undefined && !unlocked(this.models(), model.provider)) {
        return { ok: false, reason: lockedOut(model.provider) } as const;
      }

      const current = this.#row(parentId);

      if (current === undefined || Ui.guards.deleted(current.ui) || current.repo !== parent.repo) {
        return { ok: false, reason: "Parent session unavailable.", probe } as const;
      }

      if (childKind === "session" && brief.assignment !== undefined && title.trim() !== "") {
        const name = title.trim().slice(0, 60).toLowerCase();

        const existing = this.children(parentId).find(
          (row) =>
            row.kind === "session" &&
            !row.settled &&
            !Ui.guards.deleted(row.ui) &&
            row.title?.toLowerCase() === name,
        );

        if (existing !== undefined) {
          return {
            ok: false,
            reason: `Open Thread ${existing.id} has that title. For related work use subagent_send with that id. Use a distinct title for separate work.`,
            probe,
          } as const;
        }
      }

      this.#register(key, hash, {
        id: childId,
        repo: parent.repo,
        prompt: firstLine(text).slice(0, PROMPT_CHARS),
        title: title.trim() === "" ? null : title.trim().slice(0, 60),
        parent: parentId,
        kind: childKind,
        runner: parent.runner ?? null,
      });
    } else if (creation === "conflict" || this.#row(childId)?.kind !== childKind) {
      return { ok: false, reason: "Conflicting child id or key." } as const;
    }

    const receipt = await this.env.Session.getByName(childId).begin(
      parent.repo,
      brief.text,
      key,
      parentId,
      model,
      this.#row(childId)?.runner ?? undefined,
      childKind,
      brief.files,
      sparse,
      brief.assignment,
      base,
    );

    return {
      ok: true,
      id: childId,
      accepted: receipt.accepted,
      ...(probe === undefined ? undefined : { probe }),
    } as const;
  }

  children(parentId: string) {
    return this.ctx.storage.sql
      .exec("SELECT * FROM sessions WHERE parent = ? ORDER BY updated DESC", parentId)
      .toArray()
      .flatMap((raw) => Option.toArray(this.#decode(raw)));
  }

  childMeta(parentId: string, childId: string) {
    const row = this.#row(childId);

    return row !== undefined && row.parent === parentId ? row : null;
  }

  #rosters = new Map<string, { changes: number; rows: Array<Row>; members: Map<string, Row> }>();

  #changes() {
    return Number(this.ctx.storage.sql.exec("SELECT total_changes() AS n").one().n);
  }

  crew(id: string) {
    const changes = this.#changes();

    const prior = this.#rosters.get(id);

    if (prior?.changes === changes) {
      return prior.rows;
    }

    const rows = this.ctx.storage.sql
      .exec(
        "WITH RECURSIVE crew(id) AS (SELECT id FROM sessions WHERE id = ? UNION SELECT s.id FROM sessions s JOIN crew c ON s.parent = c.id) SELECT s.* FROM crew c JOIN sessions s ON s.id = c.id WHERE c.id <> ?",
        id,
        id,
      )
      .toArray()
      .flatMap((raw) => Option.toArray(this.#decode(raw)))
      .filter((row) => !Ui.guards.deleted(row.ui))
      .toSorted((a, b) => b.updated - a.updated);

    if (rows.length <= 256) {
      if (this.#rosters.size >= 4 && prior === undefined) {
        this.#rosters.clear();
      }

      this.#rosters.set(id, { changes, rows, members: new Map(rows.map((row) => [row.id, row])) });
    }

    return rows;
  }

  crewMeta(id: string, memberId: string) {
    if (memberId === id) {
      return null;
    }

    const prior = this.#rosters.get(id);

    if (prior !== undefined && prior.changes === this.#changes()) {
      return prior.members.get(memberId) ?? null;
    }

    const [raw] = this.ctx.storage.sql
      .exec(
        "WITH RECURSIVE ancestors(id, parent) AS (SELECT id, parent FROM sessions WHERE id = ? UNION SELECT s.id, s.parent FROM sessions s JOIN ancestors a ON s.id = a.parent) SELECT * FROM sessions WHERE id = ? AND EXISTS (SELECT 1 FROM ancestors WHERE id = ?)",
        memberId,
        memberId,
        id,
      )
      .toArray();

    const row = raw === undefined ? undefined : Option.getOrUndefined(this.#decode(raw));

    return row === undefined || Ui.guards.deleted(row.ui) ? null : row;
  }

  settleCrew(id: string, targets: string | ReadonlyArray<string>, settled: boolean) {
    const ids = Predicate.isString(targets) ? [targets] : [...new Set(targets)];
    const rest = new Set<string>();

    const results = ids.map((target) => {
      const member = this.crewMeta(id, target);

      if (member === null) {
        return { ok: false, detail: notInCrew(target) };
      }

      if (!settled) {
        this.wake(target);

        return { ok: true, detail: `Unsettled ${target}.` };
      }

      const { open } = this.#putAway(member, rest);

      if (open.length > 0) {
        const reasons = open.map(({ row, reason }) => `${row.id} ${reason}`);

        return { ok: false, detail: `Not settled: ${reasons.join("; ")}.` };
      }

      return { ok: true, detail: `Settled ${target}.` };
    });

    this.#restCrew(rest);

    return {
      ok: results.every((result) => result.ok),
      detail: results
        .map(({ detail, ok }, i) => (ids.length > 1 && !ok ? `${ids[i]}: ${detail}` : detail))
        .join("\n"),
    };
  }

  #live(request: Request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }

    const pair = new WebSocketPair();

    this.ctx.acceptWebSocket(pair[1]);

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  taskStopped(id: string) {
    this.#checks.stopped(id);
  }

  taskActive(id: string) {
    return this.#checks.active(id);
  }

  #publishRow(row: Row) {
    if (this.#rosters.size === 0 || Ui.guards.deleted(row.ui)) {
      this.#write(row);

      return;
    }

    const before = this.#changes();
    this.#write(row);
    const after = this.#changes();

    for (const roster of this.#rosters.values()) {
      if (roster.changes !== before) {
        continue;
      }

      if (roster.members.has(row.id)) {
        roster.members.set(row.id, row);
        roster.rows = roster.rows
          .map((member) => (member.id === row.id ? row : member))
          .sort((a, b) => b.updated - a.updated);
      }

      roster.changes = after;
    }
  }

  publish(
    id: string,
    incoming: Published,
    excerpt?: string,
    spend?: Spend | null,
    taskModel?: string,
    evidence?: { operation: string; accepted: number },
  ) {
    const stored = this.#row(id);

    if (stored === undefined) {
      return { known: false, titled: false, resting: false };
    }

    if (keep({ rev: stored.rev, ui: stored.ui }, incoming) === incoming) {
      if (
        Ui.guards.waiting(incoming.ui) &&
        incoming.ui.call !== undefined &&
        this.#desk.asked(id, incoming.ui.call, incoming.ui.question, Date.now())
      ) {
        this.#deskChanged();
      }

      const active = unfinished(incoming) !== undefined;

      const row = {
        ...stored,
        summary:
          stored.summary ??
          (stored.kind === "captain" && Ui.guards.settled(incoming.ui) ? (excerpt ?? null) : null),
        spend: spend ?? stored.spend ?? null,
        rev: incoming.rev,
        ui: incoming.ui,
        updated: Date.now(),
        settled: active ? false : stored.settled,
      };

      if (Ui.guards.deleted(stored.ui)) {
        this.#write(row);
      } else {
        this.#publishRow(row);
      }

      if (stored.parent && evidence) {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO crew_evidence(child,parent,operation,accepted) VALUES(?,?,?,?)",
          id,
          stored.parent,
          evidence.operation,
          evidence.accepted,
        );
      }

      if (this.#checks.published(id)) {
        this.ctx.waitUntil(this.#arm());
      }

      if (taskModel) {
        this.#checks.progress(row, excerpt, taskModel);
      }

      this.#broadcast(row);

      if (
        isWorking(row.ui) !== isWorking(stored.ui) ||
        (!row.activity && row.kind === "captain" && Ui.guards.running_turn(row.ui))
      ) {
        this.#refreshActivity(row);
      }

      if (active) {
        if (row.parent !== undefined && row.parent !== null) {
          this.wake(row.parent);
        }

        return { known: true, titled: stored.title !== null, resting: false };
      }
    }

    return { known: true, titled: stored.title !== null, resting: this.resting(id) };
  }

  resting(id: string) {
    return (
      this.ctx.storage.sql
        .exec(
          "WITH RECURSIVE above(id, parent, settled) AS (SELECT id, parent, settled FROM sessions WHERE id = ? UNION SELECT s.id, s.parent, s.settled FROM sessions s JOIN above a ON s.id = a.parent) SELECT 1 FROM above WHERE settled = 1 LIMIT 1",
          id,
        )
        .toArray().length > 0
    );
  }

  wake(id: string) {
    const above = this.ctx.storage.sql
      .exec(
        "WITH RECURSIVE above(id, parent) AS (SELECT id, parent FROM sessions WHERE id = ? UNION SELECT s.id, s.parent FROM sessions s JOIN above a ON s.id = a.parent) SELECT s.* FROM above a JOIN sessions s ON s.id = a.id WHERE s.settled = 1",
        id,
      )
      .toArray()
      .flatMap((raw) => Option.toArray(this.#decode(raw)));

    for (const stored of above) {
      this.#flag(stored, false);
    }
  }

  #crew(id: string) {
    return this.ctx.storage.sql
      .exec(
        "WITH RECURSIVE crew(id) AS (SELECT id FROM sessions WHERE id = ? UNION SELECT s.id FROM sessions s JOIN crew c ON s.parent = c.id) SELECT id FROM crew",
        id,
      )
      .toArray()
      .map((row) => String(row["id"]));
  }

  tokenForProxy(id: string) {
    const repo = this.#row(id)?.repo ?? null;

    return { repo, token: repo === null ? null : this.#vault.token() };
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

  async #repos(url: URL) {
    const page = pageOf(url.searchParams.get("page") ?? "1");

    if (Option.isNone(page)) {
      return Response.json(
        { error: "page must be a whole number from 1 to 100." },
        { status: 400 },
      );
    }

    const token = this.#vault.token();

    if (token === null) {
      return Response.json({ error: "Add a GitHub token in Settings." }, { status: 409 });
    }

    const listed = await listRepos(token, page.value);

    if (listed.ok) {
      return Response.json({ repos: listed.repos, nextPage: listed.nextPage } satisfies RepoPage);
    }

    if (listed.status === 401) {
      this.#vault.refuse(token);

      return Response.json({ error: "GitHub refused the stored token." }, { status: 422 });
    }

    return Response.json({ error: `GitHub answered ${listed.status}.` }, { status: 502 });
  }

  models() {
    const pending = this.#vault.pending();

    const login = this.#vault.login();

    const chatgpt =
      pending !== undefined && pending.error === null && pending.expires_at > Date.now()
        ? Login.cases.pending.make({
            userCode: pending.device.userCode,
            url: VERIFICATION_URL,
            expiresAt: pending.expires_at,
          })
        : login === undefined
          ? Login.cases.signed_out.make(
              pending === undefined ? {} : { error: pending.error ?? EXPIRED },
            )
          : login.status === "active"
            ? Login.cases.active.make({})
            : Login.cases.needs_login.make({});

    const bedrock = Option.getOrUndefined(bedrockKeyOf(this.#vault.key("bedrock")));

    const keys = {
      chatgpt,
      anthropic: this.#vault.key("anthropic") === null ? "signed_out" : "active",
      claude: this.#vault.key("claude") === null ? "signed_out" : "active",
      "opencode-go": this.#vault.key("opencode-go") === null ? "signed_out" : "active",
    } satisfies ModelsStatus;

    const status: ModelsStatus =
      bedrock === undefined
        ? keys
        : {
            ...keys,
            bedrock: "active",
            bedrockRegion: bedrock.region,
          };

    if (!localRuntime(this.env)) {
      return status;
    }

    const ollama = this.#vault.key("ollama");

    return (
      ollama === null
        ? { ...status, local: true }
        : { ...status, local: true, ollama: "active", ollamaModel: ollama }
    ) satisfies ModelsStatus;
  }

  async modelKey(provider: string) {
    if (provider === "ollama" && !localRuntime(this.env)) {
      return null;
    }

    const vendor = vendorOf(provider);

    if (Option.isSome(vendor)) {
      return this.#vault.key(vendor.value);
    }

    const login = this.#vault.login();

    if (provider !== "chatgpt" || login?.status !== "active") {
      return null;
    }

    if (login.value.expiresAt - Date.now() >= RENEW_BEFORE_MS) {
      return login.value.accessToken;
    }

    this.#renewing ??= this.#renew(login.value).finally(() => {
      this.#renewing = undefined;
    });

    return this.#renewing;
  }

  async #renew(current: ChatGptLogin) {
    const renewed = await this.#edge.runPromise(Effect.result(renew(network, current)));

    const after = afterRenew(current, renewed, this.#vault.login(), Date.now());

    if (after.store !== undefined) {
      this.#vault.putLogin(after.store);
    }

    if (after.revoke) {
      this.#vault.needsLogin();
    }

    return after.token;
  }

  async #begin() {
    const started = await this.#edge.runPromise(Effect.result(begin(network)));

    if (Result.isFailure(started)) {
      return Response.json({ error: started.failure.refusal }, { status: 502 });
    }

    this.#vault.wait(started.success, Date.now() + DEVICE_CODE_TTL_MS);
    await this.#arm();

    return Response.json(this.models());
  }

  async #arm() {
    const login = this.#vault.pending();

    const at = Math.min(
      this.#desk.next(),
      this.#feed.next(),
      this.#checks.next() ?? Infinity,
      login?.error === null ? Math.min(login.poll_at, login.expires_at) : Infinity,
    );

    if (Number.isFinite(at)) {
      await this.ctx.storage.setAlarm(at);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  currentFollow(target: string, rule: string, revision: number, operation: string, prompt: string) {
    return this.#checks.currentFollow(target, rule, revision, operation, prompt);
  }

  async receiveEvent(id: string, revision: number, request: Request) {
    const result = await this.#receiver.receive(id, revision, request);

    if (result.ok) {
      await this.#arm();
    }

    return result;
  }

  async automation(
    actor: string | null,
    args: AutomationArgs,
    key: string | null,
    origin?: string,
  ) {
    const result = await this.#checks.command(actor, args, key, origin);

    if (
      !("error" in result) &&
      args.action !== "list" &&
      args.action !== "inspect" &&
      args.action !== "preview"
    ) {
      await this.#arm();
      this.#deskChanged();
    }

    return result;
  }

  async #automation(request: Request) {
    const args = Schema.decodeUnknownOption(Schema.fromJsonString(AutomationArgs))(
      await request.text(),
    );

    if (Option.isNone(args)) {
      return Response.json(
        { error: "Invalid automation request. Check the time, model, name and prompt." },
        { status: 400 },
      );
    }

    const key = Option.getOrNull(keyOf(request.headers.get("Idempotency-Key")));
    const result = await this.automation(null, args.value, key, new URL(request.url).origin);

    return Response.json(result, { status: "error" in result ? 409 : 200 });
  }

  override async alarm() {
    const now = Date.now();

    try {
      if (this.#desk.wake(now)) {
        this.#deskChanged();
      }

      this.#feed.wake(now);
      this.#checks.tick(now);
      const login = this.#vault.pending();

      if (login?.error === null && Math.min(login.poll_at, login.expires_at) <= now) {
        await this.#pollLogin();
      }
    } finally {
      await this.#arm();
    }
  }

  async #pollLogin() {
    const pending = this.#vault.pending();

    if (pending === undefined || pending.error !== null) {
      return;
    }

    if (pending.expires_at <= Date.now()) {
      this.#vault.ended(EXPIRED);

      return;
    }

    const polled = await this.#edge.runPromise(Effect.result(poll(network, pending.device)));

    if (this.#vault.pending()?.device.deviceAuthId !== pending.device.deviceAuthId) {
      return;
    }

    if (Result.isFailure(polled) && polled.failure.transient) {
      const slower = {
        ...pending.device,
        intervalMs: Math.min(pending.device.intervalMs * 2, POLL_BACKOFF_CAP_MS),
      };

      const at = Math.min(Date.now() + slower.intervalMs, pending.expires_at);

      this.#vault.slower(slower, at);
    } else if (Result.isFailure(polled)) {
      this.#vault.ended(polled.failure.refusal);
    } else if (polled.success === "pending") {
      this.#vault.later(Date.now() + pending.device.intervalMs);
    } else {
      this.#vault.putLogin(polled.success);
      this.#vault.done();
    }
  }

  async #scan(request: Request) {
    const body = scanOf(await request.text());

    if (Option.isNone(body)) {
      return Response.json(
        { error: 'The body must be {"sources": {"<name>": "<text>"}}.' },
        { status: 400 },
      );
    }

    const secrets = this.#vault.secrets();

    return Response.json({
      stored: secrets.length,
      found: Object.entries(body.value.sources)
        .filter(([, text]) => secrets.some((secret) => text.includes(secret)))
        .map(([name]) => name),
    } satisfies ScanAnswer);
  }

  async #forget() {
    this.#vault.dropLogin();
    await this.#arm();

    return Response.json(this.models());
  }

  async #key(request: Request, vendor: Vendor) {
    if (request.method === "DELETE") {
      this.#vault.dropKey(vendor);
      this.#access.clear();

      return Response.json(this.models());
    }

    if (!available(this.models(), vendor)) {
      return Response.json({ error: "Provider unavailable in this runtime." }, { status: 409 });
    }

    const raw = await request.text();

    const body =
      vendor === "bedrock"
        ? Option.map(bedrockKeyOf(raw), (value) => ({ key: JSON.stringify(value) }))
        : keyBodyOf(raw);

    if (Option.isNone(body)) {
      return Response.json(
        {
          error:
            vendor === "bedrock"
              ? "Enter a valid AWS region and Bedrock API key."
              : 'The body must be {"key": <string>}.',
        },
        { status: 400 },
      );
    }

    const tested = await this.#edge.runPromise(
      Effect.result(testCall(vendor, body.value.key, bridgesOf(this.env))),
    );

    if (Result.isFailure(tested)) {
      return Response.json({ error: tested.failure.refusal }, { status: 422 });
    }

    this.#vault.putKey(vendor, tested.success);
    this.#access.clear();

    return Response.json(this.models());
  }

  promptContext() {
    return { instructions: this.#skills.instructions(), skills: this.#skills.live() };
  }

  async #sync(request: Request) {
    const source = sourceOf(await request.text());

    if (Option.isNone(source)) {
      return Response.json(
        {
          error:
            'The body must be {"repo": "<owner>/<name>", "branch": "<branch>", "folder": "<path>"}.',
        },
        { status: 400 },
      );
    }

    if (this.#syncing) {
      return Response.json({ error: "A skills sync is already running." }, { status: 409 });
    }

    this.#syncing = true;

    const synced = await this.#edge
      .runPromise(
        Effect.result(
          syncSkills(network, this.env.FILES, this.#skills, source.value, this.#vault.token()),
        ),
      )
      .finally(() => {
        this.#syncing = false;
      });

    if (Result.isSuccess(synced)) {
      return Response.json(synced.success);
    }

    this.#skills.fail(synced.failure.message, Date.now());

    return Response.json({ error: synced.failure.message }, { status: synced.failure.status });
  }

  async #saveInstructions(request: Request) {
    const body = instructionsOf(await request.text());

    if (Option.isNone(body)) {
      return Response.json(
        { error: 'The body must be {"text": <string>} of at most 32 KiB.' },
        { status: 400 },
      );
    }

    this.#skills.setInstructions(body.value.text);

    return Response.json({ text: this.#skills.instructions() });
  }

  #audience(session?: string) {
    if (session === undefined) {
      return "external";
    }

    const row = this.#row(session);

    return !row || row.kind === "subagent" ? "subagent" : "main";
  }
  async watchEvents(session: string, server: string) {
    if (
      this.#audience(session) !== "main" ||
      !this.watchSources(session, server).some((tool) => tool.readable)
    ) {
      return "[]";
    }

    return JSON.stringify(await this.#events.list(server));
  }
  watchSources(session: string, server?: string) {
    const row = this.#row(session);

    if (!row || Ui.guards.deleted(row.ui)) {
      return [];
    }

    return feedTools(this.#mcp, this.#vault, { server, audience: this.#audience(session) });
  }
  mcpTools(session?: string) {
    return sessionTools(this.#mcp, this.#audience(session), this.#vault);
  }
  async callMcp(server: string, tool: string, args: Schema.Json, session?: string) {
    return executeMcp(
      network,
      this.#mcp,
      this.#vault,
      session === undefined ? "external" : "session:" + session,
      this.#audience(session),
      server,
      tool,
      args,
    );
  }

  async #identity(id: string, request: Request) {
    const patch = identityOf(await request.text());

    if (
      Option.isNone(patch) ||
      (patch.value.title === undefined && patch.value.avatar === undefined)
    ) {
      return Response.json({ error: "Invalid session identity." }, { status: 400 });
    }

    const stored = this.#row(id);

    if (stored === undefined || Ui.guards.deleted(stored.ui)) {
      return Response.json({ error: "Session not found." }, { status: 404 });
    }

    const row = {
      ...stored,
      title: patch.value.title ?? stored.title,
      avatar: patch.value.avatar === undefined ? stored.avatar : patch.value.avatar,
    };

    this.#write(row);
    this.#broadcast(row);

    if (row.parent && row.title !== stored.title && isWorking(row.ui)) {
      this.#refreshActivity(row);
    }

    return Response.json(row);
  }

  subagentDefault() {
    const { subagent } = this.#preferences();

    return subagent !== undefined && unlocked(this.models(), subagent.provider)
      ? subagent
      : undefined;
  }

  #preferences() {
    const [stored] = this.ctx.storage.sql
      .exec("SELECT body FROM preferences WHERE slot = 0")
      .toArray();

    const model = localRuntime(this.env) ? localDefault(this.models()) : defaultModel;
    const fallback: typeof Preferences.Type = { captain: model, thread: model };

    return Option.getOrElse(preferencesOf(stored?.body), () => fallback);
  }

  async #savePreferences(request: Request) {
    const body = preferencesOf(await request.text());

    if (Option.isNone(body)) {
      return Response.json({ error: "Invalid model preferences." }, { status: 400 });
    }

    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO preferences (slot, body) VALUES (0, ?)",
      JSON.stringify(body.value),
    );

    return Response.json(body.value);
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

      if (row.parent && isWorking(row.ui)) {
        this.#refreshActivity(row);
      }
    }

    return written > 0;
  }

  #flag(stored: Row, settled: boolean) {
    if ((stored.settled === true) === settled) {
      return stored;
    }

    const row = {
      ...stored,
      settled,
      activity: settled && stored.kind === "captain" ? null : stored.activity,
    };

    this.ctx.storage.sql.exec(
      "UPDATE sessions SET settled = ?, activity = ? WHERE id = ?",
      settled ? 1 : 0,
      row.activity ?? null,
      row.id,
    );
    this.#broadcast(row);
    this.#refreshActivity(row);

    if (settled && row.kind === "captain") {
      this.ctx.storage.sql.exec(
        "UPDATE activity_clock SET generation = generation + 1, fact = '' WHERE id = ?",
        row.id,
      );
    }

    return row;
  }

  #putAway(member: Row, rest: Set<string>) {
    const tree = [member, ...this.crew(member.id)];

    const open = tree.flatMap((row) => {
      const reason = unfinished(row);

      return reason === undefined ? [] : [{ row, reason }];
    });

    if (open.length > 0 || member.settled === true) {
      return { open, row: member };
    }

    for (const row of tree) {
      rest.add(row.id);
    }

    return { open, row: this.#flag(member, true) };
  }

  #restCrew(rest: ReadonlySet<string>) {
    if (rest.size === 0) {
      return;
    }

    const ids = [...rest];

    let paused = false;

    for (const id of ids) {
      paused = this.#checks.retire(id, false) || paused;
    }

    this.ctx.waitUntil(this.#arm());

    if (this.#desk.withdraw(ids, Date.now(), "settled") || paused) {
      this.#deskChanged();
    }

    this.ctx.waitUntil(
      Promise.allSettled(ids.map(async (id) => this.env.Session.getByName(id).rest())),
    );
  }

  #settle(id: string, settled: boolean) {
    const stored = this.#row(id);

    if (stored === undefined) {
      return Response.json({ error: "Session not found." }, { status: 404 });
    }

    if (!settled) {
      if (stored.parent !== undefined && stored.parent !== null) {
        this.wake(stored.parent);
      }

      return Response.json(this.#flag(stored, false));
    }

    const rest = new Set<string>();
    const { open, row } = this.#putAway(stored, rest);

    if (open.length > 0) {
      return answer(
        new Busy({
          id,
          open: open
            .map(({ row }) =>
              Ui.guards.waiting(row.ui)
                ? `${row.title ?? row.id} is waiting for your answer`
                : Ui.guards.ready(row.ui) && row.ui.screening !== undefined
                  ? `${row.title ?? row.id} is waiting for parent review`
                  : `${row.title ?? row.id} is still working`,
            )
            .join("; "),
        }),
      );
    }

    this.#restCrew(rest);

    return Response.json(row);
  }

  #delete(id: string) {
    const stored = this.#row(id);

    if (stored === undefined) {
      return Response.json({ error: "Session not found." }, { status: 404 });
    }

    const ids = this.#crew(id);

    const deskChanged = this.ctx.storage.transactionSync(() => {
      let changed = false;

      for (const each of ids) {
        changed = this.#checks.retire(each, true) || changed;
        this.ctx.storage.sql.exec(
          "UPDATE activity_clock SET generation = generation + 1, fact = '' WHERE id = ?",
          each,
        );
        this.ctx.storage.sql.exec("DELETE FROM sessions WHERE id = ?", each);
        this.ctx.storage.sql.exec("DELETE FROM creates WHERE id = ?", each);
        this.ctx.storage.sql.exec(
          "DELETE FROM crew_evidence WHERE child=? OR parent=?",
          each,
          each,
        );
        changed = this.#desk.remove(each) || changed;
      }

      return changed;
    });

    if (stored.kind !== "captain") {
      this.#refreshActivity(stored);
    }

    for (const each of ids) {
      this.#broadcastFrame(JSON.stringify(ListFrame.cases.removed.make({ id: each })));
    }

    if (deskChanged) {
      this.#deskChanged();
    }

    this.ctx.waitUntil(
      Promise.allSettled(ids.map(async (each) => this.env.Session.getByName(each).remove())),
    );

    this.ctx.waitUntil(this.#arm());

    return Response.json({ id, removed: ids } satisfies Deleted);
  }

  runnerExec(name: string, frame: ExecFrame) {
    return this.#runners.exec(name, frame);
  }

  runnerSend(name: string, frame: Down) {
    return this.#runners.send(name, frame);
  }

  #handlers = {
    vault: () => Response.json({ github: this.#vault.status() }),
    storeGithub: (request) => this.#store(request),
    repos: (request) => this.#repos(new URL(request.url)),
    models: () => Response.json(this.models()),
    beginChatgpt: () => this.#begin(),
    forgetChatgpt: () => this.#forget(),
    optmem: () => this.#optmem.view(),
    editOptmem: (request) => this.#optmem.edit(request),
    skills: () => Response.json(this.#skills.status(this.#syncing)),
    syncSkills: (request) => this.#sync(request),
    instructions: () => Response.json({ text: this.#skills.instructions() }),
    saveInstructions: (request) => this.#saveInstructions(request),
    sessions: () => Response.json(this.#listing()),
    create: (request) => this.#create(request),
    fork: (request) => this.#fork(request),
    automation: (request) => this.#automation(request),
    feed: () => Response.json(this.#feed.view()),
    review: async (request) => this.#feed.review(request),
    feedOriginal: async (request) => this.#feed.original(await request.text()),
    feedTools: () => Response.json(feedTools(this.#mcp, this.#vault)),
    desk: () => this.#deskView(),
    feedback: (request) => this.#deskFeedback(request),
    snooze: async (request) => {
      const body = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Struct({ id: Schema.String, until: Schema.Int })),
      )(await request.text());

      if (Option.isNone(body)) {
        return Response.json({ error: "Invalid snooze." }, { status: 400 });
      }

      const { id, until } = body.value;
      const rows = new Map(this.#listing().sessions.map((row) => [row.id, row]));

      if (
        (until !== 0 &&
          !blockersOf(rows).some((item) => item.id === id) &&
          !this.#desk.view(Date.now()).briefs.some((item) => item.id === id && !item.dismissed)) ||
        !this.#desk.snooze(id, until, Date.now())
      ) {
        return Response.json({ error: "Item changed or time unavailable." }, { status: 409 });
      }

      this.#deskChanged();
      await this.#arm();

      return Response.json({ ok: true });
    },
    dismiss: (request) => this.#deskDismiss(request),
    preferences: () => Response.json(this.#preferences()),
    savePreferences: (request) => this.#savePreferences(request),
    boxes: () => Response.json({ boxes: this.#boxes() }),
    createBox: async (request) => {
      const body = createBoxOf(await request.text());

      if (Option.isNone(body)) {
        return Response.json({ error: "Invalid box body." }, { status: 400 });
      }

      const created = this.createBox(body.value);

      return created.ok
        ? Response.json(created.box, { status: 201 })
        : Response.json({ error: created.reason }, { status: 409 });
    },
  } satisfies Record<keyof typeof homeApi, (request: Request) => Response | Promise<Response>>;

  override async fetch(request: Request) {
    const { pathname } = new URL(request.url);

    const runner = await this.#runners.route(request, pathname);

    if (runner !== undefined) {
      return runner;
    }

    if (pathname === "/api/live") {
      return this.#live(request);
    }

    const operation = operations.get(`${request.method} ${pathname}`);

    if (operation !== undefined) {
      return this.#handlers[operation](request);
    }

    const vendor = vendorOf(KEY_PATH.exec(pathname)?.[1]);

    if (Option.isSome(vendor) && (request.method === "PUT" || request.method === "DELETE")) {
      return this.#key(request, vendor.value);
    }

    if (MCP_SERVERS_PATH.test(pathname) || pathname === MCP_ANSWER || pathname === MCP_CALLBACK) {
      return mcpRoute(network, this.#mcp, this.#vault, request);
    }

    if (pathname === SECRETS_SCAN && request.method === "POST") {
      return this.#scan(request);
    }

    const identityMatch = IDENTITY_PATH.exec(pathname);

    if (identityMatch !== null && request.method === "PATCH") {
      return this.#identity(identityMatch[1] ?? "", request);
    }

    if (identityMatch !== null && request.method === "DELETE") {
      return this.#delete(identityMatch[1] ?? "");
    }

    const settleMatch = SETTLE_PATH.exec(pathname);

    if (settleMatch !== null && request.method === "POST") {
      return this.#settle(settleMatch[1] ?? "", settleMatch[2] === "settle");
    }

    const boxMatch = BOX_PATH.exec(pathname);

    if (boxMatch !== null) {
      const id = boxMatch[1] ?? "";

      if (request.method === "GET") {
        const found = this.boxById(id);

        return found === undefined
          ? Response.json({ error: "Box not found." }, { status: 404 })
          : Response.json(found);
      }

      if (request.method === "PATCH") {
        const body = updateBoxOf(await request.text());

        if (Option.isNone(body)) {
          return Response.json({ error: "Invalid box update." }, { status: 400 });
        }

        const updated = this.#updateBox(id, body.value);

        if (updated === null) {
          return Response.json({ error: "Box not found." }, { status: 404 });
        }

        return updated.ok
          ? Response.json(updated.box)
          : Response.json({ error: updated.reason }, { status: 409 });
      }

      if (request.method === "DELETE") {
        const answer = await this.deleteBox(id);

        return answer.ok
          ? Response.json({ deleted: answer.deleted })
          : Response.json({ error: answer.error }, { status: 502 });
      }
    }

    return Response.json({ error: "Not found." }, { status: 404 });
  }

  override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    if (this.#runners.owns(socket)) {
      this.#runners.message(socket, data);

      return;
    }

    socket.close(1008, LIST_READ_ONLY);
  }

  override webSocketError(socket: WebSocket) {
    if (this.#runners.owns(socket)) {
      this.#runners.closed(socket);
    }
  }

  override webSocketClose(socket: WebSocket, code: number, reason: string) {
    if (this.#runners.owns(socket)) {
      this.#runners.closed(socket);
    }

    if (socket.readyState !== WebSocket.CLOSED && code !== 1005 && code !== 1006) {
      socket.close(code, reason);
    }
  }
}
