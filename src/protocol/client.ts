import { OptMemView } from "./optmem.ts";
import type { OptMemEdit } from "./optmem.ts";
import { FeedView, FeedTools } from "./feed.ts";
import type { FeedRequest } from "./feed.ts";
import { advance } from "./live.ts";
import type { Held } from "./live.ts";
import { AutomationView } from "./automation.ts";
import type { AutomationArgs } from "./automation.ts";
import { Option, Schema } from "effect";
import { foldList, initialList } from "./list.ts";
import type { SessionList } from "./list.ts";
import type { EntryLoader } from "@earendil-works/pi-durable";
import type { Fetch } from "../providers/chatgpt.ts";
import { HistoryPage, historyEntryOf } from "./conversation.ts";
import { ModelChoice, ModelsStatus } from "../providers/contract.ts";
import type { Vendor } from "../providers/contract.ts";
import {
  Created,
  Deleted,
  homeApi,
  ListFrame,
  Listing,
  Preferences,
  Refused,
  RepoPage,
  Row,
  ScanAnswer,
  SECRETS_SCAN,
  VaultStatus,
} from "./home.ts";
import type { CreateSession, ForkSession, SessionIdentity } from "./home.ts";
import { NewCode, RunnerList } from "../runner/contract.ts";
import { Instructions, SkillsStatus } from "./skills.ts";
import { McpServers } from "./mcp.ts";
import type { AddMcpServer, McpAccess, McpAnswer } from "./mcp.ts";
import {
  BoxAppLink,
  BoxExecResult,
  BoxFollowers,
  BoxRow,
  BoxServeResult,
  BoxSqlResult,
  BoxStatus,
} from "./box.ts";
import type { BoxServeBody, UpdateBoxBody } from "./box.ts";
import type { SkillSource } from "./skills.ts";
import { AnswerMoved, DeskView } from "./desk.ts";
import { HtmlSource, htmlPath } from "./html.ts";
import { VisualSource, visualPath } from "./visual.ts";
import type { AnswerBody, FeedbackBody } from "./desk.ts";
import {
  Changes,
  LiveFrame,
  PrAnswer,
  PrList,
  PrFiles,
  PreviewLink,
  Receipt,
  SandboxStatus,
  SessionDebug,
  Stopped,
  Uploaded,
} from "./session.ts";
import type { AttachRequest, PrAction, QueueChange } from "./session.ts";

export type Origin = {
  readonly base: string;
  readonly headers: Readonly<Record<string, string>>;
};

export type Endpoint = Origin & { readonly session: string };

export type Refusal = Refused["error"]["_tag"];

export class RequestFailed extends Error {
  readonly status: number;

  readonly refusal: Refusal | undefined;

  constructor(message: string, status: number, refusal?: Refusal) {
    super(message);
    this.status = status;
    this.refusal = refusal;
  }
}

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const json = <A>(schema: Schema.ConstraintDecoder<A>) => {
  const decode = Schema.decodeUnknownOption(schema);

  return (body: string) => Option.flatMap(parseJson(body), decode);
};

const refusedOf = Schema.decodeUnknownOption(Refused);

const saidOf = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

const toldOf = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
);

const Ok = Schema.Struct({ ok: Schema.Boolean });

export const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(LiveFrame));

export const decodeListFrame = Schema.decodeUnknownOption(Schema.fromJsonString(ListFrame));

const sameOrigin = { credentials: "same-origin" } as const;

const requestOptions = { ...sameOrigin, cache: "no-store" } as const;

const socketUrl = (url: URL) => {
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url;
};

export const sessionUrl = (endpoint: Endpoint, leaf: string) =>
  new URL(`/api/sessions/${encodeURIComponent(endpoint.session)}/${leaf}`, endpoint.base);

export const liveUrl = (endpoint: Endpoint) => socketUrl(sessionUrl(endpoint, "live"));

export const followSession = (
  socket: WebSocket,
  publish: (next: Held) => void,
  lost: () => void,
) => {
  let held: Held | undefined;

  socket.addEventListener("message", (event) => {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const next = Option.flatMap(decodeFrame(event.data), (frame) => advance(held, frame));

    if (Option.isNone(next)) {
      lost();

      return;
    }

    held = next.value;
    publish(held);
  });
};

export const listUrl = (origin: Origin) => socketUrl(new URL("/api/live", origin.base));

