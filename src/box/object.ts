import { DurableObject } from "cloudflare:workers";
import { ContainerBackend, withWorkspaceContainer } from "@cloudflare/computer/backends/container";
import { Option, Schema } from "effect";
import { sha256Bytes } from "../core/sha256.ts";
import { MEMO_BOX, runMemo } from "../home/memo.ts";
import type { MemoRequest } from "../home/memo.ts";
import { OWNER } from "../home/object.ts";
import {
  BoxCallBody,
  BoxExecBody,
  BoxFetchBody,
  BoxLinuxFlush,
  BoxServeBody,
  BoxSqlBody,
} from "../protocol/box.ts";
import type {
  BoxAppLink,
  BoxCall,
  BoxCaller,
  BoxEvent,
  BoxExecResult,
  BoxFetchResult,
  BoxKind,
  BoxLinuxExit,
  BoxLinuxStatus,
  BoxServeResult,
  BoxSqlResult,
  BoxStatus,
} from "../protocol/box.ts";
import { BoxPageError } from "../protocol/box-errors.ts";
import { BOX_DELETED_CODE } from "../protocol/box-live.ts";
import type { BoxLiveNotice } from "../protocol/box-live.ts";
import type { Box as Sandbox, Run } from "../session/exec.ts";
import {
  AUTO_INSTALL,
  CONTAINER,
  DEADLINE,
  PREVIEW_PORT,
  SETTLE,
  boxOf,
  drain,
  pushed,
  readyOf,
  serial,
  tailOf,
} from "../session/exec.ts";
import type { Origin } from "../session/preview.ts";
import {
  admit,
  exchangePreviewLink,
  APP_TARGET,
  onPreview,
  NAVIGATION,
  PREVIEW_LINK,
  portOf,
  PREVIEW_BASE,
  PREVIEW_PARAM,
  previewLink,
  previewOrigin,
  withoutToken,
} from "../session/preview.ts";
import { ROOT } from "../session/root.ts";
import { openWorkspace, UNSYNCED } from "../session/workspace.ts";
import {
  APP_INDEX,
  appFile,
  appResponse,
  appVersion,
  BOX_CALL_PATH,
  BOX_ERROR_PATH,
  BOX_LIVE_PATH,
  BOX_SQL_PATH,
} from "./app.ts";
import { CALL_DEADLINE, listCalls, readApi, runCall } from "./calls.ts";
import { installs, needsDeps } from "./deps.ts";
import { openFollowers } from "./followers.ts";
import { arm, comeBack, IDLE_MS, losesFiles, navigates, shared } from "./idle.ts";
import { linuxVm } from "./linux-vm.ts";
import { keepEnd } from "./output.ts";
import { openPageErrors } from "./page-errors.ts";
import {
  appDocument,
  shellOrigin,
  withBoxErrors,
  withBoxLive,
  withBoxSnapshotBridge,
} from "./snapshot.ts";

export { IDLE_MS };

export const BOX_INTERNAL_PREFIX = "_box_";

const DELETED = "Box was deleted.";

const DELETED_STATUS = 410;

const STOPPED = "Box server is stopped.";

const TURN_STOPPED = "Nothing ran: the turn was stopped.";

const ASLEEP = "Box container is stopped.";

const UNSAVED = "Box files did not reach storage before the idle stop.";

const HAND_AGAIN = 60_000;

const CROWDED = "This Box already has as many followers as it takes.";

const FILES_LOST = "unsavedFilesLost";

const LINUX_LAST_FLUSH = "linuxLastFlush";

const BOOTSTRAP_TIMEOUT = 120_000;

const MAX_FETCH_BODY = 256_000;

const FORBIDDEN_SQL = /\b(?:_box_|_uk_|_vfs_|vfs_|computer_)/iu;

const INTERNAL_TABLE = /^(?:_box_|_uk_|_vfs_|vfs_|computer_|sqlite_|__|_cf_)/u;

const FOLLOWER = /\/followers\/([A-Za-z0-9_-]{1,64})$/u;

const STOP_PORT = /\/stop\/(\d{1,5})$/u;

const ttyMessageOf = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.instanceOf(ArrayBuffer)]),
);

const isString = Schema.is(Schema.String);

const execBodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxExecBody));

const serveBodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxServeBody));

const fetchBodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxFetchBody));

const sqlBodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxSqlBody));

const callBodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxCallBody));

const pageErrorOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxPageError));

const PAGE_SOCKET = "page";

const tableRowOf = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }));

const jsonRowOf = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.MutableJson));

const linuxFlushOf = Schema.decodeUnknownOption(BoxLinuxFlush);

const refuse = (message: string, status: number) => Response.json({ error: message }, { status });

