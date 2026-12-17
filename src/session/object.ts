import { localRuntime } from "../access/contract.ts";
import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { createInlineCodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
import {
  createRegistry,
  Harness,
  InboxDoc,
  LiveDoc,
  UsageDoc,
  UserEntry,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createCloudflarePhotonImages } from "@earendil-works/pi-durable/images/cloudflare";
import type {
  ConversationWatch,
  Cursor,
  EntryRecord,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { PiHarness, ROOT_SESSION } from "agents/harness/pi";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Lifecycle } from "agents/lifecycle";
import type { LifecycleJob, LifecycleJobContext } from "agents/lifecycle";
import { createAI } from "agents/models/pi-ai";
import { Data, Option, Schema } from "effect";
import { createBrowseTool } from "../browse/browse.ts";
import { createScreenshotTool, publicTarget } from "../browse/screenshot.ts";
import { userInput } from "../files/fit.ts";
import {
  callFile,
  copyFiles,
  copyListed,
  deleteFiles,
  missingFiles,
  originals,
  readFile,
  saveCapture,
  saveScreenshot,
} from "../files/store.ts";
import { branchOf } from "../github/proxy.ts";
import type { Answered } from "../github/pull.ts";
import { OWNER } from "../home/object.ts";
import { sha256 } from "../core/sha256.ts";
import {
  BOX_EVENTS,
  CHILD_REPORT,
  fromOwner,
  HistoryQuery,
  PARENT_TAG,
  queuedAmong,
  saidIn,
  transcript,
} from "../protocol/conversation.ts";
import type { Transcript } from "../protocol/conversation.ts";
import { SessionKind, Spend } from "../protocol/home.ts";
import {
  AttachRequest,
  IdempotencyKey,
  MAX_ATTACH_COMMENT,
  MAX_ATTACH_FILES,
  PrAction,
  PrAnswer,
  PrEntry,
  QueueChange,
  SubmitBody,
  SETUP,
  Setup,
} from "../protocol/session.ts";
import { bridgesOf } from "../providers/bridges.ts";
import { providers } from "../providers/catalog.ts";
import { chatgptFrom } from "../providers/egress.ts";
import {
  choiceIn,
  DEFAULT_MODEL,
  effortFor,
  lockedOut,
  ModelChoice,
  offered,
  unmatched,
  unlocked,
} from "../providers/contract.ts";
import type {
  Changes,
  FrameOps,
  PrList,
  PrStatus,
  SandboxStatus,
  SessionDebug,
  Snapshot,
  Stopped,
} from "../protocol/session.ts";
import type { Down, ExecFrame } from "../runner/contract.ts";
import { decide, fold, held, owed, publish, reconcile, spendOf, view } from "./fold.ts";
import { importEntries, readEntries } from "./fork.ts";
import { ROOT } from "./root.ts";
import { createAskTool } from "./ask.ts";
import { createTrackTool } from "./track.ts";
import type { TrackHost } from "./track.ts";
import { openDeskCalls } from "./visuals.ts";
import { createBriefTool, createDeskSection } from "./brief.ts";
import { createHtmlRenderTool } from "./html.ts";
import type { BriefHost } from "./brief.ts";
import { AnswerBody, Tracked } from "../protocol/desk.ts";
import type { AnswerRefusal, AnsweredBy, BriefArgs, TrackArgs } from "../protocol/desk.ts";
import type { AskArgs, AskHost, Asking } from "./ask.ts";
import { checkoutBox } from "./box.ts";
import { openCheckout } from "./checkout.ts";
import type { Legacy } from "./checkout.ts";
import { Diff } from "./diff.ts";
import { createExecTools, lockHost, PREVIEW_PORT, SAVED, ServeArgs, SETTLE } from "./exec.ts";
import { openFiles } from "./files.ts";
import { clone, commit, diff, inspect, probeHead, push } from "./git.ts";
import { openLegacy } from "./legacy.ts";
import { openLog } from "./log.ts";
import {
  Command,
  Decision,
  Event,
  Lock,
  Phase,
  Refusal,
  SandboxAction,
  Ship,
  QUESTION_CHARS,
  Ui,
} from "./state.ts";
import type { ExecOutcome, Observed, Published, Question } from "./state.ts";
import type { Origin } from "./preview.ts";
import {
  admit,
  exchangePreviewLink,
  APP_TARGET,
  onPreview,
  PREVIEW_PARAM,
  NAVIGATION,
  PREVIEW_LINK,
  portOf,
  previewLink,
  previewOrigin,
  withoutToken,
} from "./preview.ts";
import { withAnnotateBridge } from "./preview-bridge.ts";
import { BoxServeBody } from "../protocol/box.ts";
import type { BoxEvent } from "../protocol/box.ts";
import { createSetupSection, PREVIEW_SCRIPT } from "./setup.ts";
import { createSkillSections, createSkillTool } from "./skills.ts";
import type { SkillHost } from "./skills.ts";
import { createBoxesHost, createBoxesSection, createBoxTools } from "./boxes.ts";
import { callText, during, filesIn, narrow, newest, page } from "./read.ts";
import { ChildDiff, createSubagentTools, kindOf, notInCrew, nounOf } from "./subagents.ts";
import { createModelsSection } from "./models.ts";
import type { ModelsHost } from "./models.ts";
import { createMemoryExtension, indexMemoryStep, MEMORY_PREAMBLE } from "./memory/extension.ts";
import { openMemoryStore } from "./memory/store.ts";
import type { MemoryStore } from "./memory/store.ts";
import { createMcpExtension } from "./mcp.ts";
import type { ChildRead, Delivery, ReadAt, Spawned, SubagentSummary } from "./subagents.ts";
import {
  closing,
  createReportTool,
  filesIn as proofIn,
  openReports,
  owesReport,
  rendered,
  standing,
  unread,
} from "./report.ts";
import type { Closing, Report, ReportHost, Stated } from "./report.ts";
import { ownersItem, placeOf } from "./queue.ts";
import { openEvents } from "./events.ts";
import { reasonOf } from "./refusal.ts";
import { BOX_EVENT, brief, DESK, REPORT, REVIEW, SEND, SPAWN, spokenByOwner } from "./words.ts";
import type { Said } from "./words.ts";
import { createWorkspaceTools, openLocalWorkspace, openWorkspace } from "./workspace.ts";
import { runnerBox } from "./runner.ts";
import { IDLE_MS } from "../box/idle.ts";
import { containerSandbox, NO_SANDBOX } from "./sandbox.ts";
import type { Sandbox } from "./sandbox.ts";
import { decodeSparse, encodeSparse } from "./save.ts";
import type { Part, Saved } from "./save.ts";

const MODEL = DEFAULT_MODEL.id;

const FIRST_CHOICE: ModelChoice = {
  provider: DEFAULT_MODEL.provider,
  model: DEFAULT_MODEL.id,
  effort: effortFor(DEFAULT_MODEL.provider, DEFAULT_MODEL.id),
};

const PREAMBLE =
  "You are raiden, a coding assistant. The user's repository is checked out at /workspace. Use the tools to read and change its files and to run commands there, then answer plainly and briefly. Each tool's description says what it can run: npm, node, tests and builds need the container tool, and a dev server needs serve (which polls until ready and supports setup: 'auto'); when neither is offered, say this session cannot run them. Use html_render to show charts, diagrams, or interactive UI mockups directly inline in chat. This project also supports shared Boxes — persistent Durable Objects with their own SQLite database, Container, and live preview URL visible to all threads and Captains on the Box's home repo and the projects it is shared with: use box_list, box_create, box_call, box_follow, box_sql, box_exec, box_serve, box_fetch, and box_app to build or tap into them.";

const GITHUB =
  "git and gh act as the owner: raiden adds their GitHub token outside the container, so never ask for a token or set one. Commit on the checked-out branch or a new one, push with git push -u origin HEAD, open the pull request with gh pr create, and merge with gh pr merge --merge only when the owner asks. raiden refuses pushes to the default branch. Once a pull request merges, start new work on a fresh branch from the default branch. After you open or adopt a pull request, call link_pr with its number so the owner sees its status. Previously linked PRs stay visible; attach_to_pr posts session screenshots or videos to the most recently added one.";

const SUBAGENT_GITHUB =
  "Commit your work on the checked-out branch; the session that started you reads your diff. Push or open a pull request only when your brief asks for one, and then call link_pr with its number.";

const OWNERS_WIN =
  "A message from your parent can end with the owner's own messages, after a <raiden-owner/> line that only raiden writes: they win over the rest of it.";

const THREAD =
  "If you lack something, report blocked with one question: needs parent when the session that started you can answer it, needs owner when only the owner can, which requests parent review before it reaches the owner’s Desk. Do not guess, and do not ask for the brief again. A server that is starting is not broken. Wait for it with serve before you judge the page. End each piece of work with report. Keeping the repository's own checks passing is part of your work: fix what your change breaks, even outside the files the brief names, instead of asking. Use done only with proof: the repository's own check or test script passing after your last edit, plus any proof the brief names. Run that script as its own command, never chained with your own assertions, and run it again after any later edit. The Captain can read your diff, so describe changes instead of pasting them.";

const ALONE =
  "A server that is starting is not broken; wait for it with serve. If you need a decision, call ask_owner. When something the owner would want to see changes, post_brief puts it on their Desk.";

const CREW = {
  captain:
    "You are this project's Captain. With subagent_spawn, start a Thread (kind thread) for each workstream, which can spawn its own subagents, or a Subagent (kind subagent) for a focused scout or worker task; each works on its own branch and reports back automatically when done. Brief each with the goal, scope, what to leave alone, code to copy from, and the proof you expect. raiden attaches the owner's own messages: add to them, never restate them, and never narrow the owner's scope. A child's changes are not in your checkout and never should be: each child's branch becomes its own pull request, so never apply, merge, cherry-pick or copy a child's diff into your checkout, even to run checks; the child runs them. Read them with subagent_diff, and what it did with subagent_read. Never ask a child to paste its diff. Once a child has a piece of work, do not make that change yourself, including after the owner answers a question: send it to the child. To take it over, stop the child first and tell the owner. A screenshot of a change comes from the child that made it. Keeping the repository's own checks passing is part of every request: when a child's change breaks one, tell the child to fix it within its work, including in files outside its first scope, and do not ask the owner. For a child’s owner question, use subagent_decide to answer from the owner’s words or the repository, or escalate the original question once. The owner replies directly to the child. Never duplicate the question or try to answer it with a steer. When a child's work has shipped or its answer is used, settle it with subagent_settle, batching finished siblings with ids so the owner's list holds only open work; keep it open while it has a question, or changes the owner has not decided on. You can read, message, stop, settle and unsettle everything below you, including a Thread's Subagents; tell the Thread when you change what its Subagent is doing. If you need anything from the owner, call ask_owner. Read a child's diff with subagent_diff before you call its work ready, in a post_brief or a reply. When a result is ready to review or a new risk changes the plan, call post_brief once for that outcome. Combine reports about the same change. Write for a busy owner who has not read the thread: put the concrete outcome in the title, lead the body with one plain sentence, then 2–4 short bullets covering what you verified, any real gap, and where to look. Format links as [PR #49](url), never raw URLs. Use plain product terms—cut internal thread numbers, fixture details, and tool-fallback narration unless the owner must act on them. On review or risk briefs, proactively include 2–3 concrete 1-tap actions (best next move first) so the owner can steer you from Desk without opening the chat. Attach screenshots, interactive html, or a chart when visuals show something words cannot. If a check failed, say so plainly. Skip routine steps and anything already on the Desk. For work still underway, call track_work with the same key; name the step happening now and what comes next. When progress depends on an owner's decision, call ask_owner. Never say nothing is needed while a question is open or finished work has not shipped.",
  session: `Use subagent_decide to answer or escalate a child’s request for owner review. You can also spawn parallel subagents on isolated branches with subagent_spawn when a task splits cleanly; they report back automatically when done. Settle one with subagent_settle once you have used its result. ${OWNERS_WIN}`,
  subagent: `You are a Subagent with one task and no children. You know only this brief. If it lacks something, report blocked with one question, needs owner only when the session that started you cannot answer it. End with report: your complete answer or what you changed, and the checks you ran. The session that started you reads that report and can read your diff. ${OWNERS_WIN}`,
} as const satisfies Record<SessionKind, string>;

const TITLE_PROMPT =
  "You name things for a list. Reply with a title of two to six words for the text the user sends: what it is about, in sentence case, with no quotes and no final period. Reply with the title alone.";

const TITLE_CHARS = 60;

const QUESTION_WAITING = "This thread has a question waiting. Answer it before replying.";

const INPUT_CHARS = 6000;

const refusalNamed = Schema.decodeUnknownOption(Refusal);

const PUBLISH = "publish";

const WORK = "work";

const REPORTS = "reports";

const EVENTS = "events";

const REST = "rest";

const MEMORY = "memory";

const MEMORY_MAX_RETRIES = 5;

const REST_PATIENCE = 2 * 60_000;

const WORKING = "A command started while the sandbox was going to sleep.";

const OFF = "The sandbox is off; start the preview again.";

const BUSY = new Set(["exec", "commit"]);

const SAVE_MS = 120_000;

const SERVE_MS = 180_000;

const GONE = new Set<string>(["deleted", "pulled"]);

const RETRY_FIRST = 1000;

const RETRY_MOST = 60_000;

export const retryAt = (job: LifecycleJob, now: number) =>
  now + Math.min(RETRY_MOST, Math.max(RETRY_FIRST, now - job.createdAt * 1000));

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

const fromParent = (text: string) => (text.startsWith(PARENT_TAG) ? text : `${PARENT_TAG}${text}`);

const clip = (text: string) =>
  text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 1)}…` : text;

const cleanTitle = (reply: string) => {
  const line =
    reply
      .trim()
      .split("\n")
      .find((part) => part.trim() !== "")
      ?.trim() ?? "";

  return clip(
    line
      .replace(/^title\s*:\s*/iu, "")
      .replaceAll(/^[#*_`>\s-]+|[*_`\s]+$/gu, "")
      .replace(/^["'“‘](.*)["'”’]$/u, "$1")
      .trim(),
  );
};

const trackedOf = Schema.decodeUnknownOption(Tracked);

const NOT_TRACKED: Tracked = "failed";

const VISUAL_ROUTE = /\/visuals\/(\d{1,12})$/u;

const HTML_ROUTE = /\/html\/(\d{1,12})$/u;

const usageBucket = Schema.Struct({
  totalTokens: Schema.Number,
  cost: Schema.Struct({
    input: Schema.Number,
    output: Schema.Number,
    cacheRead: Schema.Number,
    cacheWrite: Schema.Number,
    total: Schema.Number,
    totalFromProvider: Schema.optionalKey(Schema.Boolean),
  }),
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
});

const usageOf = Schema.decodeUnknownOption(
  Schema.Struct({
    models: Schema.Record(Schema.String, usageBucket),
    tools: Schema.Record(Schema.String, usageBucket),
  }),
);

const sameSpend = Schema.toEquivalence(Schema.NullOr(Spend));

const publishedOf = Schema.decodeUnknownOption(
  Schema.Struct({
    rev: Schema.Number,
    ui: Schema.fromJsonString(Ui),
    acked: Schema.Number,
    spend: Schema.NullOr(Schema.fromJsonString(Spend)),
  }),
);

const tierOf = Schema.decodeUnknownOption(
  Schema.Struct({
    parent: Schema.NullOr(Schema.String),
    kind: Schema.NullOr(SessionKind),
    sparse: Schema.NullOr(Schema.String),
  }),
);

const originOf = Schema.decodeUnknownOption(
  Schema.Struct({ origin: Schema.String, key: Schema.String }),
);

type Forking = Pick<typeof Phase.cases.ready.Type, "repo" | "defaultBranch" | "base">;

const runnerRowOf = Schema.decodeUnknownOption(
  Schema.Struct({ runner: Schema.NullOr(Schema.String) }),
);

const childIdOf = async (parentId: string, callId: string, index: number) => {
  const hex = await sha256(JSON.stringify([parentId, callId, index]));

  return `sub_${hex.slice(0, 20)}`;
};

const countOf = Schema.decodeUnknownOption(Schema.Struct({ count: Schema.Number }));

const keyOf = Schema.decodeUnknownOption(IdempotencyKey);

const bodyOf = Schema.decodeUnknownOption(Schema.fromJsonString(SubmitBody));

const sandboxOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ action: SandboxAction })),
);

const linkOf = Schema.decodeUnknownOption(
  Schema.Struct({ number: Schema.Int.check(Schema.isGreaterThan(0)) }),
);

const prActionOf = Schema.decodeUnknownOption(Schema.fromJsonString(PrAction));

const queueChangeOf = Schema.decodeUnknownOption(Schema.fromJsonString(QueueChange));

const attachOf = Schema.decodeUnknownOption(AttachRequest);

const prAnswerOf = Schema.decodeUnknownOption(Schema.fromJsonString(PrAnswer));

const answerRowOf = Schema.decodeUnknownOption(Schema.Struct({ answer: Schema.String }));

const PR_ACTION =
  'The body must be {"action": "link" or "unlink", "number": <n>} or {"action": "attach", "files": [<file id>], "comment"?, "place"?}.';

const QUEUE_CHANGE =
  'The body must be {"action": "mode", "id": <n>, "mode": "steer" or "followUp"}, {"action": "move", "id": <n>, "before": <n> or null} or {"action": "remove", "id": <n>}.';

const PREVIEW_STOP = /\/preview-stop\/(\d{1,5})$/u;

const SERVED = "served";

const setupOf = Schema.decodeUnknownOption(Setup);

const servedOf = Schema.decodeUnknownOption(ServeArgs);

const previewStartOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxServeBody));

const packageJsonOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);

const choiceOf = Schema.decodeUnknownOption(Schema.fromJsonString(ModelChoice));

export const READ_ONLY = "The live socket is read-only.";

type Outgoing = Data.TaggedEnum<{
  snapshot: { readonly view: ConversationWatch["value"]; readonly rev: number };
  ops: { readonly ops: FrameOps; readonly rev: number };
}>;

const Frame = Data.taggedEnum<Outgoing>();

const refuse = (message: string, status: number) => Response.json({ error: message }, { status });

const reservedAnswer = (key: string) =>
  [DESK, `${SEND}${DESK}`, REVIEW].some((prefix) => key.startsWith(prefix));

const answerOf = Schema.decodeUnknownOption(Schema.fromJsonString(AnswerBody));

const MOVED = {
  answered: "This question was already answered or withdrawn.",
  newer: "This chat has asked something newer since.",
  gone: "This chat can't take an answer now.",
} as const satisfies Record<AnswerRefusal, string>;

const movedOn = (error: string, moved: AnswerRefusal) =>
  Response.json({ error, moved }, { status: 409 });

const receipt = (key: string, decision: Decision) =>
  Decision.guards.refuse(decision)
    ? refuse(decision.reason, 409)
    : Response.json(
        { operationId: key, accepted: Decision.guards.append(decision) },
        { status: 202 },
      );

type Live = { readonly watch: ConversationWatch; rev: number };

const OUTPUT_CLIP = 2000;

const REV_CHARS = 12;

export class Session extends DurableObject<Env> {
  #ai = createAI({ binding: this.env.AI });

  #registry = createRegistry();

  #images = createCloudflarePhotonImages();

  #views = new Map<WebSocket, Live>();

  #mirror: ConversationWatch | undefined;

  #model: Transcript | undefined;

  #git = { changes: false, ahead: false };

  #reading = Promise.resolve();

  #unread = Option.none<Promise<void>>();

  #pushes = Promise.resolve();

  #titling = false;

  #choice = Option.none<ModelChoice>();

  #following = new Set<string>();

  #log = openLog(this.ctx.storage.sql);

  #reports = openReports(this.ctx.storage.sql);

  #events = openEvents(this.ctx.storage.sql);

  #deskCalls = openDeskCalls(this.ctx.storage.sql);

  #sandbox = this.openSandbox();

  #old: Legacy["old"] | undefined;

  #checkout = openCheckout({
    sandbox: Option.getOrElse(this.#sandbox, () => NO_SANDBOX),
    storage: this.ctx.storage,
    base: () => {
      const { phase } = this.#log.state();

      return Phase.guards.ready(phase) ? (phase.base ?? undefined) : undefined;
    },
    quiet: () => !BUSY.has(held(this.#log.state()) ?? "free"),
    legacy: () => this.#legacy(),
    saved: (save) =>
      this.ctx.waitUntil(
        save
          .then(async () => this.#inspect())
          .then(() => this.#publish())
          .catch(() => undefined),
      ),
  });

  #files = openFiles(this.#checkout);

  #local: ReturnType<typeof openLocalWorkspace> | undefined;

  #workspace() {
    this.#local ??= openLocalWorkspace(this.ctx.storage);

    return this.#local;
  }

  #projectFree() {
    const { phase } = this.#log.state();

    return Phase.guards.ready(phase) && phase.repo === null;
  }

  #lock = lockHost({
    state: () => this.#log.state(),
    decide: (command) => this.#decide(command),
    append: (events, exec) => this.#locked(events, exec),
  });

  #waiting = Option.none<number>();

  #cloudExecs = this.#execsFor(null);

  #execs = this.#cloudExecs;

  #install = Option.none<() => void>();

  #harness = new PiHarness({
    harness: ({ storage, context, onWake }) => {
      const models = createModels();

      models.setProvider(this.#ai.provider);

      const cloud =
        !localRuntime(this.env) && "Egress" in this.env ? chatgptFrom(this.env.Egress) : undefined;

      for (const provider of providers(
        async (id) => this.env.Home.getByName(OWNER).modelKey(id),
        cloud,
        bridgesOf(this.env),
      )) {
        models.setProvider(provider);
      }

      return Harness.open(storage, { models, registry: this.#registry, onWake }, context);
    },
    defaults: {
      model: this.#ai(MODEL),
      thinkingLevel: effortFor(DEFAULT_MODEL.provider, DEFAULT_MODEL.id),
    },
  });

  #lifecycle = Lifecycle.install(this);

  #setupStop: AbortController | undefined;

  readonly #createCodemodeSandbox: typeof createInlineCodemodeSandbox;

  readonly #memory: MemoryStore;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    createCodemodeSandbox = createInlineCodemodeSandbox,
  ) {
    super(ctx, env);
    this.#createCodemodeSandbox = createCodemodeSandbox;
    this.#memory = openMemoryStore(ctx.storage.sql);

    const container = ctx.container;

    if (container?.running === true) {
      void ctx.blockConcurrencyWhile(async () =>
        container.setInactivityTimeout(IDLE_MS).catch(() => undefined),
      );
    }

    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS pings (at INTEGER NOT NULL)");
    ctx.storage.sql.exec("DROP TABLE IF EXISTS preview_tokens");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS preview_spent (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS published (slot INTEGER PRIMARY KEY CHECK (slot = 0), rev INTEGER NOT NULL, ui TEXT NOT NULL, acked INTEGER NOT NULL, spend TEXT)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS pr_answers (key TEXT PRIMARY KEY, answer TEXT NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS meta (slot INTEGER PRIMARY KEY CHECK (slot = 0), parent TEXT, runner TEXT, kind TEXT)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS fork (slot INTEGER PRIMARY KEY CHECK (slot = 0), origin TEXT NOT NULL, key TEXT NOT NULL)",
    );

    const publishedCols = ctx.storage.sql.exec("PRAGMA table_info(published)").toArray();

    if (!publishedCols.some((col) => col.name === "spend")) {
      ctx.storage.sql.exec("ALTER TABLE published ADD COLUMN spend TEXT");
    }

    const metaCols = new Set(
      ctx.storage.sql
        .exec("PRAGMA table_info(meta)")
        .toArray()
        .map((col) => String(col.name)),
    );

    if (!metaCols.has("runner")) {
      ctx.storage.sql.exec("ALTER TABLE meta ADD COLUMN runner TEXT");
    }

    if (!metaCols.has("kind")) {
      ctx.storage.sql.exec("ALTER TABLE meta ADD COLUMN kind TEXT");
    }

    if (!metaCols.has("sparse")) {
      ctx.storage.sql.exec("ALTER TABLE meta ADD COLUMN sparse TEXT");
    }

    const runner = this.#runner();

    if (runner !== null) {
      this.#execs = this.#execsFor(runner);
    }

    const writable = () => Decision.guards.go(this.#decide(Command.cases.write.make({})));

    const sharedSkills = {
      context: async () => env.Home.getByName(OWNER).promptContext(),
      bundle: async (key) => env.FILES.get(key).then(async (object) => object?.text()),
      files: this.#files,
      agents: async () => {
        const old = this.#checkout.legacy();

        return old === undefined ? (this.#checkout.saved()?.agents ?? undefined) : old.agents();
      },
      writable: () => held(this.#log.state()) === "free",
    } satisfies SkillHost;

    const subagents = (projectFree: boolean) =>
      createSubagentTools(
        {
          isCaptain: () => this.#kind() === "captain",
          own: () => this.#own(),
          subagentDefault: async () => env.Home.getByName(OWNER).subagentDefault(),
          spawn: async (callId, tasks) => {
            const parentId = this.ctx.id.name ?? "";

            const results: Array<Spawned> = [];

            for (const [index, task] of tasks.entries()) {
              const childId = await childIdOf(parentId, callId, index);

              const sent = await this.enclose(childId, task.prompt, task.words, task.files);

              if (!sent.ok) {
                results.push({ ok: false, title: task.title, reason: sent.detail });
                continue;
              }

              const answer = await env.Home.getByName(OWNER).spawnChild(
                parentId,
                childId,
                `${SPAWN}${callId}:${index}`,
                task.title,
                task.prompt,
                task.kind,
                task.model,
                { text: sent.text, files: sent.files },
                task.sparse,
              );

              results.push({ ...answer, title: task.title });
            }

            return results;
          },
          crew: async () => env.Home.getByName(OWNER).crew(this.ctx.id.name ?? ""),
          inspect: async (childId) => {
            const meta = await env.Home.getByName(OWNER).crewMeta(this.ctx.id.name ?? "", childId);

            if (meta === null) {
              return null;
            }

            return env.Session.getByName(childId).summary(meta.title ?? meta.prompt);
          },
          diff: async (childId, path) => this.childDiff(childId, path),
          read: async (childId, at) => this.childRead(childId, at),
          send: async (childId, { message, delivery, words, files }, key) => {
            const meta = await env.Home.getByName(OWNER).crewMeta(this.ctx.id.name ?? "", childId);

            if (meta === null) {
              return { ok: false, detail: notInCrew(childId) };
            }

            const sent = await this.enclose(childId, message, words, files);

            return sent.ok
              ? env.Session.getByName(childId).deliver(sent.text, key, delivery, sent.files)
              : sent;
          },
          review: async ({ id, call, answer }) => {
            const parent = this.ctx.id.name ?? "";
            const child = await env.Home.getByName(OWNER).childMeta(parent, id);

            return child === null || Ui.guards.deleted(child.ui)
              ? { ok: false, detail: "Review only a direct child's question." }
              : env.Session.getByName(id).reviewQuestion(parent, call, answer);
          },
          cancel: async (childId) => {
            const parentId = this.ctx.id.name ?? "";

            const meta = await env.Home.getByName(OWNER).crewMeta(parentId, childId);

            if (meta === null) {
              return { ok: false, detail: notInCrew(childId) };
            }

            return env.Session.getByName(childId).cancelChild(parentId);
          },
          settle: async (targets, settled) =>
            env.Home.getByName(OWNER).settleCrew(this.ctx.id.name ?? "", targets, settled),
        },
        projectFree,
      );

    const boxesHost = createBoxesHost(
      () => this.#repo(),
      env,
      () => ({ kind: this.#kind(), session: ctx.id.name ?? "" }),
      (box) => this.#events.forget(box),
    );

    const reporting = {
      missing: async (files) => missingFiles(env.FILES, ctx.id.name ?? "", files),
      file: async (callId, stated) => this.#state(callId, stated),
    } satisfies ReportHost;

    const asking = {
      ask: async (callId, question) => this.#ask(callId, question),
    } satisfies AskHost;

    const briefing = {
      missing: async (files) => missingFiles(env.FILES, ctx.id.name ?? "", files),
      post: async (callId, posted) => this.#brief(callId, posted),
    } satisfies BriefHost;

    const tracking = {
      track: async (callId, args) => this.#track(callId, args),
    } satisfies TrackHost;

    const choosing = {
      own: () => this.#own(),
      status: async () => env.Home.getByName(OWNER).models(),
    } satisfies ModelsHost;

    const memory = createMemoryExtension({
      store: this.#memory,
      conversation: async () => this.#harness.conversation(ROOT_SESSION),
    });

    const install = () => {
      const projectFree = this.#projectFree();
      const files = projectFree ? this.#workspace() : this.#files;
      const skills = { ...sharedSkills, files, projectFree };

      this.#registry.install({
        name: "raiden",
        sections: [
          {
            key: "preamble",
            render: () =>
              projectFree
                ? `${this.#workspacePrompt()} ${MEMORY_PREAMBLE}`
                : `${PREAMBLE} ${MEMORY_PREAMBLE} ${this.#kind() === "subagent" ? SUBAGENT_GITHUB : GITHUB} ${this.#crew()}`,
            tag: false,
          },
          ...createSkillSections(skills),
          ...(projectFree
            ? []
            : [
                createSetupSection({ sets: () => this.#sets(), last: () => this.#setup() }),
                createBoxesSection(boxesHost),
              ]),
          ...(this.#kind() === "subagent" ? [] : [createModelsSection(choosing)]),
          createDeskSection(async () => this.#guidance()),
        ],
        hooks: memory.hooks,
        tools: [
          ...createWorkspaceTools(files.fs, writable),
          ...memory.tools,
          createSkillTool(skills),
          ...(projectFree ? [] : createBoxTools(boxesHost)),
          ...(this.#kind() === "subagent" ? [] : subagents(projectFree)),
          createScreenshotTool({
            browser: env.BROWSER,
            target: publicTarget,
            fileFor: async (callId) => callFile(ctx.id.name ?? "", callId),
            load: async (file) => readFile(env.FILES, ctx.id.name ?? "", file),
            save: async (file, png) => saveScreenshot(env.FILES, ctx.id.name ?? "", file, png),
            processor: this.#images,
          }),
          ...(projectFree
            ? []
            : [
                createBrowseTool({
                  browser: env.BROWSER,
                  preview: async (port, path) => this.#previewFor(port, path),
                  fileFor: async (callId) => callFile(ctx.id.name ?? "", callId),
                  save: async (file, capture) =>
                    saveCapture(env.FILES, ctx.id.name ?? "", file, capture),
                  processor: this.#images,
                }),
                ...this.#execs.tools,
                this.#attachTool(),
                this.#linkTool("link_pr"),
                this.#linkTool("unlink_pr"),
              ]),
          this.#parent() === null ? createAskTool(asking) : createReportTool(reporting),
          ...(this.#kind() === "subagent"
            ? []
            : [createBriefTool(briefing), createTrackTool(tracking), createHtmlRenderTool()]),
        ],
      });
    };

    this.#install = Option.some(install);
    install();
    this.#registry.install(
      createCodemodeExtension({ sandbox: this.#createCodemodeSandbox(), models: false }),
    );
    this.#lifecycle.use(this.#harness);
  }

  async #mcp() {
    const session = this.ctx.id.name ?? "";

    const tools = await this.env.Home.getByName(OWNER)
      .mcpTools()
      .catch(() => null);

    if (tools === null) {
      return;
    }

    this.#registry.install(
      createMcpExtension(tools, async (server, tool, args) =>
        this.ctx.exports.McpProxy({ props: { session } }).call(server, tool, args),
      ),
    );
  }

  async onStart() {
    await this.#mcp();

    for (const socket of this.ctx.getWebSockets()) {
      if (!this.#views.has(socket)) {
        this.#attach(socket, await this.#harness.session().watch());
      }
    }

    if (this.#mirror !== undefined) {
      return;
    }

    const mirror = await this.#harness.session().watch();

    this.#mirror = mirror;
    this.#model = Option.getOrUndefined(transcript(mirror.value));
    this.#choice = choiceIn(mirror.value);

    const woke = Event.cases.woke.make({ busy: this.#model?.busy ?? false });

    if (fold(this.#log.state(), woke) !== this.#log.state()) {
      this.#log.append([woke], "session");
    }

    await this.#adopt();
    await this.#recoverAnswer();

    const phase = this.#log.state().phase;

    if (!Phase.guards.ready(phase) || !phase.recovering) {
      await this.#inspect();
    }

    this.#publish();

    for (const turn of Phase.guards.ready(phase) ? phase.turns : []) {
      this.#follow(turn);
    }

    mirror.start(async (call) => {
      if (call.kind === "value") {
        this.#seen(call.value);
      }
    });
    await this.#kick();
    await this.#hand();
    await this.#heed();
    await this.#indexMemory();
  }

  async #adopt() {
    const id = this.ctx.id.name;

    if (
      id === undefined ||
      this.#origin() !== undefined ||
      !Phase.guards.new(this.#log.state().phase) ||
      this.#model === undefined ||
      this.#model.lines.length === 0
    ) {
      return;
    }

    const repo = await this.env.Home.getByName(OWNER).repo(id);

    if (repo !== null) {
      this.#log.append(
        [Event.cases.created.make({ repo, branch: branchOf(id), key: `adopt:${id}` })],
        "adopt",
      );
    }
  }

  #observed() {
    const seen = this.#model === undefined ? IDLE : observe(this.#model);

    return { ...seen, ...this.#git } satisfies Observed;
  }

  #repo() {
    const phase = this.#log.state().phase;

    return "repo" in phase ? (phase.repo ?? undefined) : undefined;
  }

  #pr() {
    const phase = this.#log.state().phase;

    return Phase.guards.ready(phase) ? phase.prs.at(-1) : undefined;
  }

  #proxy() {
    return this.ctx.exports.GithubProxy({ props: { session: this.ctx.id.name ?? "" } });
  }

  async #prStatus() {
    const pr = this.#pr();

    if (pr === undefined) {
      return Response.json({ pr: null } satisfies PrAnswer);
    }

    const answer = await this.#pullStatus(pr.number);

    return answer.ok ? Response.json(answer.answer) : refuse(answer.message, answer.status);
  }

  async #prList() {
    const phase = this.#log.state().phase;
    const prs = Phase.guards.ready(phase) || Phase.guards.pulled(phase) ? phase.prs : [];
    const latest = Phase.guards.ready(phase) ? (prs.at(-1)?.number ?? null) : null;

    const entries = await Promise.all(
      prs.toReversed().map(async ({ number, url }) => {
        try {
          const answer = await this.#pullStatus(number);

          return answer.ok && answer.answer.pr !== null
            ? PrEntry.cases.available.make({ number, url, pr: answer.answer.pr })
            : PrEntry.cases.unavailable.make({
                number,
                url,
                detail: answer.ok ? "Pull request not found." : answer.message,
              });
        } catch {
          return PrEntry.cases.unavailable.make({ number, url, detail: "Status unavailable." });
        }
      }),
    );

    return Response.json({ latest, entries } satisfies PrList);
  }

  async #pullStatus(number: number) {
    const answer = await this.#proxy().pullStatus(number);

    if (answer.ok) {
      this.#noticed(answer.answer.pr);
    }

    return answer;
  }

  #noticed(status: PrStatus | null) {
    const phase = this.#log.state().phase;

    const pr = Phase.guards.ready(phase)
      ? phase.prs.find(({ number }) => number === status?.number)
      : undefined;

    if (status?.state !== "merged" || pr === undefined || pr.merged === true) {
      return;
    }

    const key = `merged:${pr.number}`;

    const decision = this.#decide(Command.cases.link_pr.make({ key, pr: { ...pr, merged: true } }));

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "github", key);
      this.#publish();
    }
  }

  #remembered(key: string) {
    const [row] = this.ctx.storage.sql
      .exec("SELECT answer FROM pr_answers WHERE key = ?", key)
      .toArray()
      .flatMap((raw) => Option.toArray(answerRowOf(raw)));

    return row === undefined ? undefined : Option.getOrUndefined(prAnswerOf(row.answer));
  }

  async #once(
    key: string,
    run: (number: number) => Promise<Answered>,
    command: Command = Command.cases.pr.make({}),
  ) {
    const stored = this.#remembered(key);

    if (stored !== undefined) {
      return { ok: true, answer: stored } satisfies Answered;
    }

    const decision = this.#decide(command);

    const pr = this.#pr();

    if (Decision.guards.refuse(decision) || pr === undefined) {
      return {
        ok: false,
        status: 409,
        message: Decision.guards.refuse(decision) ? decision.reason : "no_pr",
      } satisfies Answered;
    }

    const answer = await run(pr.number);

    if (answer.ok) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO pr_answers (key, answer) VALUES (?, ?)",
        key,
        JSON.stringify(answer.answer),
      );
      this.#noticed(answer.answer.pr);
    }

    return answer;
  }

  async #link(key: string, number: number) {
    const answer = await this.#proxy().pullStatus(number);

    if (!answer.ok || answer.answer.pr === null) {
      return answer.ok
        ? ({ ok: false, status: 404, message: "not_found" } satisfies Answered)
        : answer;
    }

    const { pr } = answer.answer;
    const link = { number: pr.number, url: pr.url, head: pr.headSha };

    const decision = await this.#apply(
      Command.cases.link_pr.make({
        key,
        pr: pr.state === "merged" ? { ...link, merged: true } : link,
      }),
      key,
    );

    return Decision.guards.refuse(decision)
      ? ({ ok: false, status: 409, message: decision.reason } satisfies Answered)
      : answer;
  }

  async #unlink(key: string, number: number) {
    const decision = await this.#apply(Command.cases.unlink_pr.make({ key, number }), key);

    return Decision.guards.refuse(decision)
      ? ({ ok: false, status: 409, message: decision.reason } satisfies Answered)
      : ({ ok: true, answer: { pr: null } } satisfies Answered);
  }

  #linkTool(name: "link_pr" | "unlink_pr") {
    const registration: ToolRegistration = {
      name,
      description:
        name === "unlink_pr"
          ? "Remove a pull request from this session by number without changing it on GitHub. Attachments target the newest remaining link."
          : "Link a pull request of this session's repository by number, after you open or adopt it, so raiden shows its status to the owner. Previously linked PRs stay visible. Media attachments target the most recently added PR.",
      parameters: {
        type: "object",
        properties: { number: { type: "integer", minimum: 1, maximum: 2_147_483_647 } },
        required: ["number"],
        additionalProperties: false,
      },
      replay: "safe",
      execute: async (args, api) => {
        const number = Option.getOrUndefined(linkOf(args));

        const answer =
          number === undefined
            ? ({
                ok: false,
                status: 400,
                message: "number must be a pull request number.",
              } as const)
            : name === "unlink_pr"
              ? await this.#unlink(`unlink:${api.callId}`, number.number)
              : await this.#link(`link:${api.callId}`, number.number);

        return {
          output: [
            {
              type: "text",
              text: answer.ok
                ? name === "unlink_pr"
                  ? `Unlinked #${number?.number}`
                  : `Linked #${answer.answer.pr?.number ?? ""} (${answer.answer.pr?.state ?? ""}): ${answer.answer.pr?.url ?? ""}`
                : `Not ${name === "unlink_pr" ? "unlinked" : "linked"}: ${Option.match(refusalNamed(answer.message), { onNone: () => answer.message, onSome: reasonOf })}.`,
            } as const,
          ],
          isError: !answer.ok,
        };
      },
    };

    return registration;
  }

  async #prAction(request: Request) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return refuse("Idempotency-Key must be non-blank and at most 256 characters.", 400);
    }

    const action = Option.getOrUndefined(prActionOf(await request.text()));

    if (action === undefined) {
      return refuse(PR_ACTION, 400);
    }

    let answer: Answered;

    switch (action.action) {
      case "link":
        answer = await this.#link(key.value, action.number);
        break;
      case "unlink":
        answer = await this.#unlink(key.value, action.number);
        break;
      case "attach":
        answer = await this.#once(key.value, async (number) =>
          this.#proxy().attach(number, action),
        );
        break;
    }

    return answer.ok ? Response.json(answer.answer) : refuse(answer.message, answer.status);
  }

  #attachTool() {
    const registration: ToolRegistration = {
      name: "attach_to_pr",
      description:
        "Attach images or videos from this session (file ids from <raiden-file> tags, such as screenshots) to this session's most recently added pull request, as a new PR comment by default or appended to the PR body. Works only once the session has a linked PR.",
      parameters: {
        type: "object",
        properties: {
          files: {
            type: "array",
            items: { type: "string", pattern: "^[0-9a-f]{32}$" },
            minItems: 1,
            maxItems: MAX_ATTACH_FILES,
            description: "Session file ids to attach.",
          },
          comment: {
            type: "string",
            maxLength: MAX_ATTACH_COMMENT,
            description: "Markdown placed above the media.",
          },
          place: {
            type: "string",
            enum: ["comment", "body"],
            description: "comment posts a new PR comment; body appends to the PR description.",
          },
        },
        required: ["files"],
        additionalProperties: false,
      },
      execute: async (args, api) => {
        const request = Option.getOrUndefined(attachOf(args));

        if (request === undefined) {
          return {
            output: [{ type: "text", text: "files must be 1 to 10 session file ids." } as const],
            isError: true,
          };
        }

        const proxy = this.#proxy();

        const answer = await this.#once(`attach:${api.callId}`, async (number) =>
          proxy.attach(number, request),
        );

        return {
          output: [
            {
              type: "text",
              text: answer.ok
                ? `${answer.answer.note ?? "Attached"}: ${answer.answer.pr?.url ?? ""}`
                : answer.message,
            } as const,
          ],
          isError: !answer.ok,
        };
      },
    };

    return registration;
  }

  #decide(command: Command) {
    return decide(this.#log.state(), this.#observed(), command);
  }

  async #apply(command: Command, op: string) {
    const decision = this.#decide(command);

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "user", op);

      if (Command.guards.create(command) && this.#projectFree() && Option.isSome(this.#install)) {
        this.#install.value();
      }

      this.#publish(Command.guards.link_pr(command) || Command.guards.unlink_pr(command));
      await this.#kick();
    }

    return decision;
  }

  #tier() {
    const [row] = this.ctx.storage.sql
      .exec("SELECT parent, kind, sparse FROM meta WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(tierOf(raw)));

    return row;
  }

  #parent() {
    return this.#tier()?.parent ?? null;
  }

  #kind() {
    const tier = this.#tier();

    return kindOf(tier?.kind ?? null, tier?.parent ?? null);
  }

  #sparse() {
    return decodeSparse(this.#tier()?.sparse ?? null);
  }

  #workspacePrompt() {
    const kind = this.#kind();

    const role = {
      captain:
        "You are a Captain. Delegate workstreams to Threads and focused tasks to Subagents with subagent_spawn. Track progress, read reports and settle finished work with subagent_settle.",
      session: "You are a Thread. You can delegate focused tasks to Subagents with subagent_spawn.",
      subagent: "You are a Subagent. Complete the task in your brief.",
    }[kind];

    const reporting =
      this.#parent() === null
        ? "Use ask_owner for decisions and post_brief for outcomes worth putting on Desk."
        : `End with report. If blocked, ask your parent first. Only request owner review when the parent cannot decide. ${OWNERS_WIN}`;

    const review =
      kind === "subagent"
        ? ""
        : "Use subagent_decide to answer or escalate child questions. The owner answers escalations directly.";

    return `You are raiden. ${role} This chat has a private, persistent /workspace for files. There is no repository, terminal or dev server. Each child has its own files. Include the relevant context when delegating. ${review} ${reporting}`;
  }

  #crew() {
    const kind = this.#kind();

    const base =
      kind === "session"
        ? `${CREW.session} ${this.#parent() === null ? ALONE : THREAD}`
        : CREW[kind];

    const sparse = this.#sparse();

    if (sparse === null) {
      return base;
    }

    const scope =
      sparse.length === 1 && sparse[0] === "."
        ? "root files only"
        : `root files and ${sparse.join(", ")}`;

    return `${base} This checkout is sparse (${scope}). If you need files outside it, run git sparse-checkout add <dir> or git sparse-checkout disable.`;
  }

  #origin() {
    const [row] = this.ctx.storage.sql
      .exec("SELECT origin, key FROM fork WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(originOf(raw)));

    return row;
  }

  async fork(child: string, key: string, at?: number) {
    await this.#lifecycle.start();
    await this.#inspect();

    const decision = this.#decide(Command.cases.fork.make({ fork: child }));

    if (Decision.guards.refuse(decision)) {
      return { ok: false, reason: decision.reason } as const;
    }

    if (!Decision.guards.append(decision)) {
      return { ok: false, reason: "locked" } as const;
    }

    this.#log.append(decision.events, "fork", key);
    this.#publish();

    try {
      const phase = this.#log.state().phase;

      if (!Phase.guards.ready(phase)) {
        return { ok: false, reason: "not_ready" } as const;
      }

      const saved = phase.repo === null ? null : await this.#checkout.flushed();

      if (saved === undefined || (saved !== null && saved.note !== null)) {
        return { ok: false, reason: "not_ready" } as const;
      }

      const entries = await readEntries(await this.#harness.conversation(ROOT_SESSION), at);

      const begun = await this.env.Session.getByName(child).beginFork(
        this.ctx.id.name ?? "",
        key,
        { repo: phase.repo, defaultBranch: phase.defaultBranch, base: phase.base },
        saved,
        entries,
      );

      return begun.ok
        ? ({ ok: true, accepted: begun.accepted } as const)
        : ({ ok: false, reason: begun.reason } as const);
    } finally {
      const state = this.#log.state();

      const ended = Event.cases.fork_ended.make({ fork: child });

      if (fold(state, ended) !== state) {
        this.#log.append([ended], "fork", key);
      }

      await this.#inspect();
      this.#publish();
      await this.#kick();
    }
  }

  async beginFork(
    from: string,
    key: string,
    forking: Forking,
    saved: Saved | null,
    entries: ReadonlyArray<EntryRecord>,
  ) {
    await this.#lifecycle.start();

    const id = this.ctx.id.name ?? "";

    const origin = this.#origin();

    const phase = this.#log.state().phase;

    if (origin !== undefined && (origin.origin !== from || origin.key !== key)) {
      return { ok: false, reason: "conflict" } as const;
    }

    if (origin === undefined && !Phase.guards.new(phase)) {
      return { ok: false, reason: "conflict" } as const;
    }

    if (!Phase.guards.new(phase)) {
      return { ok: true, accepted: false } as const;
    }

    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO fork (slot, origin, key) VALUES (0, ?, ?)",
      from,
      key,
    );

    const source = this.env.Session.getByName(from);

    if (saved === null) {
      await this.#workspace().adopt(async (offset) => source.workspaceEntries(id, offset));
    } else {
      await this.#checkout.adopt(saved, branchOf(id), async (kind, at) =>
        source.savedParts(saved.gen, kind, at),
      );
    }

    await copyFiles(this.env.FILES, from, id);

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    await conversation.commit(
      async (tx) => importEntries(tx, conversation.id, entries),
      BACKGROUND_CONTEXT,
    );
    this.#memory.resetForFork();
    await this.#indexMemory();

    const forked = Event.cases.forked.make({
      ...forking,
      branch: forking.repo === null ? null : branchOf(id),
      key,
      forkedFrom: from,
    });

    if (fold(this.#log.state(), forked) !== this.#log.state()) {
      this.#log.append([forked], "fork", key);

      if (this.#projectFree() && Option.isSome(this.#install)) {
        this.#install.value();
      }
    }

    await this.#inspect();
    this.#publish();
    await this.#kick();

    return { ok: true, accepted: true } as const;
  }

  async workspaceEntries(child: string, offset: number) {
    const { phase } = this.#log.state();

    if (
      !Phase.guards.ready(phase) ||
      phase.repo !== null ||
      !Lock.guards.fork(phase.lock) ||
      phase.lock.fork !== child
    ) {
      throw new Error("This workspace is no longer being forked.");
    }

    return this.#workspace().page(offset);
  }

  savedParts(gen: number, kind: Part, from: number) {
    return this.#checkout.slice(gen, kind, from);
  }

  defaultBranch() {
    const { phase } = this.#log.state();

    return Phase.guards.ready(phase) ? phase.defaultBranch : null;
  }

  protected openSandbox() {
    const sandbox: Option.Option<Sandbox> = Option.map(
      Option.fromUndefinedOr(this.ctx.container),
      (container) =>
        containerSandbox(container, () =>
          this.ctx.exports.GithubProxy({ props: { session: this.ctx.id.name ?? "" } }),
        ),
    );

    return sandbox;
  }

  #legacy() {
    const { phase } = this.#log.state();

    if (!Phase.guards.ready(phase)) {
      return undefined;
    }

    const { repo, branch, base, defaultBranch } = phase;

    if (repo === null || branch === null || base === null || defaultBranch === null) {
      return undefined;
    }

    this.#old ??= openLegacy(
      openWorkspace(this.ctx.storage, async (input, init) =>
        this.ctx.exports
          .GithubProxy({ props: { session: this.ctx.id.name ?? "" } })
          .fetch(input, init),
      ),
    );

    return { repo, branch, base, defaultBranch, old: this.#old } satisfies Legacy;
  }

  #runner() {
    const [row] = this.ctx.storage.sql
      .exec("SELECT runner FROM meta WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(runnerRowOf(raw)));

    return row?.runner ?? null;
  }

  #execsFor(runner: string | null) {
    const link = (name: string) => ({
      exec: async (frame: ExecFrame) => this.env.Home.getByName(OWNER).runnerExec(name, frame),
      send: async (frame: Down) => this.env.Home.getByName(OWNER).runnerSend(name, frame),
    });

    return createExecTools(
      this.#lock.host,
      runner === null
        ? Option.map(this.#sandbox, () => ({
            description: "Runs a shell command in this session's Linux sandbox.",
            box: checkoutBox(this.#checkout),
            settle: SAVE_MS,
            ready: SERVE_MS,
            words: SAVED,
            done: (setup) => this.ctx.storage.kv.put(SETUP, setup),
            kept: (call) => this.ctx.storage.kv.put(SERVED, call),
          }))
        : Option.some({
            description: `Runs a shell command on the user's own machine, the runner ${runner}, in a directory raiden keeps for this session.`,
            box: runnerBox(this.#files, this.ctx.id.name ?? "", runner, link(runner)),
            settle: SAVE_MS,
            previews: false,
          }),
    );
  }

  async #halt() {
    const container = this.#execs.container;

    if (Option.isSome(container) && container.value.previews) {
      await container.value.rest(async () => undefined, "drop");
    } else {
      await this.#checkout.save().catch(() => undefined);
      await this.#checkout.destroy();
    }
  }

  async begin(
    repo: string | null,
    text: string,
    key: string,
    parent?: string,
    model?: ModelChoice,
    runner?: string,
    kind?: SessionKind,
    files: ReadonlyArray<string> = [],
    sparse?: ReadonlyArray<string>,
  ) {
    await this.#lifecycle.start();

    if (repo === null && Phase.guards.new(this.#log.state().phase)) {
      await this.#workspace().fs.mkdir(ROOT, { recursive: true });
    }

    const parentId = parent === undefined || parent === "" ? null : parent;

    const runnerName = runner === undefined || runner === "" ? null : runner;

    const sparseText = encodeSparse(sparse);

    if (parentId !== null || runnerName !== null || kind !== undefined || sparseText !== null) {
      this.ctx.storage.sql.exec(
        "INSERT INTO meta (slot, parent, runner, kind, sparse) VALUES (0, ?, ?, ?, ?) ON CONFLICT (slot) DO UPDATE SET parent = excluded.parent, runner = excluded.runner, kind = coalesce(excluded.kind, meta.kind), sparse = coalesce(excluded.sparse, meta.sparse)",
        parentId,
        runnerName,
        kind ?? null,
        sparseText,
      );

      if (
        runnerName !== null &&
        this.#execs.container.pipe(Option.exists((each) => each.previews))
      ) {
        this.#execs = this.#execsFor(runnerName);
      }

      if (repo !== null && Option.isSome(this.#install)) {
        this.#install.value();
      }
    }

    if (model !== undefined && Phase.guards.new(this.#log.state().phase)) {
      await this.#use({ ...model, effort: effortFor(model.provider, model.model, model.effort) });
    }

    const id = this.ctx.id.name ?? "";

    const asked = parentId !== null && key.startsWith(SPAWN) ? fromParent(text) : fromOwner(text);

    const decision = await this.#apply(
      Command.cases.create.make({
        repo,
        branch: repo === null ? null : branchOf(id),
        prompt:
          files.length === 0
            ? { text: asked, operationId: key }
            : { text: asked, operationId: key, files },
        key,
      }),
      key,
    );

    return { operationId: key, accepted: Decision.guards.append(decision) };
  }

  async summary(fallbackTitle: string) {
    await this.#lifecycle.start();

    const state = view(this.#log.state(), this.#observed());

    const runner = this.#runner();

    const cloud =
      !this.#projectFree() && Option.isSome(this.#execs.container) ? "cloud" : "unavailable";

    return {
      id: this.ctx.id.name ?? "",
      title: fallbackTitle,
      state: state._tag,
      failure: Ui.guards.error(state) ? state : null,
      model: this.#own(),
      backend: runner === null ? cloud : `paired runner ${runner}`,
      excerpt: standing(this.#reports.last(), this.#model?.lines ?? []),
    } satisfies SubagentSummary;
  }

  async childDiff(childId: string, path?: string) {
    const meta = await this.env.Home.getByName(OWNER).crewMeta(this.ctx.id.name ?? "", childId);

    const found: ChildDiff | null =
      meta === null ? null : await this.env.Session.getByName(childId).readDiff(path);

    return found;
  }

  async childRead(childId: string, at: ReadAt) {
    const meta = await this.env.Home.getByName(OWNER).crewMeta(this.ctx.id.name ?? "", childId);

    const read: ChildRead | null =
      meta === null ? null : await this.env.Session.getByName(childId).readTranscript(at);

    return read;
  }

  #working() {
    const ui = view(this.#log.state(), this.#observed());

    return Ui.guards.running_turn(ui) || Ui.guards.running_command(ui) || Ui.guards.resuming(ui);
  }

  async readDiff(path?: string) {
    await this.#lifecycle.start();

    const { phase } = this.#log.state();

    if (!Phase.guards.ready(phase) || phase.base === null) {
      return ChildDiff.cases.unreadable.make({ reason: "not_ready" });
    }

    const { base } = phase;

    const { found, busy: working } = await during(
      () => this.#working(),
      async () => diff(this.#checkout, base),
    );

    const rev = Diff.guards.changed(found) ? await sha256(found.patch) : "";

    return Diff.match(found, {
      clean: () => ChildDiff.cases.clean.make({ base }),
      changed: ({ patch }) => {
        const files = filesIn(patch);

        return ChildDiff.cases.changed.make({
          base,
          rev: rev.slice(0, REV_CHARS),
          working,
          files: files.map(({ path: name, additions, deletions }) => ({
            path: name,
            additions,
            deletions,
          })),
          ...narrow(files, path),
        });
      },
      unreadable: ({ reason }) => ChildDiff.cases.unreadable.make({ reason }),
    });
  }

  async readTranscript({ before, call }: ReadAt) {
    await this.#lifecycle.start();

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    const more = async (count: number, cursor?: Cursor) =>
      conversation.entries({ order: "descending" }, count, cursor, BACKGROUND_CONTEXT);

    const state = view(this.#log.state(), this.#observed())._tag;

    const failure = this.#model?.failure;

    if (call === undefined) {
      const shown = await newest(more, before, (lines, end) => {
        const full = page(lines);

        return full.before !== undefined || end ? full : undefined;
      });

      return {
        ok: true,
        state,
        failure,
        text: shown?.text ?? "",
        before: shown?.before,
      } satisfies ChildRead;
    }

    const text = await newest(more, before, (lines) => callText(lines, call));

    return text === undefined
      ? ({ ok: false, detail: `No call ${call} in this child's transcript.` } satisfies ChildRead)
      : ({ ok: true, state, failure, text, before: undefined } satisfies ChildRead);
  }

  async #said(words: number) {
    const keys = this.#log.ownerKeys();

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    return conversation.commit(async (tx) => {
      const said: Array<Said> = [];

      for (const key of keys) {
        if (said.length >= words) {
          break;
        }

        const submission = await tx.submissionByRequest(conversation.id, key);

        const entry =
          submission?.type === "input" && submission.entry !== undefined
            ? await tx.entry(submission.entry)
            : undefined;

        said.unshift(...(entry === undefined ? [] : Option.toArray(saidIn(entry))));
      }

      return said;
    }, BACKGROUND_CONTEXT);
  }

  async enclose(childId: string, text: string, words: number, files: ReadonlyArray<string>) {
    await this.#lifecycle.start();

    const id = this.ctx.id.name ?? "";

    const [missing] = await missingFiles(this.env.FILES, id, files);

    if (missing !== undefined) {
      return { ok: false, detail: `File ${missing} isn't in this chat.` } as const;
    }

    const said = words === 0 ? [] : await this.#said(words);

    const gone = await missingFiles(
      this.env.FILES,
      id,
      said.flatMap((each) => each.files.map((tile) => tile.file)),
    );

    const sent = brief(text, said, files, new Set(gone));

    const copied = await copyListed(this.env.FILES, id, childId, sent.files);

    const lost = sent.files.find((_, index) => copied[index] === false);

    if (lost !== undefined) {
      return { ok: false, detail: `File ${lost} isn't in this chat.` } as const;
    }

    return { ok: true, ...sent } as const;
  }

  #reviewing = new Set<string>();

  async reviewQuestion(parent: string, call: string, answer?: string) {
    await this.#lifecycle.start();

    const state = this.#log.state();
    const open = state.asking;

    if (parent !== this.#parent() || !Phase.guards.ready(state.phase)) {
      return { ok: false, detail: "This child has no such question pending." };
    }

    if (open?.call !== call) {
      if (answer !== undefined && this.#log.source(`${REVIEW}${call}`, "answered") !== undefined) {
        return { ok: true, detail: "Already answered by the parent. No new message was sent." };
      }

      return { ok: false, detail: "This child has no such question pending." };
    }

    if (!open.screening) {
      return { ok: answer === undefined, detail: "Already on Desk. The owner answers directly." };
    }

    if (this.#reviewing.has(call)) {
      return { ok: false, detail: "An answer is already in progress." };
    }

    if (answer === undefined) {
      this.#log.append([Event.cases.asked.make({ call, asked: open.asked })], "agent", call);
      this.#publish();

      return { ok: true, detail: "Sent the child's question to Desk." };
    }

    this.#reviewing.add(call);

    try {
      return await this.#deliver(answer, `${REVIEW}${call}`, "steer", [], call);
    } finally {
      this.#reviewing.delete(call);
    }
  }

  async deliver(
    text: string,
    key: string,
    delivery: Delivery = "steer",
    files: ReadonlyArray<string> = [],
  ) {
    await this.#lifecycle.start();

    return this.#deliver(text, key, delivery, files);
  }

  async #deliver(
    text: string,
    key: string,
    delivery: Delivery,
    files: ReadonlyArray<string>,
    review?: string,
  ) {
    const found =
      files.length === 0 ? [] : await originals(this.env.FILES, this.ctx.id.name ?? "", files);

    if (found === undefined) {
      return { ok: false, detail: "A file isn't in the child's session." };
    }

    const asked = fromParent(text);

    const input = found.length === 0 ? asked : await userInput(asked, found, this.#images);

    const decision = this.#decide(Command.cases.submit.make({ key }));

    if (Decision.guards.refuse(decision)) {
      return { ok: false, detail: `Refused: ${decision.reason}` };
    }

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, review === undefined ? "user" : "review", key);
      this.#publish();
    }

    await this.#mcp();
    await this.#held();

    if (review !== undefined && this.#log.state().asking?.call !== review) {
      this.#endTurn(key);

      return { ok: false, detail: "The question changed before the answer was sent." };
    }

    const submitted = await this.#harness
      .session()
      .submit(input, {
        operationId: key,
        whenBusy: delivery === "steer" ? "steer" : "followUp",
      })
      .finally(() => this.#follow(key));

    if (review !== undefined && submitted.accepted) {
      this.#answered(review, key);
    }

    return {
      ok: true,
      detail: submitted.accepted ? `Sent to ${this.ctx.id.name ?? ""}.` : "Already sent.",
    };
  }

  async cancelChild(stopper: string) {
    await this.#lifecycle.start();

    if (stopper === this.#parent()) {
      this.#reports.stop(this.#owing());
    }

    await this.#harness
      .session()
      .abort()
      .catch(() => undefined);

    await this.#halt().catch(() => undefined);

    return { ok: true, detail: `Stopped ${this.ctx.id.name ?? ""}.` };
  }

  async childReport(childId: string, opId: string, excerpt: string) {
    await this.#lifecycle.start();

    const parentId = this.ctx.id.name ?? "";

    const meta = await this.env.Home.getByName(OWNER).childMeta(parentId, childId);

    if (meta === null) {
      return { accepted: false };
    }

    const key = `${REPORT}${childId}:${opId}`;

    const label = meta.title ?? meta.prompt;

    const note = `[${nounOf(meta)} ${label} (${childId.slice(0, 10)})]\n${excerpt || "Finished with no text output."}`;

    const decision = this.#decide(Command.cases.submit.make({ key }));

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "user", key);
      this.#publish();
    }

    if (Decision.guards.refuse(decision)) {
      return { accepted: false };
    }

    await this.#mcp();
    await this.#held();

    const submitted = await this.#harness
      .session()
      .submit(note, { operationId: key, whenBusy: "followUp" })
      .finally(() => this.#follow(key));

    return { accepted: submitted.accepted };
  }

  async childReports(
    childId: string,
    batch: number,
    reports: ReadonlyArray<Report>,
    kept: ReadonlyArray<string>,
  ) {
    await this.#lifecycle.start();

    const id = this.ctx.id.name ?? "";

    const meta = await this.env.Home.getByName(OWNER).childMeta(id, childId);

    if (meta === null) {
      return { settled: true };
    }

    const key = `${REPORT}${childId}:${batch}`;

    const decision = this.#decide(Command.cases.submit.make({ key }));

    if (Decision.guards.refuse(decision)) {
      return { settled: GONE.has(decision.reason) };
    }

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "user", key);
      this.#publish();
    }

    const note = rendered(meta, reports, new Set(kept));

    const found = kept.length === 0 ? undefined : await originals(this.env.FILES, id, kept);

    const input = found === undefined ? note : await userInput(note, found, this.#images);

    await this.#mcp();
    await this.#held();
    await this.#harness
      .session()
      .submit(input, {
        operationId: key,
        whenBusy: "steer",
        entry: { kind: CHILD_REPORT },
      })
      .finally(() => this.#follow(key));

    return { settled: true };
  }

  async boxEvents(box: string, events: ReadonlyArray<BoxEvent>) {
    const repo = this.#repo();

    const home = this.env.Home.getByName(OWNER);

    const found = repo === undefined ? null : await home.boxByRef(repo, box);

    if (found === null || found.id !== box) {
      return { settled: true, following: false };
    }

    if (await home.resting(this.ctx.id.name ?? "")) {
      return { settled: true, following: true };
    }

    await this.#lifecycle.start();
    this.#events.take(box, found.name, events);
    await this.#heed();

    return { settled: true, following: true };
  }

  async #heed() {
    if (this.#events.owed(Date.now())) {
      await this.#lifecycle.jobs.push({
        id: EVENTS,
        fn: EVENTS,
        time: Date.now(),
        singleflight: true,
      });
    }
  }

  async #roused(id: string) {
    const batch = this.#events.wake(Date.now());

    if (batch === undefined) {
      return true;
    }

    const { key, text } = batch;

    if (await this.env.Home.getByName(OWNER).resting(id)) {
      this.#events.clear(key);

      return true;
    }

    const decision = this.#decide(Command.cases.submit.make({ key }));

    if (Decision.guards.refuse(decision)) {
      if (GONE.has(decision.reason)) {
        this.#events.clear(key);
      }

      return GONE.has(decision.reason);
    }

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "user", key);
      this.#publish();
    }

    await this.#mcp();
    await this.#harness
      .session()
      .submit(text, {
        operationId: key,
        whenBusy: "followUp",
        entry: { kind: BOX_EVENTS },
      })
      .finally(() => this.#follow(key));
    this.#events.clear(key);

    return true;
  }

  async #held() {
    const batch = this.#events.note();

    if (batch === undefined) {
      return;
    }

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    const written = await conversation
      .submit(
        {
          type: "write",
          requestId: batch.key,
          entry: {
            kind: BOX_EVENTS,
            model: [{ role: "user", content: batch.text, timestamp: Date.now() }],
          },
        },
        BACKGROUND_CONTEXT,
      )
      .then(
        () => true,
        () => false,
      );

    if (written) {
      this.#events.clear(batch.key);
    }
  }

  #owing() {
    const { phase } = this.#log.state();

    return Phase.guards.ready(phase) ? phase.turns.filter((turn) => owesReport(turn)) : [];
  }

  async #state(callId: string, stated: Stated) {
    if (this.#parent() === null) {
      return { detail: "No session started this one, so nothing reads its report." };
    }

    const found = this.#projectFree() ? undefined : await this.readDiff().catch(() => undefined);

    const stat =
      found !== undefined && ChildDiff.guards.changed(found)
        ? { diff: { files: found.files.length, rev: found.rev } }
        : {};

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    const { answered, at } = await conversation.commit(async (tx) => {
      const placed: Array<string> = [];

      for (const turn of this.#owing()) {
        const record = await tx.submissionByRequest(conversation.id, turn);

        if (record?.type === "input" && record.status === "placed") {
          placed.push(turn);
        }
      }

      return { answered: placed, at: await tx.latestEntryId(conversation.id) };
    }, BACKGROUND_CONTEXT);

    const id = `${this.ctx.id.name ?? ""}:${callId}`;

    if (stated.status === "blocked" && stated.needs === "owner") {
      const open = this.#log.state().asking;

      if (open !== undefined && open.call !== callId) {
        return { detail: "A question is already pending. Wait for its answer." };
      }

      if (this.#log.source(callId, "asked") === undefined) {
        const asked = {
          question: stated.question,
          why: stated.summary.trim().slice(0, QUESTION_CHARS),
        };

        const decision = this.#decide(
          Command.cases.ask.make({ call: callId, asked, screening: true }),
        );

        if (!Decision.guards.append(decision)) {
          return { detail: "This child cannot request review now." };
        }

        this.#log.append(decision.events, "agent", callId);
        this.#publish();
      }

      this.#reports.state(id, { ...stated, ...stat, review: callId }, answered, at ?? 0);
    } else {
      this.#reports.state(id, { ...stated, ...stat }, answered, at ?? 0);
    }

    await this.#hand();

    return undefined;
  }

  async #brief(callId: string, { visual: source, html: markup, ...said }: BriefArgs) {
    const called = this.#deskCalls.record(callId, source, markup);

    const withVisual = called?.visual === undefined ? said : { ...said, visual: called.visual };

    const posted = called?.html === undefined ? withVisual : { ...withVisual, html: called.html };

    return this.env.Home.getByName(OWNER)
      .brief(this.ctx.id.name ?? "", callId, posted)
      .catch(() => false);
  }

  async #track(callId: string, { visual: source, ...said }: TrackArgs) {
    const called = this.#deskCalls.record(callId, source);

    if (called === undefined) {
      return NOT_TRACKED;
    }

    const posted = { ...said, rev: called.rev };

    return this.env.Home.getByName(OWNER)
      .track(
        this.ctx.id.name ?? "",
        callId,
        called.visual === undefined ? posted : { ...posted, visual: called.visual },
      )
      .then((said) => Option.getOrElse(trackedOf(said), () => NOT_TRACKED))
      .catch(() => NOT_TRACKED);
  }

  async #guidance() {
    return this.env.Home.getByName(OWNER)
      .deskGuidance(this.ctx.id.name ?? "")
      .catch(() => "");
  }

  async #deskEvent(call: string, by: AnsweredBy) {
    await this.env.Home.getByName(OWNER)
      .deskAnswered(this.ctx.id.name ?? "", call, by)
      .catch(() => undefined);
  }

  async #ask(call: string, { visual: source, html: markup, ...said }: AskArgs) {
    const conversation = await this.#harness.conversation(ROOT_SESSION);

    const overtaken = await conversation.commit(async (tx) => {
      const { phase } = this.#log.state();

      for (const turn of Phase.guards.ready(phase) ? phase.turns.filter(spokenByOwner) : []) {
        const record = await tx.submissionByRequest(conversation.id, turn);

        if (record?.type === "input" && record.status === "queued") {
          return true;
        }
      }

      return false;
    }, BACKGROUND_CONTEXT);

    if (overtaken) {
      return "overtaken" satisfies Asking;
    }

    const called = this.#deskCalls.record(call, source, markup);

    const withVisual = called?.visual === undefined ? said : { ...said, visual: called.visual };

    const asked = (
      called?.html === undefined ? withVisual : { ...withVisual, html: called.html }
    ) satisfies Question;

    const decision = this.#decide(Command.cases.ask.make({ call, asked }));

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "agent", call);
      this.#publish();
    }

    return (Decision.guards.refuse(decision) ? "refused" : "asked") satisfies Asking;
  }

  async #closing(operationId: string) {
    if (this.#parent() === null || !owesReport(operationId)) {
      return undefined;
    }

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    return conversation.commit(async (tx) => {
      const record = await tx.submissionByRequest(conversation.id, operationId);

      if (record?.type !== "input") {
        return undefined;
      }

      const answer = record.status === "done" ? await tx.entry(record.answer) : undefined;

      const live = await tx.doc(LiveDoc, conversation.id);

      const closed = closing(
        operationId,
        record,
        live.runFailure,
        Option.match(answer === undefined ? Option.none() : saidIn(answer), {
          onNone: () => "",
          onSome: (said) => said.text,
        }),
      );

      return { closed, at: answer?.id ?? (await tx.latestEntryId(conversation.id)) ?? 0 };
    }, BACKGROUND_CONTEXT);
  }

  async #hand() {
    if (this.#parent() !== null && this.#reports.owed()) {
      await this.#lifecycle.jobs.push({
        id: REPORTS,
        fn: REPORTS,
        time: Date.now(),
        singleflight: true,
      });
    }
  }

  async #report(id: string) {
    const parent = this.#parent();

    const batch = this.#reports.batch();

    if (parent === null || batch === undefined) {
      return true;
    }

    const files = proofIn(batch.reports);

    const copied = await copyListed(this.env.FILES, id, parent, files);

    const { settled } = await this.env.Session.getByName(parent).childReports(
      id,
      batch.id,
      batch.reports,
      files.filter((_, index) => copied[index] !== false),
    );

    if (settled) {
      this.#reports.ack(batch.id);
    }

    return settled;
  }

  #locked(events: ReadonlyArray<Event>, exec: string) {
    this.#log.append(events, "exec", exec);
    this.#publish();

    if (events.some((event) => Event.guards.exec_ended(event))) {
      void this.#inspect().then(() => this.#publish());
    }

    void this.#kick();
  }

  async #kick() {
    const job = this.#lifecycle.jobs.get(WORK);

    const waiting =
      job !== undefined && job.time > Date.now() && Option.contains(this.#waiting, job.time);

    if (owed(this.#log.state()).length === 0) {
      if (waiting) {
        await this.#lifecycle.jobs.cancel(WORK);
      }
    } else if (job === undefined || waiting) {
      await this.#lifecycle.jobs.push({ id: WORK, fn: WORK, time: Date.now(), singleflight: true });
    }
  }

  #follow(operationId: string) {
    if (this.#following.has(operationId)) {
      return;
    }

    this.#following.add(operationId);
    void this.#harness
      .session()
      .wait(operationId)
      .catch(() => undefined)
      .then(async () => this.#closing(operationId))
      .catch(() => ({ closed: unread(operationId), at: 0 }))
      .then(async (closed) => {
        await this.#inspect();
        this.#endTurn(operationId, closed);
      })
      .finally(() => this.#following.delete(operationId));
  }

  #endTurn(operationId: string, ended?: { readonly closed: Closing; readonly at: number }) {
    const event = Event.cases.turn_ended.make({ operationId });

    if (fold(this.#log.state(), event) !== this.#log.state()) {
      this.#log.append([event], "turn", operationId);

      if (ended !== undefined) {
        this.#reports.close(this.ctx.id.name ?? "", operationId, ended.closed, ended.at);
      }
    }

    void this.#hand().catch(() => undefined);
    void this.#indexMemory().catch(() => undefined);
    this.#publish();
  }

  async #indexMemory() {
    await this.#lifecycle.jobs.push({
      id: MEMORY,
      fn: MEMORY,
      time: Date.now(),
      singleflight: true,
    });
  }

  #inspect() {
    return Option.getOrElse(this.#unread, () => {
      const read = this.#reading.then(async () => {
        this.#unread = Option.none();
        await this.ctx.storage.sync();

        const phase = this.#log.state().phase;

        this.#git =
          Phase.guards.ready(phase) && phase.base !== null
            ? await inspect(this.#checkout, phase.base)
            : { changes: false, ahead: false };
      });

      this.#unread = Option.some(read);
      this.#reading = read.catch(() => undefined);

      return read;
    });
  }

  #seen(value: ConversationWatch["value"]) {
    const was = this.#model?.busy ?? false;

    this.#model = Option.getOrUndefined(transcript(value));
    this.#choice = choiceIn(value);

    if (was && this.#model?.busy === false) {
      void this.#inspect().then(() => this.#publish());

      return;
    }

    this.#publish();
  }

  #title(text: string) {
    const first = this.#model?.lines.find((line) => line.role === "user")?.text;

    return clip(first?.split("\n")[0]?.trim() || text);
  }

  async #step(id: string) {
    const state = this.#log.state();

    const phase = state.phase;

    const [job] = owed(state);

    if (job === "clone" && Phase.guards.cloning(phase)) {
      const sparse = this.#sparse();

      const started = Date.now();

      const probed =
        this.#kind() === "captain" ? await probeHead(this.#proxy(), phase.repo) : undefined;

      if (probed !== undefined) {
        this.#checkout.deferred(
          phase.repo,
          phase.branch,
          probed.head,
          probed.defaultBranch,
          Date.now() - started,
          probed.agents,
          sparse,
        );
        this.#log.append(
          [Event.cases.cloned.make({ head: probed.head, defaultBranch: probed.defaultBranch })],
          "clone",
        );
      } else {
        const cloned = await clone(this.#checkout, phase.repo, phase.branch, sparse);

        this.#log.append(
          [
            cloned.ok
              ? Event.cases.cloned.make({ head: cloned.head, defaultBranch: cloned.defaultBranch })
              : Event.cases.clone_failed.make({ reason: cloned.reason, retryable: true }),
          ],
          "clone",
        );
      }

      await this.#inspect();
    } else if (job === "drain" && Phase.guards.ready(phase) && phase.prompt !== undefined) {
      const { operationId, text, files = [] } = phase.prompt;

      const found = files.length === 0 ? undefined : await originals(this.env.FILES, id, files);

      const input =
        found === undefined ? text : await userInput(text, found, this.#images).catch(() => text);

      await this.#mcp();

      await this.#harness.session().submit(input, { operationId });
      this.#log.append([Event.cases.drained.make({ operationId })], "drain");
      this.#follow(operationId);
    } else if (
      job === "commit" &&
      Phase.guards.ready(phase) &&
      phase.base !== null &&
      Lock.guards.commit(phase.lock)
    ) {
      const key = phase.lock.ship;

      const made = await commit(this.#checkout, phase.base, this.#title(`raiden ${id}`));

      this.#log.append(
        [
          made.ok
            ? Event.cases.ship_committed.make({ key, head: made.head })
            : Event.cases.ship_failed.make({ key, reason: made.reason }),
        ],
        "commit",
      );
      await this.#inspect();
    } else if (
      job === "push" &&
      Phase.guards.ready(phase) &&
      phase.repo !== null &&
      phase.branch !== null &&
      Ship.guards.pushing(phase.ship)
    ) {
      const { ship: key, head } = phase.ship;

      const pushed = await push(
        this.#checkout,
        phase.repo,
        phase.branch,
        head,
        phase.prs.at(-1)?.merged === true ? "replace" : "fast-forward",
      );

      this.#log.append(
        [
          pushed.ok
            ? Event.cases.pulled.make({ key, head })
            : Event.cases.ship_failed.make({ key, reason: pushed.reason }),
        ],
        "push",
      );
      await this.#inspect();
    } else if (
      job === "exec_deadline" &&
      Phase.guards.ready(phase) &&
      Lock.guards.exec(phase.lock)
    ) {
      const exec = phase.lock.exec;

      const container = this.#execs.container;

      const due = Option.isSome(container)
        ? await container.value.deadline(exec, Date.now())
        : Option.none();

      if (Option.isSome(due)) {
        return due.value;
      }

      const lost: typeof ExecOutcome.Type = "lost";

      this.#log.append([Event.cases.exec_settling.make({ exec })], "exec_deadline");
      await this.ctx.storage.sync();

      const outcome = Option.isSome(container)
        ? await container.value.expire(exec, phase.lock.settles ?? 0)
        : lost;

      this.#log.append(
        phase.recovering
          ? reconcile(state, outcome)
          : [Event.cases.exec_ended.make({ exec, outcome })],
        "exec_deadline",
      );
      await this.#inspect();
    } else if (job === "reconcile") {
      this.#log.append(reconcile(state, "lost"), "reconcile");
      await this.#inspect();
    } else if (job === "purge" && Phase.guards.deleted(phase) && !phase.purged) {
      this.#setupStop?.abort();
      await this.#harness
        .session()
        .abort()
        .catch(() => undefined);
      await this.#halt().catch(() => undefined);
      await deleteFiles(this.env.FILES, id).catch(() => undefined);
      this.#log.append([Event.cases.purged.make({})], "purge");
    }

    this.#publish();

    return undefined;
  }

  async onJob({ job }: LifecycleJobContext) {
    const id = this.ctx.id.name;

    if (id === undefined) {
      return undefined;
    }

    if (job.id === WORK) {
      const stepped = await this.#step(id).then(
        (at) => Option.some(at),
        () => Option.none(),
      );

      if (Option.isNone(stepped)) {
        this.#waiting = Option.none();

        return { rescheduleAt: retryAt(job, Date.now()) };
      }

      this.#waiting = Option.fromUndefinedOr(stepped.value);

      if (stepped.value !== undefined) {
        return { rescheduleAt: stepped.value };
      }

      return owed(this.#log.state()).length > 0 ? "yield" : undefined;
    }

    if (job.id === REPORTS) {
      const settled = await this.#report(id).catch(() => false);

      if (!settled) {
        return { rescheduleAt: retryAt(job, Date.now()) };
      }

      return this.#reports.owed() ? "yield" : undefined;
    }

    if (job.id === EVENTS) {
      const settled = await this.#roused(id).catch(() => false);

      if (!settled) {
        return { rescheduleAt: retryAt(job, Date.now()) };
      }

      return this.#events.owed(Date.now()) ? "yield" : undefined;
    }

    if (job.id === REST) {
      const now = Date.now();

      const unsaved = now - job.createdAt * 1000 < REST_PATIENCE ? "keep" : "drop";

      const rested = await this.#rest(id, unsaved).catch(() => false);

      return rested ? undefined : { rescheduleAt: retryAt(job, now) };
    }

    if (job.id === MEMORY) {
      if (this.#memory.state().retries >= MEMORY_MAX_RETRIES) {
        return undefined;
      }

      const stepped = await this.#harness
        .conversation(ROOT_SESSION)
        .then(async (conversation) => indexMemoryStep(this.#memory, conversation))
        .then(
          (result) => Option.some(result),
          () => {
            this.#memory.recordFailure("index_failed");

            return Option.none();
          },
        );

      if (Option.isNone(stepped)) {
        return this.#memory.state().retries >= MEMORY_MAX_RETRIES
          ? undefined
          : { rescheduleAt: retryAt(job, Date.now()) };
      }

      return stepped.value.hasMore ? "yield" : undefined;
    }

    if (job.id !== PUBLISH) {
      return undefined;
    }

    const pushed = await this.#push(id).then(
      () => true,
      () => false,
    );

    return pushed ? undefined : { rescheduleAt: retryAt(job, Date.now()) };
  }

  #published() {
    const [row] = this.ctx.storage.sql
      .exec("SELECT rev, ui, acked, spend FROM published WHERE slot = 0")
      .toArray()
      .flatMap((raw) => Option.toArray(publishedOf(raw)));

    return row;
  }

  #publish(changed = false) {
    this.#lock.changed();
    const id = this.ctx.id.name;

    if (id === undefined) {
      return;
    }

    const last = this.#published();

    const next = publish(last, view(this.#log.state(), this.#observed()));

    const spend = Option.match(usageOf(this.#mirror?.value.docs[UsageDoc.definition.kind]), {
      onNone: () => last?.spend ?? null,
      onSome: spendOf,
    });

    if (next !== last || changed || !sameSpend(spend, last.spend)) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO published (slot, rev, ui, acked, spend) VALUES (0, ?, ?, 0, ?)",
        (last?.rev ?? 0) + 1,
        JSON.stringify(next.ui),
        spend === null ? null : JSON.stringify(spend),
      );
    }

    this.#pushes = this.#pushes
      .then(() => this.#push(id))
      .catch(() => this.#owe())
      .catch(() => undefined);
  }

  async rest() {
    await this.#lifecycle.start();

    if (this.#checkout.sandbox.running()) {
      await this.#lifecycle.jobs.push({ id: REST, fn: REST, time: Date.now(), singleflight: true });
    }
  }

  async remove() {
    await this.#lifecycle.start();

    const outcome = decide(
      this.#log.state(),
      this.#observed(),
      Command.cases.delete.make({ key: "delete" }),
    );

    if (Decision.guards.append(outcome)) {
      this.#log.append(outcome.events, "delete");
      this.#publish();
      await this.#kick();
    }

    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.close(1000, "deleted");
      }
    }
  }

  async #rest(id: string, unsaved: "keep" | "drop") {
    const container = this.#cloudExecs.container;
    const home = this.env.Home.getByName(OWNER);

    if (Option.isNone(container) || !this.#checkout.sandbox.running() || this.#working()) {
      return true;
    }

    const close = async () => {
      if (!(await home.resting(id)) || this.#working()) {
        throw new Error(WORKING);
      }
    };

    const rested = await this.#lock.rest(async () => {
      if (!(await home.resting(id)) || this.#working()) {
        return true;
      }

      return container.value.rest(close, unsaved);
    });

    return Option.getOrElse(rested, () => true);
  }

  async #owe() {
    if (this.#lifecycle.jobs.get(PUBLISH) === undefined) {
      await this.#lifecycle.jobs.push({ id: PUBLISH, fn: PUBLISH, time: Date.now() + RETRY_FIRST });
    }
  }

  async #push(id: string) {
    const row = this.#published();

    if (row === undefined || row.acked === 1) {
      return;
    }

    const published = { rev: row.rev, ui: row.ui } satisfies Published;

    const excerpt = Ui.guards.settled(row.ui)
      ? this.#model?.lines
          .findLast((line) => line.role === "assistant")
          ?.text.trim()
          .slice(0, 120)
      : undefined;

    const ack = await this.env.Home.getByName(OWNER).publish(
      id,
      published,
      excerpt || undefined,
      row.spend,
    );

    this.ctx.storage.sql.exec("UPDATE published SET acked = 1 WHERE rev = ?", row.rev);

    if (ack.resting) {
      this.ctx.waitUntil(this.rest().catch(() => undefined));
    }

    if (
      !localRuntime(this.env) &&
      ack.known &&
      !ack.titled &&
      (Ui.guards.settled(row.ui) || Ui.guards.waiting(row.ui))
    ) {
      this.ctx.waitUntil(this.#name(id).catch(() => undefined));
    }
  }

  async #name(id: string) {
    const first = this.#model?.lines.find((line) => line.role === "user")?.text;

    if (first === undefined || first === "" || this.#titling) {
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

  async #submit(request: Request, fromDesk: boolean) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return refuse("Idempotency-Key must be non-blank and at most 256 characters.", 400);
    }

    if (reservedAnswer(key.value)) {
      return refuse("This key is reserved for a question answer.", 400);
    }

    const decision = this.#decide(Command.cases.submit.make({ key: key.value }));

    const open = this.#log.state().asking;

    if (fromDesk && open !== undefined) {
      return refuse(QUESTION_WAITING, 409);
    }

    if (Decision.guards.refuse(decision)) {
      return refuse(decision.reason, 409);
    }

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "user", key.value);
      this.#publish();
    }

    if (Decision.guards.go(decision) && (await this.#pending(key.value))) {
      return Response.json({ operationId: key.value, accepted: false }, { status: 202 });
    }

    const input = await this.#input(request).catch(
      () =>
        ({
          ok: false,
          status: 503,
          reason: "raiden couldn't read the message; send it again.",
        }) as const,
    );

    if (!input.ok) {
      if (Decision.guards.append(decision)) {
        this.#endTurn(key.value);
      }

      return refuse(input.reason, input.status);
    }

    await this.#mcp();
    await this.#held();

    if (fromDesk && this.#log.state().asking !== undefined) {
      if (Decision.guards.append(decision)) {
        this.#endTurn(key.value);
      }

      return refuse(QUESTION_WAITING, 409);
    }

    const submitted = await this.#harness
      .session()
      .submit(input.input, {
        operationId: key.value,
        whenBusy: "followUp",
      })
      .finally(() => this.#follow(key.value));

    return Response.json(
      { operationId: submitted.operationId, accepted: submitted.accepted },
      { status: 202 },
    );
  }

  #answerKey(call: string) {
    return `${this.#parent() === null ? "" : SEND}${DESK}${call}`;
  }

  async #recoverAnswer() {
    const open = this.#log.state().asking;

    if (open === undefined) {
      return;
    }

    const key = open.screening ? `${REVIEW}${open.call}` : this.#answerKey(open.call);
    const source = this.#log.source(key, "submitted");

    if (source !== "desk" && source !== "chat" && source !== "review") {
      return;
    }

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    const record = await conversation.commit(
      async (tx) => tx.submissionByRequest(conversation.id, key),
      BACKGROUND_CONTEXT,
    );

    if (record?.type === "input") {
      if (source === "review") {
        this.#answered(open.call, key);
      } else {
        await this.#answeredBy(open.call, key, source);
      }
    }
  }

  async #answer(request: Request) {
    const body = answerOf(await request.text());

    if (Option.isNone(body)) {
      return refuse('The body must be {"call", "text", "files"?} with text.', 400);
    }

    const { call, text, files = [], by = "desk" } = body.value;

    const key = this.#answerKey(call);

    const open = this.#log.state().asking;

    if (open?.screening && open.call === call) {
      return movedOn("The parent is reviewing this question.", "gone");
    }

    if (open?.call !== call) {
      if (this.#log.source(key, "answered") !== undefined) {
        return Response.json({ operationId: key, accepted: false }, { status: 202 });
      }

      const moved = open === undefined ? "answered" : "newer";

      await this.env.Home.getByName(OWNER)
        .deskStale(this.ctx.id.name ?? "", call)
        .catch(() => undefined);

      return movedOn(MOVED[moved], moved);
    }

    const decision = this.#decide(Command.cases.submit.make({ key }));

    if (Decision.guards.refuse(decision)) {
      return movedOn(decision.reason, "gone");
    }

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, by, key);
      this.#publish();
    }

    if (Decision.guards.go(decision) && (await this.#pending(key))) {
      return Response.json({ operationId: key, accepted: false }, { status: 202 });
    }

    const input = await this.#owned(text, files).catch(
      () =>
        ({
          ok: false,
          status: 503,
          reason: "raiden couldn't read the answer; send it again.",
        }) as const,
    );

    if (!input.ok) {
      if (Decision.guards.append(decision)) {
        this.#endTurn(key);
      }

      return refuse(input.reason, input.status);
    }

    await this.#mcp();
    await this.#held();

    const now = this.#log.state().asking;

    if (now?.call !== call || now.screening) {
      if (Decision.guards.append(decision)) {
        this.#endTurn(key);
      }

      const moved = now === undefined ? "answered" : "newer";

      return movedOn(MOVED[moved], moved);
    }

    const submitted = await this.#harness
      .session()
      .submit(input.input, { operationId: key, whenBusy: "followUp" })
      .finally(() => this.#follow(key));

    if (submitted.accepted) {
      await this.#answeredBy(call, key, by);
    }

    return Response.json(
      { operationId: submitted.operationId, accepted: submitted.accepted },
      { status: 202 },
    );
  }

  async #answeredBy(call: string, operationId: string, by: AnsweredBy) {
    if (this.#answered(call, operationId)) {
      await this.#deskEvent(call, by);
    }
  }

  #answered(call: string, operationId: string) {
    const state = this.#log.state();

    const answered = Event.cases.answered.make({ call });

    if (fold(state, answered) === state) {
      return false;
    }

    this.#log.append([answered], "user", operationId);
    this.#publish();

    return true;
  }

  async #rerun(request: Request) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return refuse("Idempotency-Key must be non-blank and at most 256 characters.", 400);
    }

    if (reservedAnswer(key.value)) {
      return refuse("This key is reserved for a question answer.", 400);
    }

    const decision = this.#decide(Command.cases.rerun.make({ key: key.value }));

    if (Decision.guards.refuse(decision)) {
      return refuse(decision.reason, 409);
    }

    if (Decision.guards.append(decision)) {
      this.#log.append(decision.events, "user", key.value);
      this.#publish();
    }

    await this.#mcp();

    const rerun = await this.#harness
      .session()
      .continue({ operationId: key.value })
      .finally(() => this.#follow(key.value));

    return Response.json(
      { operationId: rerun.operationId, accepted: rerun.accepted },
      { status: 202 },
    );
  }

  async #pending(operationId: string) {
    const pending = await this.#harness.pending();

    return pending.some((each) => each.operationId === operationId);
  }

  async #input(request: Request) {
    const body = bodyOf(await request.text());

    const files = Option.isSome(body) ? (body.value.files ?? []) : [];

    if (Option.isNone(body) || (body.value.text.trim() === "" && files.length === 0)) {
      return {
        ok: false,
        status: 400,
        reason: 'The body must be {"text": <string>, "files"?: [<file id>]} with text or files.',
      } as const;
    }

    return this.#owned(body.value.text, files);
  }

  async #owned(said: string, files: ReadonlyArray<string>) {
    const text = fromOwner(said);

    if (files.length === 0) {
      return { ok: true, input: text } as const;
    }

    const found = await originals(this.env.FILES, this.ctx.id.name ?? "", files);

    return found === undefined
      ? ({
          ok: false,
          status: 400,
          reason: "A file isn't in this session; upload it again.",
        } as const)
      : ({ ok: true, input: await userInput(text, found, this.#images) } as const);
  }

  async #command(request: Request, make: (key: string) => Command) {
    const key = keyOf(request.headers.get("Idempotency-Key"));

    if (Option.isNone(key)) {
      return refuse("Idempotency-Key must be non-blank and at most 256 characters.", 400);
    }

    return receipt(key.value, await this.#apply(make(key.value), key.value));
  }

  async #setModel(request: Request) {
    const choice = choiceOf(await request.text());

    if (Option.isNone(choice) || !offered(choice.value.provider, choice.value.model)) {
      return refuse('The body must be {"provider", "model"} naming a model raiden offers.', 400);
    }

    const misfit = unmatched(choice.value);

    if (misfit !== undefined) {
      return refuse(misfit, 400);
    }

    const { provider, model } = choice.value;

    const command = Command.cases.set_model.make({ model: `${provider}/${model}` });

    const early = this.#decide(command);

    if (Decision.guards.refuse(early)) {
      return refuse(early.reason, 409);
    }

    if (!unlocked(await this.env.Home.getByName(OWNER).models(), provider)) {
      return refuse(lockedOut(provider), 409);
    }

    const decision = this.#decide(command);

    if (Decision.guards.refuse(decision)) {
      return refuse(decision.reason, 409);
    }

    const next = {
      provider,
      model,
      effort: choice.value.effort ?? effortFor(provider, model, this.#own().effort),
    } satisfies ModelChoice;

    await this.#use(next);

    return Response.json(next);
  }

  #own() {
    return Option.getOrElse(this.#choice, () => FIRST_CHOICE);
  }

  async #use({ provider, model, effort }: ModelChoice) {
    const conversation = await this.#harness.conversation(ROOT_SESSION);

    await conversation.configure(
      {
        model: { provider, modelId: model },
        thinkingLevel: effort ?? effortFor(provider, model),
      },
      BACKGROUND_CONTEXT,
    );
  }

  async #changes() {
    const phase = this.#log.state().phase;

    const found =
      Phase.guards.ready(phase) && phase.base !== null
        ? await diff(this.#checkout, phase.base)
        : Diff.cases.clean.make({});

    const changes = { diff: Diff.guards.changed(found) ? found.patch : "" } satisfies Changes;

    return Response.json(changes);
  }

  async #prChanges() {
    const pr = this.#pr();

    if (pr === undefined) {
      return refuse("no_pr", 409);
    }

    const answer = await this.#proxy().pullDiff(pr.number);

    return answer.ok
      ? Response.json({ diff: answer.diff } satisfies Changes)
      : refuse(answer.message, answer.status);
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

  #spend(nonce: string, expires: number) {
    const now = Date.now();

    this.ctx.storage.sql.exec("DELETE FROM preview_spent WHERE expires <= ?", now);

    return (
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO preview_spent (nonce, expires) VALUES (?, ?)",
        nonce,
        expires,
      ).rowsWritten > 0
    );
  }

  async #previewFor(port: number, path: string) {
    const origin = previewOrigin(this.env);

    return Option.isNone(origin)
      ? undefined
      : previewLink(origin.value, this.ctx.id.name ?? "", port, Date.now(), path);
  }

  async #detectStart() {
    const script = await this.#files.fs.stat(`${ROOT}/${PREVIEW_SCRIPT}`).catch(() => undefined);

    if (script !== undefined) {
      return { command: `./${PREVIEW_SCRIPT}`, port: PREVIEW_PORT };
    }

    const raw = await this.#files
      .read("package.json")
      .then((bytes) => new TextDecoder().decode(bytes))
      .catch(() => undefined);

    if (raw === undefined) {
      return undefined;
    }

    const pkg = Option.getOrUndefined(packageJsonOf(raw));

    const scripts = pkg?.scripts;

    if (scripts === undefined) {
      return undefined;
    }

    const hasPnpm =
      (await this.#files.fs.stat(`${ROOT}/pnpm-lock.yaml`).catch(() => undefined)) !== undefined;

    const hasYarn =
      (await this.#files.fs.stat(`${ROOT}/yarn.lock`).catch(() => undefined)) !== undefined;

    const run = hasPnpm ? "pnpm" : hasYarn ? "yarn" : "npm run";

    const dev = scripts.dev;

    if (dev !== undefined && dev.trim() !== "") {
      const isVite = dev.includes("vite");

      return {
        command: isVite ? `${run} dev -- --host 0.0.0.0 --port 5173` : `${run} dev`,
        port: isVite ? 5173 : 3000,
      };
    }

    const start = scripts.start;

    if (start !== undefined && start.trim() !== "") {
      return { command: `${run} start`, port: 3000 };
    }

    return undefined;
  }

  async #previewStart(request: Request) {
    const origin = previewOrigin(this.env);

    if (Option.isNone(origin)) {
      return refuse("This stage has no preview host.", 404);
    }

    const container = this.#execs.container;

    if (Option.isNone(container)) {
      return refuse("This stage has no containers.", 404);
    }

    if (!container.value.previews) {
      return refuse("This session runs on a runner, which has no previews.", 404);
    }

    const admission = this.#decide(Command.cases.serve.make({ command: "" }));

    if (Decision.guards.refuse(admission)) {
      return refuse(`Cannot start preview because ${reasonOf(admission.reason)}.`, 409);
    }

    const raw = await request.text();

    const asked = raw.trim() === "" ? undefined : Option.getOrUndefined(previewStartOf(raw));

    const last =
      asked?.command !== undefined
        ? undefined
        : Option.getOrUndefined(servedOf(this.ctx.storage.kv.get(SERVED)));

    const detected =
      asked?.command !== undefined ? undefined : (last ?? (await this.#detectStart()));

    const command = asked?.command?.trim() || detected?.command || "";

    if (command === "") {
      return refuse(
        "No .agents/preview and no preview command in package.json. Pass a command or start the dev server in Preview.",
        400,
      );
    }

    const port = asked?.port ?? detected?.port ?? 5173;

    const setup = asked?.setup?.trim() || "auto";

    await this.env.Home.getByName(OWNER).wake(this.ctx.id.name ?? "");

    const result = await container.value.serve(
      { command, port, cwd: asked?.cwd ?? last?.cwd, setup, env: asked?.env ?? last?.env },
      { wait: SETTLE, queueMs: SETTLE, signal: request.signal },
    );

    const detail = result.output.map((part) => part.text).join("\n");

    if ("isError" in result && result.isError) {
      return refuse(detail, 409);
    }

    return Response.json({
      url: await previewLink(origin.value, this.ctx.id.name ?? "", port, Date.now()),
      detail,
      ...Option.match(
        Option.fromUndefinedOr(this.#execs.servers().find((server) => server.port === port)),
        { onNone: () => ({}), onSome: (server) => ({ server }) },
      ),
    });
  }

  async #previewStop(port: string) {
    const open = portOf(port);

    if (Option.isNone(open)) {
      return refuse("Pick a port from 1024 to 65535 other than 8080.", 400);
    }

    const container = this.#execs.container;

    if (Option.isNone(container)) {
      return refuse("This stage has no containers.", 404);
    }

    await container.value.stopServer(open.value);

    return Response.json(this.#sandboxStatus());
  }

  async #previewLink(port: string) {
    const origin = previewOrigin(this.env);

    const open = portOf(port);

    if (Option.isNone(origin)) {
      return refuse("This stage has no preview host.", 404);
    }

    if (Option.isNone(open)) {
      return refuse("Pick a port from 1024 to 65535 other than 8080.", 400);
    }

    return Response.json({
      url: await previewLink(origin.value, this.ctx.id.name ?? "", open.value, Date.now()),
      ...Option.match(
        Option.fromUndefinedOr(this.#execs.servers().find((server) => server.port === open.value)),
        { onNone: () => ({}), onSome: (server) => ({ server }) },
      ),
    });
  }

  async #preview(request: Request, url: URL, origin: Origin) {
    const now = Date.now();

    const admission = await admit(origin, request, now);

    if (admission.kind === "refused") {
      return refuse(admission.message, admission.status);
    }

    if (admission.session !== this.ctx.id.name) {
      return refuse("Open the preview from raiden.", 403);
    }

    if (admission.target === APP_TARGET) {
      return refuse("A session has no app preview.", 404);
    }

    if (url.searchParams.has(PREVIEW_PARAM)) {
      return exchangePreviewLink(origin, url, admission, now, (nonce, expires) =>
        this.#spend(nonce, expires),
      );
    }

    await this.#lifecycle.start();

    const container = this.#execs.container;

    if (Option.isNone(container)) {
      return refuse("This stage has no containers.", 404);
    }

    if (!container.value.previews) {
      return refuse("This session runs on a runner, which has no previews.", 404);
    }

    if (!this.#checkout.sandbox.running()) {
      return refuse(OFF, 503);
    }

    if (!Decision.guards.go(this.#decide(Command.cases.preview.make({})))) {
      return refuse("A command holds the workspace; the preview opens when it ends.", 409);
    }

    const dest = request.headers.get("Sec-Fetch-Dest");

    const isUpgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";

    if (!isUpgrade && (dest === null || NAVIGATION.has(dest))) {
      const pushed = await this.#lock.preview(container.value, SAVE_MS, () =>
        this.#checkout.sandbox.running(),
      );

      if (pushed === "asleep") {
        return refuse(OFF, 503);
      }

      if (pushed === "busy") {
        return refuse("A command holds the workspace; the preview opens when it ends.", 409);
      }

      if (pushed === "lost") {
        return refuse(
          "The sandbox did not answer in time, so raiden restarted it; reload the preview.",
          503,
        );
      }
    }

    const headers = new Headers(request.headers);

    headers.set("Cookie", withoutToken(request.headers.get("Cookie")));

    if (!isUpgrade && (dest === null || NAVIGATION.has(dest))) {
      headers.delete("Accept-Encoding");
    }

    if (!this.#checkout.sandbox.running()) {
      return refuse(OFF, 503);
    }

    const answer = await this.#checkout.sandbox.fetchPort(
      admission.target,
      new Request(new Request(`http://localhost${url.pathname}${url.search}`, request), {
        headers,
      }),
    );

    return isUpgrade ? answer : withAnnotateBridge(answer);
  }

  async #control(request: Request) {
    const body = sandboxOf(await request.text());

    if (Option.isNone(body)) {
      return refuse('The body must be {"action": "stop" | "restart"}.', 400);
    }

    const decision = this.#decide(Command.cases.sandbox.make({ action: body.value.action }));

    if (Decision.guards.refuse(decision)) {
      return refuse(decision.reason, 409);
    }

    const container = this.#execs.container;

    if (Option.isNone(container)) {
      return refuse("This stage has no containers.", 404);
    }

    await this.#halt();

    return Response.json({ action: body.value.action, ...this.#sandboxStatus() });
  }

  #sandboxStatus() {
    const status = {
      running: this.#checkout.sandbox.running(),
      servers: this.#execs.servers(),
    } satisfies SandboxStatus;

    return this.#sets() ? { ...status, setup: Option.getOrNull(this.#setup()) } : status;
  }

  #sets() {
    return Option.exists(this.#execs.container, (each) => each.sets);
  }

  #setup() {
    return setupOf(this.ctx.storage.kv.get(SETUP));
  }

  async #runSetup() {
    const container = this.#execs.container;

    if (Option.isNone(container) || !container.value.sets) {
      return refuse("This session has no sandbox to set up.", 404);
    }

    await this.env.Home.getByName(OWNER).wake(this.ctx.id.name ?? "");

    const began = Promise.withResolvers<undefined>();

    const stop = new AbortController();

    const ran = container.value.setup(() => {
      this.#setupStop = stop;
      began.resolve(undefined);
    }, stop.signal);

    this.ctx.waitUntil(ran);

    const reply = await Promise.race([began.promise, ran]);

    return reply !== undefined && "output" in reply
      ? refuse(reply.output.map((part) => part.text).join("\n"), 409)
      : Response.json(this.#sandboxStatus());
  }

  async #interrupt() {
    this.#setupStop?.abort();

    const back = await this.#handBack();

    await this.#harness
      .session()
      .abort()
      .catch(() => undefined);
    await this.#placeKept();

    return Response.json({
      ok: true,
      back: back.map(({ text, files }) => ({ text, files })),
    } satisfies Stopped);
  }

  async #handBack() {
    const conversation = await this.#harness.conversation(ROOT_SESSION);

    return conversation.commit(async (tx) => {
      const { items } = await tx.doc(InboxDoc, conversation.id);

      const keys = new Map<number, string | undefined>();

      for (const { id } of items) {
        keys.set(id, (await tx.submission(id))?.requestId);
      }

      const back = queuedAmong(
        items.filter(
          (item) =>
            item.mode !== "write" && item.entry === undefined && ownersItem(keys.get(item.id)),
        ),
      );

      const ids = items.flatMap(({ id }) => (back.some((each) => each.id === id) ? [id] : []));

      for (const item of items) {
        const key = keys.get(item.id) ?? "";

        if (item.mode !== "write" && [REPORT, BOX_EVENT].some((prefix) => key.startsWith(prefix))) {
          item.onAbort = "keep";
        }
      }

      for (const id of ids) {
        tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
        items.splice(
          items.findIndex((item) => item.id === id),
          1,
        );
      }

      return back;
    }, BACKGROUND_CONTEXT);
  }

  async #placeKept() {
    const conversation = await this.#harness.conversation(ROOT_SESSION);

    return conversation.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, conversation.id);

      const { items } = await tx.doc(InboxDoc, conversation.id);

      if (live.run !== undefined) {
        return;
      }

      const kept = items.flatMap((item) =>
        item.mode !== "write" && item.onAbort === "keep" ? [item] : [],
      );

      for (const { id, entry, content } of kept) {
        const placed = await tx.appendEntry(conversation.id, {
          kind: entry?.kind ?? UserEntry.kind,
          model: [{ role: "user", content, timestamp: Date.now() }],
        });

        tx.placeSubmission(id, placed.id);
        tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
        items.splice(
          items.findIndex((item) => item.id === id),
          1,
        );
      }
    }, BACKGROUND_CONTEXT);
  }

  async #queue(request: Request) {
    const body = queueChangeOf(await request.text());

    if (Option.isNone(body)) {
      return refuse(QUEUE_CHANGE, 400);
    }

    const change = body.value;

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    return conversation.commit(async (tx) => {
      const { items } = await tx.doc(InboxDoc, conversation.id);

      const index = items.findIndex(({ id }) => id === change.id);

      const item = items[index];

      if (item === undefined || item.mode === "write") {
        return refuse("That message is no longer in the queue.", 409);
      }

      const record = await tx.submission(item.id);

      if (item.entry !== undefined || !ownersItem(record?.requestId)) {
        return refuse("Only your own queued messages can be changed.", 403);
      }

      if (change.action === "remove") {
        tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
        items.splice(index, 1);

        return Response.json({ ok: true });
      }

      const place = placeOf(items, change);

      if (place === -1) {
        return refuse("The queue changed. Try again.", 409);
      }

      if (change.action === "mode") {
        item.mode = change.mode;
      }

      items.splice(place, 0, ...items.splice(index, 1));

      return Response.json({ ok: true });
    }, BACKGROUND_CONTEXT);
  }

  async #history(url: URL) {
    const query = Schema.decodeUnknownOption(HistoryQuery)(Object.fromEntries(url.searchParams));

    if (Option.isNone(query)) {
      return refuse("Invalid history page.", 400);
    }

    const { limit, ...bounds } = query.value;

    if (
      bounds.minEntryId !== undefined &&
      bounds.maxEntryId !== undefined &&
      bounds.minEntryId > bounds.maxEntryId
    ) {
      return Response.json({ items: [] });
    }

    const conversation = await this.#harness.conversation(ROOT_SESSION);

    const { items, next } = await conversation.entries(
      bounds,
      limit,
      undefined,
      BACKGROUND_CONTEXT,
    );

    return Response.json({
      items: items.map(({ id, kind, model }) => ({ id, kind, model })),
      next,
    });
  }

  async #snapshot() {
    const model =
      this.#model ??
      (await (async () => {
        const watch = await this.#harness.session().watch();

        await watch.stop();

        return Option.getOrUndefined(transcript(watch.value));
      })());

    return Response.json({
      session: this.ctx.id.name ?? "",
      ui: view(this.#log.state(), this.#observed()),
      busy: model?.busy ?? false,
      streaming: model?.streaming ?? "",
      failure: model?.failure ?? null,
      lines: (model?.lines ?? []).map((line) => ({
        role: line.role,
        text: line.text,
        tool: line.tool?.name,
        output: line.tool?.output.slice(0, OUTPUT_CLIP),
      })),
    } satisfies Snapshot);
  }

  #debug() {
    const state = this.#log.state();

    return Response.json({
      session: this.ctx.id.name ?? "",
      parent: this.#parent(),
      rev: this.#published()?.rev ?? 0,
      ui: view(state, this.#observed()),
      phase: state.phase,
      sandbox: this.#sandboxStatus(),
      events: this.#log.recent(100),
      checkoutTimings: this.#checkout.timings(),
    } satisfies SessionDebug);
  }

  #visual(rev: number) {
    const source = this.#deskCalls.source(rev);

    return source === undefined
      ? Response.json({ error: "No such visual." }, { status: 404 })
      : new Response(source, {
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "private, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          },
        });
  }

  #html(rev: number) {
    const source = this.#deskCalls.html(rev);

    return source === undefined
      ? Response.json({ error: "No such preview." }, { status: 404 })
      : new Response(source, {
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "private, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          },
        });
  }

  override async fetch(request: Request) {
    const url = new URL(request.url);

    const origin = previewOrigin(this.env);

    if (Option.isSome(origin) && onPreview(origin.value, url.hostname)) {
      return this.#preview(request, url, origin.value);
    }

    const visual = VISUAL_ROUTE.exec(url.pathname);

    if (visual !== null && request.method === "GET") {
      return this.#visual(Number(visual[1]));
    }

    const html = HTML_ROUTE.exec(url.pathname);

    if (html !== null && request.method === "GET") {
      return this.#html(Number(html[1]));
    }

    await this.#lifecycle.start();

    const post = request.method === "POST";

    if (
      this.#projectFree() &&
      /\/(?:changes|pr|setup|sandbox|preview-start|preview-link\/[^/]+|preview-stop\/[^/]+)$/u.test(
        url.pathname,
      )
    ) {
      return refuse("This action requires a project.", 409);
    }

    const link = PREVIEW_LINK.exec(url.pathname);

    if (link !== null && post) {
      return this.#previewLink(link[1] ?? "");
    }

    if (url.pathname.endsWith("/preview-start") && post) {
      return this.#previewStart(request);
    }

    if (url.pathname.endsWith("/setup") && post) {
      return this.#runSetup();
    }

    const stop = PREVIEW_STOP.exec(url.pathname);

    if (stop !== null && post) {
      return this.#previewStop(stop[1] ?? "");
    }

    if (url.pathname.endsWith("/sandbox") && post) {
      return this.#control(request);
    }

    if (url.pathname.endsWith("/sandbox") && request.method === "GET") {
      return Response.json(this.#sandboxStatus());
    }

    if (url.pathname.endsWith("/live")) {
      return this.#live(request);
    }

    if (url.pathname.endsWith("/history") && request.method === "GET") {
      return this.#history(url);
    }

    if (url.pathname.endsWith("/answer") && post) {
      return this.#answer(request);
    }

    if (url.pathname.endsWith("/messages") && post) {
      return this.#submit(request, url.searchParams.get("from") === "desk");
    }

    if (url.pathname.endsWith("/retry") && post) {
      return this.#command(request, (key) => Command.cases.retry_clone.make({ key }));
    }

    if (url.pathname.endsWith("/rerun") && post) {
      return this.#rerun(request);
    }

    if (url.pathname.endsWith("/interrupt") && post) {
      return this.#interrupt();
    }

    if (url.pathname.endsWith("/queue") && post) {
      return this.#queue(request);
    }

    if (url.pathname.endsWith("/pr") && request.method === "GET") {
      return url.searchParams.get("all") === "1" ? this.#prList() : this.#prStatus();
    }

    if (url.pathname.endsWith("/pr") && post) {
      return this.#prAction(request);
    }

    if (url.pathname.endsWith("/model") && request.method === "PUT") {
      return this.#setModel(request);
    }

    if (url.pathname.endsWith("/changes") && request.method === "GET") {
      return url.searchParams.get("of") === "pr" ? this.#prChanges() : this.#changes();
    }

    if (url.pathname.endsWith("/snapshot") && request.method === "GET") {
      return this.#snapshot();
    }

    if (url.pathname.endsWith("/ping") && post) {
      return Response.json(this.#pong());
    }

    if (url.pathname.endsWith("/debug") && request.method === "GET") {
      return this.#debug();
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