const answered = async <A>(
  response: Pick<Response, "ok" | "status" | "text">,
  decode: (body: string) => Option.Option<A>,
  action: string,
) => {
  const body = await response.text();

  const value = response.ok ? decode(body) : Option.none();

  if (Option.isSome(value)) {
    return value.value;
  }

  const error = parseJson(body);
  const refused = Option.flatMap(error, refusedOf);

  const said = Option.flatMap(error, saidOf);

  const told = Option.flatMap(error, toldOf);

  throw Option.isSome(refused)
    ? new RequestFailed(refused.value.error.message, response.status, refused.value.error._tag)
    : Option.isSome(said)
      ? new RequestFailed(said.value.error, response.status)
      : Option.isSome(told)
        ? new RequestFailed(told.value.error.message, response.status)
        : new RequestFailed(
            `${action} failed (${response.status}): ${body.slice(0, 200)}`,
            response.status,
          );
};

const call = async <A>(
  origin: Origin,
  path: string | URL,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  decode: (body: string) => Option.Option<A>,
  action: string,
  body?: string,
) =>
  answered(
    await fetch(new URL(path, origin.base), {
      method,
      headers: {
        ...origin.headers,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: body ?? null,
      ...requestOptions,
    }),
    decode,
    action,
  );

const read = async <A>(
  origin: Origin,
  path: string | URL,
  decode: (body: string) => Option.Option<A>,
  action: string,
  signal?: AbortSignal,
) =>
  answered(
    await fetch(new URL(path, origin.base), {
      headers: { ...origin.headers, accept: "application/json" },
      ...requestOptions,
      signal: signal ?? null,
    }),
    decode,
    action,
  );

const post = (origin: Origin, url: URL, key: string, body: string) =>
  fetch(url, {
    method: "POST",
    headers: {
      ...origin.headers,
      accept: "application/json",
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body,
    ...requestOptions,
  });

const command = async <A>(
  origin: Origin,
  url: URL,
  key: string,
  body: string,
  decode: (body: string) => Option.Option<A>,
) => answered(await post(origin, url, key, body), decode, url.pathname);

export const submit = (
  endpoint: Endpoint,
  text: string,
  key: string,
  files: ReadonlyArray<string> = [],
) =>
  command(
    endpoint,
    sessionUrl(endpoint, "messages"),
    key,
    JSON.stringify(files.length === 0 ? { text } : { text, files }),
    json(Receipt),
  );

export const replyFromDesk = (endpoint: Endpoint, text: string, key: string) =>
  command(
    endpoint,
    sessionUrl(endpoint, "messages?from=desk"),
    key,
    JSON.stringify({ text }),
    json(Receipt),
  );

export const fileUrl = (endpoint: Endpoint, file: string) =>
  sessionUrl(endpoint, `files/${file}`).pathname;

export const fileFullUrl = (endpoint: Endpoint, file: string) =>
  sessionUrl(endpoint, `files/${encodeURIComponent(file)}`).toString();

export const boxTtyUrl = (origin: Origin, id: string) =>
  socketUrl(new URL(`/api/boxes/${encodeURIComponent(id)}/tty`, origin.base));

const uploadFile = async (
  endpoint: Endpoint,
  body: Blob | Uint8Array<ArrayBuffer>,
  name: string,
  mimeType: string,
) => {
  const response = await fetch(sessionUrl(endpoint, "files"), {
    method: "POST",
    headers: {
      ...endpoint.headers,
      accept: "application/json",
      "content-type": mimeType,
      "x-file-name": encodeURIComponent(name),
    },
    body,
    ...requestOptions,
  });

  return answered(response, json(Uploaded), "Upload");
};

export const upload = (endpoint: Endpoint, blob: Blob, name: string) =>
  uploadFile(endpoint, blob, name, blob.type);

export const uploadBytes = (
  endpoint: Endpoint,
  bytes: Uint8Array,
  mimeType: string,
  name: string,
) => uploadFile(endpoint, bytes.slice(), name, mimeType || "application/octet-stream");

export const retryClone = (endpoint: Endpoint, key: string) =>
  command(endpoint, sessionUrl(endpoint, "retry"), key, "{}", json(Receipt));

export const rerun = (endpoint: Endpoint, key: string) =>
  command(endpoint, sessionUrl(endpoint, "rerun"), key, "{}", json(Receipt));

export const interrupt = (endpoint: Endpoint) =>
  call(endpoint, sessionUrl(endpoint, "interrupt"), "POST", json(Stopped), "Stop", "{}");

export const changeQueue = (endpoint: Endpoint, change: QueueChange) =>
  call(
    endpoint,
    sessionUrl(endpoint, "queue"),
    "POST",
    json(Ok),
    "The queue",
    JSON.stringify(change),
  );

export const settle = (endpoint: Endpoint, settled: boolean) =>
  call(
    endpoint,
    sessionUrl(endpoint, settled ? "settle" : "unsettle"),
    "POST",
    json(Row),
    settled ? "Settle" : "Unsettle",
    "{}",
  );

export const deleteSession = async (endpoint: Endpoint) =>
  answered(
    await fetch(new URL(`/api/sessions/${encodeURIComponent(endpoint.session)}`, endpoint.base), {
      method: "DELETE",
      headers: { ...endpoint.headers, accept: "application/json" },
      ...requestOptions,
    }),
    json(Deleted),
    "Delete",
  );

export const changes = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "changes"), json(Changes), "Changes");