const directory = (cwd: string | undefined) =>
  cwd === undefined || cwd.trim() === "" ? ROOT : cwd.startsWith("/") ? cwd : `${ROOT}/${cwd}`;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}\n…(truncated)` : text;

const seconds = (since: number) => `${Math.round((Date.now() - since) / 1000)} s`;

const drainRun = async (run: Run) => {
  const kept = keepEnd();

  const { code, stopped } = await drain(run, kept);

  const result = { exit: code, output: kept.read() };

  return stopped === undefined ? result : { ...result, stopped: true };
};

const succeeded = (result: Awaited<ReturnType<typeof drainRun>>) =>
  result.exit === 0 && !("stopped" in result);

type Exec = { stopped: boolean; run?: Run };

const track = (exec: Exec | undefined, run: Run) => {
  if (exec !== undefined) {
    exec.run = run;

    if (exec.stopped) {
      void run.kill().catch(() => undefined);
    }
  }
};

export class Box extends withWorkspaceContainer(class extends DurableObject<Env> {}) {
  #binding = { binding: "Box", id: this.ctx.id.toString() };

  #container = Option.map(
    Option.fromUndefinedOr(this.ctx.container),
    () =>
      new ContainerBackend({
        id: CONTAINER,
        container: () => this,
        workspace: this.#binding,
        egress: { mode: "direct" },
        name: "app",
        instance: "standard-2",
        ignore: UNSYNCED,
      }),
  );

  #opened: ReturnType<typeof openWorkspace> | undefined;

  #chain = serial();

  #handing = serial();

  #followers = openFollowers(this.ctx.storage.sql);

  #pageErrors = openPageErrors(this.ctx.storage.kv);

  #execs = new Map<string, Exec>();

  #deps = new Map<string, "ready" | "failed" | "cut">();

  #served = new Map<number, BoxStatus["servers"][number] & { readonly run: Run }>();

  #deleted: boolean;

  #removing: Promise<void> | undefined;

  #lastUsed = 0;

  #busy = 0;

  #asleep = false;

  #listed = Option.none<{ readonly source: string; readonly calls: ReadonlyArray<BoxCall> }>();

  #dataChanged = false;

  #restarting = new Map<number, Promise<BoxServeResult>>();

  readonly #linux = linuxVm({
    boot: async () => {
      const { bootLinuxVm } = await import("./linux.ts");

      return bootLinuxVm({
        storage: this.ctx.storage,
        files: this.env.FILES,
        querySql: (sql) => this.querySql(sql),
        emit: async (event, data) => {
          if (this.#followers.record([{ event, data }], null, Date.now())) {
            await arm(this.ctx.storage, Date.now() + HAND_AGAIN);
            this.ctx.waitUntil(this.#hand());
          }
        },
      });
    },
    booted: (booted) => {
      this.#linuxGeneration += 1;
      this.#linuxInstanceId = booted.instanceId;
      this.#linuxBootedAt = booted.bootedAt;
      void booted.vm.exited.then((result) => {
        this.#recordLinuxExit(result);
        this.#linux.forget(booted);
      });
    },
    stopped: ({ flush, exit }) => {
      this.#recordLinuxFlush(flush);
      this.#recordLinuxExit(exit);
    },
    refused: () => (this.#gone() ? DELETED : undefined),
  });

  #boxKind: BoxKind | undefined;

  #linuxGeneration = 0;

  #linuxInstanceId: string | undefined;

  #linuxBootedAt: number | undefined;

  #linuxLastExit: BoxLinuxExit | undefined;

  #linuxLastFlush: BoxLinuxFlush | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#deleted =
      ctx.storage.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_box_deleted'")
        .toArray().length > 0;
  }

  get #workspace() {
    this.#opened ??= openWorkspace(
      this.ctx.storage,
      async () => new Response("Boxes do not hold GitHub credentials.", { status: 403 }),
      Option.toArray(this.#container),
    );

    return this.#opened;
  }

  protected openSandbox() {
    return Option.map(this.#container, () =>
      boxOf(this.#workspace, {
        destroy: async () => {
          this.#killServers();
          await this.ctx.container?.destroy().catch(() => undefined);
        },
        fetchPort: async (port, request) => this.getWorkspaceContainer().fetchPort(port, request),
      }),
    );
  }

  async #resolveKind() {
    if (this.#boxKind !== undefined) {
      return this.#boxKind;
    }

    const stored = this.ctx.storage.kv.get("boxKind");

    if (stored === "linux" || stored === "container") {
      this.#boxKind = stored;

      return stored;
    }

    const saved = await this.env.Home.getByName(OWNER).boxById(this.ctx.id.name ?? "");

    const resolved: BoxKind = saved?.kind === "linux" ? "linux" : "container";

    if (saved !== undefined) {
      this.ctx.storage.kv.put("boxKind", resolved);
      this.#boxKind = resolved;
    }

    return resolved;
  }

  #recordLinuxFlush(flush: BoxLinuxFlush) {
    this.#linuxLastFlush = flush;

    if (!this.#gone()) {
      this.ctx.storage.kv.put(LINUX_LAST_FLUSH, flush);
    }
  }

  #linuxStatus() {
    if (
      this.#boxKind !== "linux" &&
      this.ctx.storage.kv.get("boxKind") !== "linux" &&
      this.#linuxGeneration === 0
    ) {
      return undefined;
    }

    const lastFlush =
      this.#linuxLastFlush ??
      Option.getOrUndefined(linuxFlushOf(this.ctx.storage.kv.get(LINUX_LAST_FLUSH)));

    return {
      generation: this.#linuxGeneration,
      instanceId: this.#linuxInstanceId,
      bootedAt: this.#linuxBootedAt,
      lastExit: this.#linuxLastExit,
      lastFlush,
    } satisfies BoxLinuxStatus;
  }

  #recordLinuxExit({ code, kind, reason }: Omit<BoxLinuxExit, "at">) {
    this.#linuxLastExit = { code, kind, reason, at: Date.now() };
  }

  #gone() {
    return this.#deleted || this.#removing !== undefined;
  }

  override getWorkspaceContainer() {
    if (this.#gone()) {
      throw new Error(DELETED);
    }

    if (this.#asleep) {
      throw new Error(ASLEEP);
    }

    return super.getWorkspaceContainer();
  }

  async #working<A>(work: () => Promise<A>) {
    this.#busy += 1;
    this.#lastUsed = Date.now();

    try {
      return await work();
    } finally {
      this.#busy -= 1;
      this.#lastUsed = Date.now();
    }
  }

  async #wake() {
    await arm(this.ctx.storage, Date.now() + IDLE_MS);
    this.#asleep = false;

    if (this.ctx.container?.running === false) {
      this.#deps.clear();
    }
  }

  #comeBack() {
    return Option.getOrUndefined(
      comeBack({ now: Date.now(), lastUsed: this.#lastUsed, busy: this.#busy }),
    );
  }

  #filesLost() {
    return this.ctx.storage.kv.get(FILES_LOST) === true;
  }

  #filesKept() {
    if (!this.#gone() && this.#filesLost()) {
      this.ctx.storage.kv.delete(FILES_LOST);
    }
  }

  async #saved() {
    const box = Option.getOrUndefined(this.openSandbox());

    if (box === undefined) {
      return true;
    }

    const signal = AbortSignal.timeout(SETTLE);

    const cut = new Promise<boolean>((resolve) => {
      signal.addEventListener("abort", () => resolve(false), { once: true });
    });

    return Promise.race([
      this.#workspace
        .ready()
        .then(async () => box.pull(signal))
        .then(
          () => !signal.aborted,
          () => false,
        ),
      cut,
    ]);
  }

  async #sleep(retryCount: number) {
    if (this.#gone()) {
      return;
    }

    const later = this.#comeBack();

    if (later !== undefined) {
      await this.ctx.storage.setAlarm(later);

      return;
    }

    this.#killServers();
    this.#asleep = false;

    if (this.ctx.container?.running === true) {
      const saved = await this.#saved();

      if (this.#gone()) {
        return;
      }

      if (saved) {
        this.#filesKept();
        this.ctx.waitUntil(this.#tellApp());
      } else if (losesFiles(retryCount)) {
        this.ctx.storage.kv.put(FILES_LOST, true);
      } else {
        throw new Error(UNSAVED);
      }
    }

    this.#asleep = true;
    await this.#opened?.close();

    if (this.#gone()) {
      return;
    }

    if (this.ctx.container?.running === true) {
      await this.ctx.container.destroy();
    }

    if (!this.#gone()) {
      await this.ctx.storage.deleteAlarm();
    }
  }

  override async alarm(alarmInfo?: AlarmInvocationInfo) {
    if (this.#gone()) {
      return;
    }

    const later = this.#comeBack();

    await (later === undefined
      ? this.#chain(async () => this.#sleep(alarmInfo?.retryCount ?? 0))
      : this.ctx.storage.setAlarm(later));
    await this.#hand();
  }

  async #handTo(session: string, upto: number, events: ReadonlyArray<BoxEvent>) {
    const answer = await this.env.Session.getByName(session)
      .boxEvents(this.ctx.id.name ?? "", events)
      .catch(() => undefined);

    if (this.#gone() || answer === undefined || !answer.settled) {
      return this.#gone();
    }

    if (answer.following) {
      this.#followers.ack(session, upto);
    } else {
      this.#followers.unfollow(session);
    }

    return true;
  }

  async #hand() {
    return this.#handing(async () => {
      if (this.#gone()) {
        return;
      }

      const handed = await Promise.all(
        this.#followers
          .owed(Date.now())
          .map(async ({ session, upto, events }) => this.#handTo(session, upto, events)),
      );

      if (handed.includes(false) && !this.#gone()) {
        await arm(this.ctx.storage, Date.now() + HAND_AGAIN);
      }
    });
  }

  follow(session: string, events: ReadonlyArray<string>) {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    return this.#followers.follow(session, events)
      ? ({ ok: true } as const)
      : ({ ok: false, error: CROWDED } as const);
  }

  unfollow(session: string) {
    return !this.#gone() && this.#followers.unfollow(session);
  }

  followers() {
    return this.#gone() ? [] : this.#followers.list();
  }

  #servers() {
    return Array.from(this.#served.values(), ({ port, command, state, tail }) => ({
      port,
      command,
      state,
      tail,
    })) satisfies BoxStatus["servers"];
  }

  #tables() {
    return this.ctx.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
      .toArray()
      .flatMap((raw) =>
        Option.toArray(
          Option.filter(
            Option.map(tableRowOf(raw), (row) => row.name),
            (name) => !INTERNAL_TABLE.test(name),
          ),
        ),
      );
  }

  status() {
    if (this.#gone()) {
      return {
        id: this.ctx.id.name ?? "",
        running: false,
        servers: [],
        tables: [],
      } satisfies BoxStatus;
    }

    return {
      id: this.ctx.id.name ?? "",
      running: this.#linux.running() || (this.ctx.container?.running ?? false),
      servers: this.#servers(),
      tables: this.#tables(),
      unsavedFilesLost: this.#filesLost() || undefined,
      linux: this.#linuxStatus(),
    } satisfies BoxStatus;
  }

  #tell(notice: BoxLiveNotice) {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(notice));
      }
    }
  }

  async #tellApp() {
    if (this.#gone() || this.ctx.getWebSockets().length === 0) {
      return;
    }

    const version = await appVersion(this.#workspace.fs);

    if (!this.#gone()) {
      this.#tell({ type: "app", version });
    }
  }

  #tellData() {
    if (this.#dataChanged) {
      return;
    }

    this.#dataChanged = true;
    queueMicrotask(() => {
      this.#dataChanged = false;
      this.#tell({ type: "data" });
    });
  }

  #rowChanges() {
    return this.ctx.storage.sql.exec("SELECT total_changes() AS changes").one()["changes"];
  }

  async #live(request: Request, tags: Array<string> = []) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return refuse("Expected a WebSocket.", 426);
    }

    const pair = new WebSocketPair();

    this.ctx.acceptWebSocket(pair[1], tags);

    const version = await appVersion(this.#workspace.fs);

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    pair[1].send(JSON.stringify({ type: "app", version } satisfies BoxLiveNotice));

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  querySql(sql: string, params: ReadonlyArray<string | number | null> = []) {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    if (FORBIDDEN_SQL.test(sql)) {
      return { ok: false, error: "Queries cannot access internal _box_ tables." } as const;
    }

    const before = this.#rowChanges();

    try {
      const cursor = this.ctx.storage.sql.exec(sql, ...params);

      const rawRows = cursor.toArray();

      const rows = rawRows.flatMap((raw) => Option.toArray(jsonRowOf(raw)));

      return {
        ok: true,
        result: {
          rows,
          rowsRead: cursor.rowsRead,
          rowsWritten: cursor.rowsWritten,
        } satisfies BoxSqlResult,
      } as const;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } as const;
    } finally {
      if (this.#rowChanges() !== before) {
        this.#tellData();
      }
    }
  }

  async #api(deadline: number) {
    const read = await readApi(this.#workspace.fs);

    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    if (!read.ok) {
      return read;
    }

    const api = {
      loader: this.env.LOADER,
      box: this.ctx.id.toString(),
      source: read.source,
      deadline,
    };

    const known = Option.filter(this.#listed, ({ source }) => source === api.source);

    if (Option.isSome(known)) {
      return { ok: true, api, calls: known.value.calls } as const;
    }

    const listed = await listCalls(api);

    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    if (!listed.ok) {
      return listed;
    }

    this.#listed = Option.some({ source: api.source, calls: listed.calls });

    return { ok: true, api, calls: listed.calls } as const;
  }

  async listing() {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    const found = await this.#api(CALL_DEADLINE);

    return found.ok ? ({ ok: true, calls: found.calls } as const) : found;
  }

  async call(body: BoxCallBody, caller: BoxCaller, deadline = CALL_DEADLINE) {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    const found = await this.#api(deadline);

    if (!found.ok) {
      return found;
    }

    const answer = await runCall(found.api, found.calls, body, caller, {
      query: (sql, params) => this.querySql(sql, params),
      atomic: (work) => this.ctx.storage.transactionSync(work),
    });

    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    if (!answer.ok) {
      return answer;
    }

    const source = caller.kind === "page" ? null : caller.session;

    if (this.#followers.record(answer.events, source, Date.now())) {
      await arm(this.ctx.storage, Date.now() + HAND_AGAIN);
      this.ctx.waitUntil(this.#hand());
    }

    return { ok: true, output: answer.output } as const;
  }

  async exec(command: string, cwd?: string, timeoutMs?: number, id: string = crypto.randomUUID()) {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    this.#execs.set(id, { stopped: false });

    try {
      return await this.#working(async () => this.#exec(command, id, cwd, timeoutMs));
    } finally {
      this.#execs.delete(id);
    }
  }

  async stopExec(id: string) {
    const exec = this.#execs.get(id);

    if (exec !== undefined) {
      exec.stopped = true;
      await exec.run?.kill().catch(() => undefined);
    }
  }

  async #missing(box: Sandbox, cwd: string) {
    const known = this.#deps.get(cwd);

    return known === "failed" || known === "cut" || !(await box.installed(cwd).catch(() => true));
  }

  async #install(
    box: Sandbox,
    setup: string,
    options: { readonly cwd: string; readonly env?: Readonly<Record<string, string>> },
    exec?: Exec,
  ) {
    const run = await box.exec(setup === "auto" ? AUTO_INSTALL : setup, {
      ...options,
      timeoutMs: BOOTSTRAP_TIMEOUT,
    });

    track(exec, run);

    const result = await drainRun(run);
    const ok = succeeded(result);

    if (ok) {
      this.#deps.delete(options.cwd);
    } else if (setup === "auto" || exec !== undefined) {
      this.#deps.set(options.cwd, exec?.stopped === true ? "cut" : "failed");
    }

    return { ...result, ok };
  }

  async #prepare(box: Sandbox, command: string, cwd: string, exec: Exec | undefined) {
    if (!needsDeps(command) || this.#deps.get(cwd) === "ready") {
      return { ok: true, note: "" } as const;
    }

    if (this.#deps.get(cwd) === "failed") {
      return {
        ok: true,
        note: `\n[raiden's last dependency install in ${cwd} failed, so it did not install again]`,
      } as const;
    }

    const missing = await this.#missing(box, cwd);

    if (exec?.stopped === true) {
      return { ok: false, error: TURN_STOPPED } as const;
    }

    if (!missing) {
      this.#deps.set(cwd, "ready");

      return { ok: true, note: "" } as const;
    }

    const saved = await this.env.Home.getByName(OWNER).boxById(this.ctx.id.name ?? "");
    const since = Date.now();

    const { ok, exit, output } = await this.#install(
      box,
      saved?.setup.trim() || "auto",
      { cwd },
      exec,
    );

    if (!ok) {
      return {
        ok: false,
        error: `Nothing ran: installing the missing dependencies in ${cwd} failed after ${seconds(since)} (exit ${exit}). raiden will not try again here until the container restarts; fix the cause and run the install with box_exec.\nInstall output:\n${tailOf([], output).join("\n")}`,
      } as const;
    }

    this.#deps.set(cwd, "ready");

    return {
      ok: true,
      note: `\n[dependencies were missing in ${cwd}, so raiden installed them first, in ${seconds(since)}]`,
    } as const;
  }

  async #exec(command: string, id: string, cwd?: string, timeoutMs?: number) {
    const deadline = timeoutMs ?? DEADLINE;

    if ((await this.#resolveKind()) === "linux") {
      return this.#chain(async () => {
        if (this.#gone()) {
          return { ok: false, error: DELETED } as const;
        }

        if (this.#execs.get(id)?.stopped === true) {
          return { ok: false, error: TURN_STOPPED } as const;
        }

        try {
          const linux = await this.#linux.ensure();

          if (this.#execs.get(id)?.stopped === true) {
            return { ok: false, error: TURN_STOPPED } as const;
          }

          const outcome = await linux.exec(command, cwd, deadline);

          this.#recordLinuxFlush(outcome.flush);

          if (outcome.vm === "stopped") {
            this.#linux.forget(linux);
          } else if (outcome.vm === "unresponsive") {
            await this.#linux.replace(linux);
          }

          if (this.#gone()) {
            return { ok: false, error: DELETED } as const;
          }

          return outcome.ok
            ? ({ ok: true, result: outcome.result } as const)
            : ({ ok: false, error: outcome.error } as const);
        } catch (error) {
          if (this.#gone()) {
            return { ok: false, error: DELETED } as const;
          }

          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          } as const;
        }
      });
    }

    const box = Option.getOrUndefined(this.openSandbox());

    if (box === undefined) {
      return { ok: false, error: "This stage has no containers." } as const;
    }

    return this.#chain(async () => {
      if (this.#gone()) {
        return { ok: false, error: DELETED } as const;
      }

      if (this.#execs.get(id)?.stopped === true) {
        return { ok: false, error: TURN_STOPPED } as const;
      }

      try {
        await this.#wake();
        await this.#workspace.ready();

        if ((await pushed(box, SETTLE)) === "lost") {
          return { ok: false, error: "Workspace sync to Box container timed out." } as const;
        }

        const exec = this.#execs.get(id);
        const at = directory(cwd);
        const prepared = await this.#prepare(box, command, at, exec);

        if (this.#gone()) {
          return { ok: false, error: DELETED } as const;
        }

        if (this.#execs.get(id)?.stopped === true) {
          return { ok: false, error: TURN_STOPPED } as const;
        }

        if (!prepared.ok) {
          return prepared;
        }

        const run = await box.exec(command, { cwd: at, timeoutMs: deadline });

        track(exec, run);

        const ran = await drainRun(run);
        const result = { ...ran, output: `${ran.output}${prepared.note}` };

        if (succeeded(ran) && installs(command)) {
          this.#deps.clear();
        }

        if (this.#gone()) {
          return { ok: false, error: DELETED } as const;
        }

        const saved = await this.#saved();

        if (this.#gone()) {
          return { ok: false, error: DELETED } as const;
        }

        if (!saved) {
          return {
            ok: false,
            error:
              "The command ran, but its files did not reach Box storage. Check the published app before retrying.",
          } as const;
        }

        this.#filesKept();
        this.ctx.waitUntil(this.#tellApp());

        return { ok: true, result: result satisfies BoxExecResult } as const;
      } catch (error) {
        if (this.#gone()) {
          return { ok: false, error: DELETED } as const;
        }

        throw error;
      }
    });
  }

  #stopped(port: number, id: string) {
    const server = this.#served.get(port);

    if (server?.run.id === id) {
      this.#served.set(port, { ...server, state: "stopped" });
    }
  }

  async #keep(port: number, run: Run) {
    let code = -1;

    for await (const event of run.events()) {
      const known = this.#served.get(port);

      if (known?.run.id !== run.id) {
        return code;
      }

      if (event.name === "exit") {
        code = event.code;
      } else {
        this.#served.set(port, { ...known, tail: tailOf(known.tail, event.value) });
      }
    }

    this.#stopped(port, run.id);

    return code;
  }

  async serve(input: BoxServeBody) {
    if (this.#gone()) {
      return { ok: false, detail: DELETED } satisfies BoxServeResult;
    }

    const port = input.port ?? PREVIEW_PORT;

    if (this.#restarting.has(port)) {
      return { ok: false, detail: `Port ${port} is already starting.` } satisfies BoxServeResult;
    }

    return shared(this.#restarting, port, async (current) =>
      this.#working(async () => this.#serve(input, current)),
    );
  }

  async #serve(input: BoxServeBody, current: () => boolean) {
    if ((await this.#resolveKind()) === "linux") {
      return {
        ok: false,
        detail: "Linux Boxes do not run long-lived servers; use a container Box for box_serve.",
      } satisfies BoxServeResult;
    }

    const box = Option.getOrUndefined(this.openSandbox());

    if (box === undefined) {
      return {
        ok: false,
        detail: "This stage has no containers.",
      } satisfies BoxServeResult;
    }

    const command = input.command?.trim() ?? "";

    if (command === "") {
      return {
        ok: false,
        detail: "Provide a start command for the Box.",
      } satisfies BoxServeResult;
    }

    const open = portOf(String(input.port ?? PREVIEW_PORT));

    if (Option.isNone(open)) {
      return {
        ok: false,
        detail: "Pick a port from 1024 to 65535 other than 8080.",
      } satisfies BoxServeResult;
    }

    const port = open.value;

    const cwd = directory(input.cwd);

    const env = { ...input.env, HOST: "0.0.0.0", PORT: String(port) };

    const stopped = () => ({ ok: false, detail: this.#gone() ? DELETED : STOPPED }) as const;

    return this.#chain(async () => {
      if (!current() || this.#gone()) {
        return stopped();
      }

      try {
        await this.#wake();
        await this.#workspace.ready();

        if (!current()) {
          return stopped();
        }

        const before = this.#served.get(port);

        if (before !== undefined) {
          this.#served.delete(port);
          await before.run.kill().catch(() => undefined);
        }

        if ((await pushed(box, SETTLE)) === "lost") {
          return {
            ok: false,
            detail: "Files did not reach the Box container in time; it was restarted. Try again.",
          };
        }

        const setup = input.setup?.trim() || "auto";

        if (setup !== "auto" || (await this.#missing(box, cwd))) {
          if (!current()) {
            return stopped();
          }

          const result = await this.#install(box, setup, { cwd, env });

          if (!result.ok) {
            return { ok: false, detail: `Setup failed (exit ${result.exit}):\n${result.output}` };
          }
        }

        if (!current()) {
          return stopped();
        }

        const run = await box.exec(command, { cwd, base: PREVIEW_BASE, env });

        if (!current()) {
          await run.kill().catch(() => undefined);

          return stopped();
        }

        this.#served.set(port, { port, command, state: "starting", tail: [], run });

        const ended = this.#keep(port, run).catch(() => {
          this.#stopped(port, run.id);

          return -1;
        });

        const probe = await readyOf(box, port, ended, { wait: SETTLE, signal: undefined });
        const url = probe.kind === "answered" ? await this.previewUrl(port) : undefined;
        const server = this.#served.get(port);

        if (
          !current() ||
          server?.run !== run ||
          (probe.kind === "answered" && server.state !== "starting")
        ) {
          return stopped();
        }

        if (probe.kind !== "answered") {
          if (probe.kind === "starting") {
            this.#stopped(port, run.id);
            await run.kill().catch(() => undefined);
          }

          const reason =
            probe.kind === "exited"
              ? `never answered: exited ${probe.code}`
              : "did not answer in time";

          const last = server.tail.length > 0 ? `\n${server.tail.join("\n")}` : "";

          return { ok: false, detail: `Port ${port} ${reason}.${last}` };
        }

        this.#served.set(port, { ...server, state: "serving" });

        return {
          ok: true,
          detail: `Port ${port} answers ${probe.status}.`,
          url,
          server: this.#servers().find((each) => each.port === port),
        };
      } catch (error) {
        if (!current() || this.#gone()) {
          return stopped();
        }

        await this.stopServer(port);
        throw error;
      }
    });
  }

  async stopServer(port: number) {
    if (this.#gone()) {
      return this.status();
    }

    this.#restarting.delete(port);
    const existing = this.#served.get(port);

    if (existing !== undefined) {
      this.#served.set(port, { ...existing, state: "stopped" });
      await existing.run.kill().catch(() => undefined);
    }

    return this.status();
  }

  async callPort(input: BoxFetchBody) {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    const box = Option.getOrUndefined(this.openSandbox());

    if (box === undefined) {
      return { ok: false, error: "This stage has no containers." } as const;
    }

    const open = portOf(String(input.port));

    if (Option.isNone(open)) {
      return { ok: false, error: "Pick a port from 1024 to 65535 other than 8080." } as const;
    }

    const path = input.path.startsWith("/") ? input.path : `/${input.path}`;

    try {
      const response = await box.fetchPort(
        open.value,
        new Request(`http://localhost${path}`, {
          method: input.method ?? "GET",
          headers: input.headers ?? {},
          body: input.method === "GET" || input.method === "HEAD" ? null : (input.body ?? null),
        }),
      );

      const responseHeaders: Record<string, string> = {};

      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });

      const body = clip(await response.text(), MAX_FETCH_BODY);

      return {
        ok: true,
        result: {
          status: response.status,
          headers: responseHeaders,
          body,
        } satisfies BoxFetchResult,
      } as const;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } as const;
    }
  }

  async previewUrl(port: number, path = PREVIEW_BASE) {
    if (this.#gone()) {
      return undefined;
    }

    const origin = previewOrigin(this.env);

    return Option.isNone(origin)
      ? undefined
      : previewLink(origin.value, this.ctx.id.name ?? "", port, Date.now(), path);
  }

  async appUrl() {
    if (this.#gone()) {
      return undefined;
    }

    const origin = previewOrigin(this.env);

    if (Option.isNone(origin)) {
      return undefined;
    }

    const url = await previewLink(origin.value, this.ctx.id.name ?? "", APP_TARGET, Date.now());

    return this.#gone() ? undefined : url;
  }

  async pageErrors() {
    if (this.#gone()) {
      return [];
    }

    const version = await appVersion(this.#workspace.fs);

    return this.#gone() ? [] : this.#pageErrors.list(version, Date.now());
  }

  async #pageState() {
    const errors = await this.pageErrors();

    if (errors.length > 0) {
      return ` Errors open pages reported on this version:\n${errors.join("\n")}`;
    }

    return this.ctx.getWebSockets(PAGE_SOCKET).length === 0
      ? " No page has it open now, so page errors would not show here."
      : " Open pages reported no errors on this version.";
  }

  async checkApp(path: string) {
    if (this.#gone()) {
      return { ok: false, error: DELETED } as const;
    }

    if (Option.isNone(previewOrigin(this.env))) {
      return { ok: false, error: "Preview link unavailable." } as const;
    }

    if ([BOX_SQL_PATH, BOX_CALL_PATH, BOX_ERROR_PATH].includes(path)) {
      return { ok: false, error: "This app route only accepts POST." } as const;
    }

    const response = await appResponse(this.#workspace.fs, "GET", path);

    if (!response.ok) {
      return {
        ok: false,
        error: `HTTP ${response.status} for ${path}. Publish the sidebar page at /workspace/app/index.html and its assets under /workspace/app.`,
      } as const;
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    const digest = await sha256Bytes(bytes);
    const state = path === "/" || path === "/index.html" ? await this.#pageState() : "";

    return this.#gone()
      ? ({ ok: false, error: DELETED } as const)
      : ({
          ok: true,
          detail: `Box app GET ${path} returned HTTP 200, ${response.headers.get("Content-Type")}, ${bytes.length} bytes, sha256 ${digest}.${state}`,
        } as const);
  }

  async #appLink() {
    const url = await this.appUrl();

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    if (url === undefined) {
      return refuse("Preview link unavailable.", 400);
    }

    const ready = Option.isSome(await appFile(this.#workspace.fs, APP_INDEX));

    return this.#gone()
      ? refuse(DELETED, DELETED_STATUS)
      : Response.json({ url, ready } satisfies BoxAppLink);
  }

  #killServers() {
    this.#restarting.clear();
    const servers = [...this.#served.values()];

    this.#served.clear();

    for (const server of servers) {
      void server.run.kill().catch(() => undefined);
    }
  }

  async #halt() {
    const container = this.ctx.container;

    this.#killServers();
    await this.#linux.stop();

    if (container?.running === true) {
      await container.destroy();
    }
  }

  async #erase() {
    try {
      await this.#halt();
      await this.#chain(async () => {
        await this.#halt();
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        this.ctx.storage.sql.exec(
          "CREATE TABLE IF NOT EXISTS _box_deleted (id INTEGER PRIMARY KEY)",
        );
        this.#deleted = true;

        for (const socket of this.ctx.getWebSockets()) {
          socket.close(BOX_DELETED_CODE, DELETED);
        }
      });
    } catch (error) {
      this.#removing = undefined;

      throw error;
    }
  }

  async remove() {
    if (!this.#deleted) {
      this.#removing ??= this.#erase();
      await this.#removing;
    }
  }

  async destroyContainer() {
    if (this.#gone()) {
      return this.status();
    }

    this.#restarting.clear();

    for (const [port, server] of this.#served) {
      this.#stopped(port, server.run.id);
    }

    await this.#linux.stop();
    await this.ctx.container?.destroy().catch(() => undefined);

    return this.status();
  }

  #spend(nonce: string, expires: number) {
    const now = Date.now();

    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS _box_spent (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
    );
    this.ctx.storage.sql.exec("DELETE FROM _box_spent WHERE expires <= ?", now);

    return (
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO _box_spent (nonce, expires) VALUES (?, ?)",
        nonce,
        expires,
      ).rowsWritten > 0
    );
  }

  async #sql(request: Request) {
    const body = sqlBodyOf(await request.text());

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    if (Option.isNone(body)) {
      return refuse("Invalid SQL body.", 400);
    }

    const answer = this.querySql(body.value.sql, body.value.params ?? []);

    return answer.ok ? Response.json(answer.result) : refuse(answer.error, 400);
  }

  async #pageCall(request: Request) {
    const body = callBodyOf(await request.text());

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    if (Option.isNone(body)) {
      return refuse("Invalid call body.", 400);
    }

    const answer = await this.call(body.value, { kind: "page" });

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    return answer.ok
      ? new Response(answer.output, { headers: { "Content-Type": "application/json" } })
      : refuse(answer.error, 400);
  }

  async #pageError(request: Request) {
    const body = pageErrorOf(await request.text());
    const version = await appVersion(this.#workspace.fs);

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    if (Option.isNone(body)) {
      return refuse("Invalid error body.", 400);
    }

    if (version !== "" && body.value.version === version) {
      this.#pageErrors.record(version, body.value.message, Date.now());
    }

    return new Response(null, { status: 204 });
  }

  async #fromApp(request: Request, url: URL, answer: () => Promise<Response>) {
    if (request.method !== "POST") {
      return refuse("Method not allowed.", 405);
    }

    if (request.headers.get("Origin") !== url.origin) {
      return refuse("Only this Box's own app can query it.", 403);
    }

    return answer();
  }

  #serving(port: number) {
    return this.#served.get(port)?.state === "serving";
  }

  async #reopen(request: Request, port: number) {
    if (!navigates(request)) {
      return refuse(STOPPED, 503);
    }

    const result = await shared(this.#restarting, port, async (current) =>
      this.#working(async () => {
        const saved = await this.env.Home.getByName(OWNER).boxById(this.ctx.id.name ?? "");

        if (
          !current() ||
          saved === undefined ||
          saved.port !== port ||
          saved.command.trim() === ""
        ) {
          return { ok: false, detail: STOPPED };
        }

        return this.#serve({ command: saved.command, setup: saved.setup, port }, current);
      }),
    );

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    return result.ok ? undefined : refuse(result.detail, 503);
  }

  async #preview(request: Request, url: URL, origin: Origin) {
    const now = Date.now();

    const admission = await admit(origin, request, now);

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    if (admission.kind === "refused") {
      return refuse(admission.message, admission.status);
    }

    if (admission.session !== this.ctx.id.name) {
      return refuse("Open the preview from raiden.", 403);
    }

    if (url.searchParams.has(PREVIEW_PARAM)) {
      const response = await exchangePreviewLink(origin, url, admission, now, (nonce, expires) =>
        this.#spend(nonce, expires),
      );

      return this.#gone() ? refuse(DELETED, DELETED_STATUS) : response;
    }

    if (admission.target === APP_TARGET) {
      if (url.pathname === BOX_SQL_PATH) {
        return this.#fromApp(request, url, async () => this.#sql(request));
      }

      if (url.pathname === BOX_CALL_PATH) {
        return this.#fromApp(request, url, async () => this.#pageCall(request));
      }

      if (url.pathname === BOX_ERROR_PATH) {
        return this.#fromApp(request, url, async () => this.#pageError(request));
      }

      if (url.pathname === BOX_LIVE_PATH) {
        return request.headers.get("Origin") === url.origin
          ? this.#live(request, [PAGE_SOCKET])
          : refuse("Only this Box's own app can follow it.", 403);
      }

      const document = appDocument(request, url.pathname);
      const version = document ? await appVersion(this.#workspace.fs) : "";
      const response = await appResponse(this.#workspace.fs, request.method, url.pathname);

      if (this.#gone()) {
        return refuse(DELETED, DELETED_STATUS);
      }

      const parent = shellOrigin(this.env);

      if (!document) {
        return response;
      }

      const live = withBoxLive(withBoxErrors(response, version), version);

      return parent === undefined ? live : withBoxSnapshotBridge(live, parent);
    }

    const port = admission.target;

    const reopening = !this.#serving(port) || (this.#restarting.has(port) && navigates(request));

    if (reopening) {
      const refused = await this.#reopen(request, port);

      if (refused !== undefined) {
        return refused;
      }
    }

    const box = Option.getOrUndefined(this.openSandbox());

    if (box === undefined) {
      return refuse("This stage has no containers.", 404);
    }

    const dest = request.headers.get("Sec-Fetch-Dest");

    const isUpgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";

    if (!isUpgrade) {
      this.#lastUsed = Date.now();
    }

    if (!reopening && !isUpgrade && (dest === null || NAVIGATION.has(dest))) {
      await this.#chain(async () => {
        if (!this.#gone() && this.#serving(port)) {
          await pushed(box, SETTLE);
        }
      });
    }

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    if (!this.#serving(port)) {
      return refuse(STOPPED, 503);
    }

    const headers = new Headers(request.headers);

    headers.set("Cookie", withoutToken(request.headers.get("Cookie")));

    return box.fetchPort(
      port,
      new Request(new Request(`http://localhost${url.pathname}${url.search}`, request), {
        headers,
      }),
    );
  }

  async memo(job: MemoRequest) {
    if (this.ctx.id.name !== MEMO_BOX || !this.ctx.container) {
      throw new Error("OptMem requires an isolated container.");
    }

    return runMemo(this.ctx.container, job);
  }

  override async fetch(request: Request) {
    if (this.ctx.id.name === MEMO_BOX) {
      return refuse("Not found.", 404);
    }

    if (this.#gone()) {
      return refuse(DELETED, DELETED_STATUS);
    }

    const url = new URL(request.url);

    const origin = previewOrigin(this.env);

    if (Option.isSome(origin) && onPreview(origin.value, url.hostname)) {
      return this.#preview(request, url, origin.value);
    }

    if (url.pathname === "/api" && Option.isSome(this.#container)) {
      return this.#container.value.handleFetch(request);
    }

    if (url.pathname.endsWith("/status") && request.method === "GET") {
      return Response.json(this.status());
    }

    if (url.pathname.endsWith("/exec") && request.method === "POST") {
      const body = execBodyOf(await request.text());

      if (Option.isNone(body)) {
        return refuse("Invalid exec body.", 400);
      }

      const answer = await this.exec(body.value.command, body.value.cwd, body.value.timeoutMs);

      return answer.ok ? Response.json(answer.result) : refuse(answer.error, 409);
    }

    if (url.pathname.endsWith("/serve") && request.method === "POST") {
      const body = serveBodyOf(await request.text());

      if (Option.isNone(body)) {
        return refuse("Invalid serve body.", 400);
      }

      const answer = await this.serve(body.value);

      return answer.ok ? Response.json(answer) : refuse(answer.detail, 409);
    }

    if (url.pathname.endsWith("/followers") && request.method === "GET") {
      return Response.json(this.followers());
    }

    const follower = FOLLOWER.exec(url.pathname)?.[1];

    if (follower !== undefined && request.method === "DELETE") {
      this.unfollow(follower);

      return Response.json(this.followers());
    }

    const stop = STOP_PORT.exec(url.pathname);

    if (stop !== null && request.method === "POST") {
      const open = portOf(stop[1] ?? "");

      if (Option.isNone(open)) {
        return refuse("Invalid port.", 400);
      }

      return Response.json(await this.stopServer(open.value));
    }

    if (url.pathname.endsWith("/fetch") && request.method === "POST") {
      const body = fetchBodyOf(await request.text());

      if (Option.isNone(body)) {
        return refuse("Invalid fetch body.", 400);
      }

      const answer = await this.callPort(body.value);

      return answer.ok ? Response.json(answer.result) : refuse(answer.error, 502);
    }

    if (url.pathname.endsWith("/sql") && request.method === "POST") {
      return this.#sql(request);
    }

    if (url.pathname.endsWith("/live") && request.method === "GET") {
      return this.#live(request);
    }

    if (url.pathname.endsWith("/app-link") && request.method === "POST") {
      return this.#appLink();
    }

    const link = PREVIEW_LINK.exec(url.pathname);

    if (link !== null && request.method === "POST") {
      const open = portOf(link[1] ?? "");

      if (Option.isNone(open) || Option.isNone(origin)) {
        return refuse("Preview link unavailable.", 400);
      }

      const target = await previewLink(
        origin.value,
        this.ctx.id.name ?? "",
        open.value,
        Date.now(),
      );

      if (this.#gone()) {
        return refuse(DELETED, DELETED_STATUS);
      }

      if (url.searchParams.get("open") === "1") {
        return new Response(null, {
          status: 303,
          headers: {
            Location: target,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          },
        });
      }

      return Response.json({
        url: target,
        ...Option.match(
          Option.fromUndefinedOr(this.#servers().find((server) => server.port === open.value)),
          { onNone: () => ({}), onSome: (server) => ({ server }) },
        ),
      });
    }

    if (url.pathname.endsWith("/tty") && request.headers.get("Upgrade") === "websocket") {
      if ((await this.#resolveKind()) !== "linux") {
        return refuse("Interactive /tty is only available on linux Boxes.", 409);
      }

      if (this.#gone()) {
        return refuse(DELETED, DELETED_STATUS);
      }

      const [ready] = await Promise.allSettled([this.#linux.ensure()]);

      if (this.#gone()) {
        return refuse(DELETED, DELETED_STATUS);
      }

      if (ready.status === "rejected") {
        throw ready.reason;
      }

      const linux = ready.value;

      const pair = new WebSocketPair();

      const client = pair[0];

      const server = pair[1];

      server.accept();

      const proc = await linux.spawn();

      server.addEventListener("message", (event) => {
        const frame = ttyMessageOf(event.data);

        if (Option.isSome(frame)) {
          void proc.write(isString(frame.value) ? frame.value : new Uint8Array(frame.value));
        }
      });

      server.addEventListener("close", () => {
        void proc.kill("HUP");
      });

      void (async () => {
        const reader = proc.output.getReader();

        try {
          for (;;) {
            const { value, done } = await reader.read();

            if (done) {
              break;
            }

            if (value !== undefined) {
              server.send(value);
            }
          }
        } finally {
          const flush = await linux.sync();

          this.#recordLinuxFlush(flush);
          server.close();
        }
      })();

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname.endsWith("/sandbox") && request.method === "POST") {
      return Response.json(await this.destroyContainer());
    }

    return refuse("Not found.", 404);
  }
}