export const prFiles = (endpoint: Endpoint, head: string, page: number, signal: AbortSignal) => {
  const url = sessionUrl(endpoint, "changes?of=pr");
  url.searchParams.set("head", head);
  url.searchParams.set("page", String(page));

  return read(endpoint, url, json(PrFiles), "PR files", signal);
};

export const historyLoader = (endpoint: Endpoint) =>
  (async ({ order, minEntryId, maxEntryId }, limit, context) => {
    const url = sessionUrl(endpoint, "history");

    url.searchParams.set("order", order ?? "descending");
    url.searchParams.set("limit", String(limit));

    if (minEntryId !== undefined) {
      url.searchParams.set("minEntryId", String(minEntryId));
    }

    if (maxEntryId !== undefined) {
      url.searchParams.set("maxEntryId", String(maxEntryId));
    }

    const { items, next } = await read(
      endpoint,
      url,
      json(HistoryPage),
      "History",
      context.abortSignal,
    );

    const page = { items: items.map(historyEntryOf) };

    return next === undefined ? page : { ...page, next };
  }) satisfies EntryLoader;

export const previewLink = async (endpoint: Endpoint, port: string) => {
  const response = await fetch(sessionUrl(endpoint, `preview-link/${port}`), {
    method: "POST",
    headers: { ...endpoint.headers, accept: "application/json" },
    ...requestOptions,
  });

  return answered(response, json(PreviewLink), "Preview");
};

export const sandboxStatus = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "sandbox"), json(SandboxStatus), "Sandbox");

export const sandboxAction = (endpoint: Endpoint, action: "stop" | "restart") =>
  call(
    endpoint,
    sessionUrl(endpoint, "sandbox"),
    "POST",
    json(SandboxStatus),
    "Sandbox",
    JSON.stringify({ action }),
  );

export const pullRequests = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "pr?all=1"), json(PrList), "Pull requests");

export const prAction = (endpoint: Endpoint, action: PrAction, key: string) =>
  command(endpoint, sessionUrl(endpoint, "pr"), key, JSON.stringify(action), json(PrAnswer));

export const attachToPr = (endpoint: Endpoint, request: AttachRequest, key: string) =>
  prAction(endpoint, { action: "attach", ...request }, key);

export const sessionDebug = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "debug"), json(SessionDebug), "Debug");

export const createSession = (origin: Origin, request: typeof CreateSession.Type, key: string) =>
  command(
    origin,
    new URL(homeApi.create[0], origin.base),
    key,
    JSON.stringify(request),
    json(Created),
  );

export const forkSession = (origin: Origin, request: ForkSession, key: string) =>
  command(
    origin,
    new URL(homeApi.fork[0], origin.base),
    key,
    JSON.stringify(request),
    json(Created),
  );

export const listSessions = (origin: Origin) =>
  read(origin, homeApi.sessions[0], json(Listing), "List");

export type Reach =
  | { readonly kind: "online"; readonly principal: string | undefined }
  | { readonly kind: "denied"; readonly status: number }
  | { readonly kind: "failing"; readonly status: number }
  | { readonly kind: "uncertain"; readonly status: number }
  | { readonly kind: "unreachable" };

const Health = Schema.Struct({
  name: Schema.String,
  principal: Schema.optionalKey(Schema.String),
});

const healthOf = json(Health);

const refusedStatus = (status: number) =>
  status === 0 || status === 401 || status === 403 || (status >= 300 && status < 400);

const loginUrl = (response: Response) => {
  try {
    return new URL(response.url).host.endsWith("cloudflareaccess.com");
  } catch {
    return false;
  }
};

export const reachOf = async (origin: Origin, send: Fetch = fetch) => {
  try {
    const response = await send(new URL("/api/health", origin.base).toString(), {
      redirect: "manual",
      headers: { ...origin.headers, accept: "application/json" },
      ...requestOptions,
    });

    if (
      response.type === "opaqueredirect" ||
      refusedStatus(response.status) ||
      loginUrl(response)
    ) {
      return { kind: "denied", status: response.status } satisfies Reach;
    }

    if (response.status >= 500) {
      return { kind: "failing", status: response.status } satisfies Reach;
    }

    const health = response.ok ? healthOf(await response.text()) : Option.none();

    return Option.isSome(health)
      ? ({ kind: "online", principal: health.value.principal } satisfies Reach)
      : ({ kind: "uncertain", status: response.status } satisfies Reach);
  } catch {
    return { kind: "unreachable" } satisfies Reach;
  }
};

export const followList = async (
  origin: Origin,
  socket: WebSocket,
  publish: (list: SessionList, refreshDesk: boolean) => void,
  refreshMcp?: () => void,
) => {
  const pending: Array<ListFrame> = [];
  let current: SessionList | undefined;

  socket.addEventListener("message", (event) => {
    const frame = decodeListFrame(event.data);

    if (socket.readyState !== WebSocket.OPEN || Option.isNone(frame)) {
      return;
    }

    if (ListFrame.guards.mcp(frame.value)) {
      refreshMcp?.();

      return;
    }

    if (current === undefined) {
      pending.push(frame.value);

      return;
    }

    const next = foldList(current, frame.value);
    const refresh = ListFrame.guards.desk(frame.value);

    if (next !== current || refresh) {
      current = next;
      publish(next, refresh);
    }
  });

  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener(
      "close",
      () => reject(new Error("Could not connect to the session list.")),
      { once: true },
    );
  });

  refreshMcp?.();
  const listing = await listSessions(origin);

  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("Session list disconnected while loading.");
  }

  current = pending.reduce(foldList, initialList(listing));
  pending.length = 0;
  publish(current, true);
};

export const storeGithubToken = (origin: Origin, token: string) =>
  call(origin, ...homeApi.storeGithub, json(VaultStatus), "Vault", JSON.stringify({ token }));

export const listRepos = (origin: Origin, page: number, signal?: AbortSignal) =>
  read(origin, `${homeApi.repos[0]}?page=${page}`, json(RepoPage), "Repos", signal);

const models = (
  origin: Origin,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: string,
) => call(origin, path, method, json(ModelsStatus), path, body);

export const automation = async (origin: Origin, args: AutomationArgs, key = crypto.randomUUID()) =>
  call(
    { ...origin, headers: { ...origin.headers, "Idempotency-Key": key } },
    ...homeApi.automation,
    json(AutomationView),
    "Automation",
    JSON.stringify(args),
  );

export const modelsStatus = (origin: Origin) => models(origin, "/api/models", "GET");

export const beginChatgpt = (origin: Origin) => models(origin, ...homeApi.beginChatgpt, "{}");

export const forgetChatgpt = (origin: Origin) => models(origin, "/api/models/chatgpt", "DELETE");

export const storeKey = (
  origin: Origin,
  vendor: Vendor,
  key: string,
  bedrock?: { region: string },
) => models(origin, `/api/models/keys/${vendor}`, "PUT", JSON.stringify({ key, ...bedrock }));

export const scanSecrets = (origin: Origin, sources: Readonly<Record<string, string>>) =>
  call(origin, SECRETS_SCAN, "POST", json(ScanAnswer), SECRETS_SCAN, JSON.stringify({ sources }));

export const dropKey = (origin: Origin, vendor: Vendor) =>
  models(origin, `/api/models/keys/${vendor}`, "DELETE");

export const setModel = (endpoint: Endpoint, choice: ModelChoice) =>
  call(
    endpoint,
    sessionUrl(endpoint, "model"),
    "PUT",
    json(ModelChoice),
    "Model",
    JSON.stringify(choice),
  );

export const skillsStatus = (origin: Origin) =>
  call(origin, ...homeApi.skills, json(SkillsStatus), "Skills");

export const syncSkills = (origin: Origin, source: SkillSource) =>
  call(origin, ...homeApi.syncSkills, json(SkillsStatus), "Skills sync", JSON.stringify(source));

export const readInstructions = (origin: Origin) =>
  call(origin, ...homeApi.instructions, json(Instructions), "Instructions");

export const saveInstructions = (origin: Origin, text: string) =>
  call(
    origin,
    ...homeApi.saveInstructions,
    json(Instructions),
    "Instructions",
    JSON.stringify({ text }),
  );

export const patchSessionIdentity = (
  origin: Origin,
  id: string,
  patch: typeof SessionIdentity.Type,
) =>
  call(
    origin,
    `/api/sessions/${encodeURIComponent(id)}`,
    "PATCH",
    json(Row),
    "Edit session",
    JSON.stringify(patch),
  );

export const readPreferences = (origin: Origin) =>
  call(origin, ...homeApi.preferences, json(Preferences), "Preferences");

export const savePreferences = (origin: Origin, preferences: typeof Preferences.Type) =>
  call(
    origin,
    ...homeApi.savePreferences,
    json(Preferences),
    "Preferences",
    JSON.stringify(preferences),
  );

export const listRunners = (origin: Origin) =>
  call(origin, "/api/runners", "GET", json(RunnerList), "Runners");

export const newRunnerCode = (origin: Origin) =>
  call(origin, "/api/runners/codes", "POST", json(NewCode), "Pair runner", "{}");

export const revokeRunner = (origin: Origin, name: string) =>
  call(
    origin,
    `/api/runners/${encodeURIComponent(name)}`,
    "DELETE",
    () => Option.some(true),
    "Revoke runner",
  );

const mcp = (
  origin: Origin,
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  body?: string,
) => call(origin, path, method, json(McpServers), "MCP servers", body);

export const mcpServers = (origin: Origin) => mcp(origin, "/api/mcp/servers", "GET");

export const addMcpServer = (origin: Origin, server: AddMcpServer) =>
  mcp(origin, "/api/mcp/servers", "POST", JSON.stringify(server));

export const syncMcpServer = (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}/sync`, "POST", "{}");

export const removeMcpServer = (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}`, "DELETE");

const BoxDeleted = Schema.Struct({ deleted: Schema.Boolean });

const boxPath = (id: string, suffix = "") => `/api/boxes/${encodeURIComponent(id)}${suffix}`;

export const updateBox = (origin: Origin, id: string, input: UpdateBoxBody) =>
  call(origin, boxPath(id), "PATCH", json(BoxRow), "Update box", JSON.stringify(input));

export const deleteBox = (origin: Origin, id: string) =>
  call(origin, boxPath(id), "DELETE", json(BoxDeleted), "Delete box");

export const boxStatus = (origin: Origin, id: string) =>
  call(origin, boxPath(id, "/status"), "GET", json(BoxStatus), "Box status");

export const boxFollowers = (origin: Origin, id: string) =>
  call(origin, boxPath(id, "/followers"), "GET", json(BoxFollowers), "Box followers");

export const removeBoxFollower = (origin: Origin, id: string, session: string) =>
  call(
    origin,
    boxPath(id, `/followers/${encodeURIComponent(session)}`),
    "DELETE",
    json(BoxFollowers),
    "Remove Box follower",
  );

export const boxExec = (origin: Origin, id: string, command: string, cwd?: string) =>
  call(
    origin,
    boxPath(id, "/exec"),
    "POST",
    json(BoxExecResult),
    "Box exec",
    JSON.stringify({ command, cwd }),
  );

export const boxServe = (origin: Origin, id: string, input: BoxServeBody) =>
  call(
    origin,
    boxPath(id, "/serve"),
    "POST",
    json(BoxServeResult),
    "Box serve",
    JSON.stringify(input),
  );

export const boxStop = (origin: Origin, id: string, port: number) =>
  call(origin, boxPath(id, `/stop/${port}`), "POST", json(BoxStatus), "Box stop", "{}");

export const boxSql = (
  origin: Origin,
  id: string,
  sql: string,
  params: ReadonlyArray<string | number | null> = [],
) =>
  call(
    origin,
    boxPath(id, "/sql"),
    "POST",
    json(BoxSqlResult),
    "Box SQL",
    JSON.stringify({ sql, params }),
  );

export const boxPreviewLink = (origin: Origin, id: string, port: number) =>
  call(
    origin,
    boxPath(id, `/preview-link/${port}`),
    "POST",
    json(PreviewLink),
    "Box preview",
    "{}",
  );

export const boxLiveUrl = (origin: Origin, id: string) =>
  socketUrl(new URL(boxPath(id, "/live"), origin.base));

export const boxAppLink = (origin: Origin, id: string) =>
  call(origin, boxPath(id, "/app-link"), "POST", json(BoxAppLink), "Box app", "{}");

export const startPreview = (endpoint: Endpoint, input: BoxServeBody = {}) =>
  call(
    endpoint,
    sessionUrl(endpoint, "preview-start"),
    "POST",
    json(PreviewLink),
    "Start preview",
    JSON.stringify(input),
  );

export const runSetup = (endpoint: Endpoint) =>
  call(endpoint, sessionUrl(endpoint, "setup"), "POST", json(SandboxStatus), "Run setup", "{}");

export const stopPreview = (endpoint: Endpoint, port: number) =>
  call(
    endpoint,
    sessionUrl(endpoint, `preview-stop/${port}`),
    "POST",
    json(SandboxStatus),
    "Stop preview",
    "{}",
  );

export const feedView = (origin: Origin) => call(origin, ...homeApi.feed, json(FeedView), "Feed");

export const feedOriginal = (origin: Origin, id: string) =>
  call(origin, ...homeApi.feedOriginal, json(Schema.String), "Original", id);

export const feedTools = (origin: Origin) =>
  call(origin, ...homeApi.feedTools, json(FeedTools), "Feed tools");

export const reviewFeed = (origin: Origin, request: FeedRequest) =>
  call(origin, ...homeApi.review, json(FeedView), "Review", JSON.stringify(request));

export const deskView = (origin: Origin) => call(origin, ...homeApi.desk, json(DeskView), "Desk");

export const answerAsk = async (endpoint: Endpoint, ask: AnswerBody, key: string) => {
  const response = await post(endpoint, sessionUrl(endpoint, "answer"), key, JSON.stringify(ask));

  const moved =
    response.status === 409 ? json(AnswerMoved)(await response.clone().text()) : Option.none();

  return Option.isSome(moved)
    ? ({ sent: false, ...moved.value } as const)
    : ({ sent: true, receipt: await answered(response, json(Receipt), "Answer") } as const);
};

export const sendFeedback = (origin: Origin, feedback: FeedbackBody) =>
  call(origin, ...homeApi.feedback, json(Ok), "Feedback", JSON.stringify(feedback));

const source = async (
  origin: Origin,
  path: string,
  schema: Schema.ConstraintDecoder<string>,
  label: string,
) =>
  answered(
    await fetch(new URL(path, origin.base), {
      headers: { ...origin.headers, accept: "text/plain" },
      ...sameOrigin,
    }),
    Schema.decodeUnknownOption(schema),
    label,
  );

export const visualSource = (origin: Origin, session: string, rev: number) =>
  source(origin, visualPath(session, rev), VisualSource, "Chart");

export const htmlSource = (origin: Origin, session: string, rev: number) =>
  source(origin, htmlPath(session, rev), HtmlSource, "Preview");

export const snoozeDesk = (origin: Origin, id: string, until: number) =>
  call(origin, ...homeApi.snooze, json(Ok), "Snooze", JSON.stringify({ id, until }));

export const dismissBrief = (origin: Origin, id: string) =>
  call(origin, ...homeApi.dismiss, json(Ok), "Dismiss", JSON.stringify({ id }));

export const saveMcpAccess = (origin: Origin, name: string, access: McpAccess) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}/access`, "PUT", JSON.stringify(access));

export const reconnectMcp = (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}/authorize`, "POST", "{}");

export const answerMcp = (origin: Origin, answer: McpAnswer) =>
  mcp(origin, "/api/mcp/answer", "POST", JSON.stringify(answer));

export const sharedMemory = (origin: Origin, edit?: typeof OptMemEdit.Type) =>
  edit === undefined
    ? read(origin, homeApi.optmem[0], json(OptMemView), "Shared memory")
    : call(origin, ...homeApi.editOptmem, json(OptMemView), "Shared memory", JSON.stringify(edit));
