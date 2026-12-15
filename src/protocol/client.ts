import { Option, Schema } from "effect";
import type { EntryLoader } from "@earendil-works/pi-durable";
import { HistoryPage, historyEntryOf } from "./conversation.ts";
import { ModelChoice, ModelsStatus } from "../providers/contract.ts";
import type { Vendor } from "../providers/contract.ts";
import {
  Created,
  Deleted,
  FORK_PATH,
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
import type { AddMcpServer } from "./mcp.ts";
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
import { AnswerMoved, DESK_DISMISS_PATH, DESK_FEEDBACK_PATH, DESK_PATH, DeskView } from "./desk.ts";
import { HtmlSource, htmlPath } from "./html.ts";
import { VisualSource, visualPath } from "./visual.ts";
import type { AnswerBody, FeedbackBody } from "./desk.ts";
import {
  Changes,
  LiveFrame,
  PrAnswer,
  PrList,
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

const receiptOf = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt));

const uploadedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Uploaded));

const changesOf = Schema.decodeUnknownOption(Schema.fromJsonString(Changes));

const historyOf = Schema.decodeUnknownOption(Schema.fromJsonString(HistoryPage));

const previewLinkOf = Schema.decodeUnknownOption(Schema.fromJsonString(PreviewLink));

const sandboxOf = Schema.decodeUnknownOption(Schema.fromJsonString(SandboxStatus));

const prListOf = Schema.decodeUnknownOption(Schema.fromJsonString(PrList));

const prAnswerOf = Schema.decodeUnknownOption(Schema.fromJsonString(PrAnswer));

const debugOf = Schema.decodeUnknownOption(Schema.fromJsonString(SessionDebug));

const vaultOf = Schema.decodeUnknownOption(Schema.fromJsonString(VaultStatus));

const createdOf = Schema.decodeUnknownOption(Schema.fromJsonString(Created));

const sessionDeletedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Deleted));

const listingOf = Schema.decodeUnknownOption(Schema.fromJsonString(Listing));

const refusedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Refused));

const saidOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

const toldOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })),
);

const runnersOf = Schema.decodeUnknownOption(Schema.fromJsonString(RunnerList));

const codeOf = Schema.decodeUnknownOption(Schema.fromJsonString(NewCode));

const reposOf = Schema.decodeUnknownOption(Schema.fromJsonString(RepoPage));

const modelsOf = Schema.decodeUnknownOption(Schema.fromJsonString(ModelsStatus));

const scanOf = Schema.decodeUnknownOption(Schema.fromJsonString(ScanAnswer));

const skillsOf = Schema.decodeUnknownOption(Schema.fromJsonString(SkillsStatus));

const instructionsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Instructions));

const choiceOf = Schema.decodeUnknownOption(Schema.fromJsonString(ModelChoice));

const rowOf = Schema.decodeUnknownOption(Schema.fromJsonString(Row));

const preferencesOf = Schema.decodeUnknownOption(Schema.fromJsonString(Preferences));

const okOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ ok: Schema.Boolean })),
);

const deskOf = Schema.decodeUnknownOption(Schema.fromJsonString(DeskView));

const movedOf = Schema.decodeUnknownOption(Schema.fromJsonString(AnswerMoved));

const stoppedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Stopped));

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

export const listUrl = (origin: Origin) => socketUrl(new URL("/api/live", origin.base));

const answered = async <A>(
  response: Pick<Response, "ok" | "status" | "text">,
  decode: (body: string) => Option.Option<A>,
  action: string,
) => {
  const body = await response.text();

  const value = decode(body);

  if (response.ok && Option.isSome(value)) {
    return value.value;
  }

  const refused = refusedOf(body);

  const said = saidOf(body);

  const told = toldOf(body);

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
    receiptOf,
  );

export const replyFromDesk = (endpoint: Endpoint, text: string, key: string) =>
  command(
    endpoint,
    sessionUrl(endpoint, "messages?from=desk"),
    key,
    JSON.stringify({ text }),
    receiptOf,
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

  return answered(response, uploadedOf, "Upload");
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
  command(endpoint, sessionUrl(endpoint, "retry"), key, "{}", receiptOf);

export const rerun = (endpoint: Endpoint, key: string) =>
  command(endpoint, sessionUrl(endpoint, "rerun"), key, "{}", receiptOf);

export const interrupt = (endpoint: Endpoint) =>
  call(endpoint, sessionUrl(endpoint, "interrupt"), "POST", stoppedOf, "Stop", "{}");

export const changeQueue = (endpoint: Endpoint, change: QueueChange) =>
  call(endpoint, sessionUrl(endpoint, "queue"), "POST", okOf, "The queue", JSON.stringify(change));

export const settle = (endpoint: Endpoint, settled: boolean) =>
  call(
    endpoint,
    sessionUrl(endpoint, settled ? "settle" : "unsettle"),
    "POST",
    rowOf,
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
    sessionDeletedOf,
    "Delete",
  );

export const changes = (endpoint: Endpoint, of: "session" | "pr" = "session") =>
  read(
    endpoint,
    sessionUrl(endpoint, of === "pr" ? "changes?of=pr" : "changes"),
    changesOf,
    "Changes",
  );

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

    const { items, next } = await read(endpoint, url, historyOf, "History", context.abortSignal);

    const page = { items: items.map(historyEntryOf) };

    return next === undefined ? page : { ...page, next };
  }) satisfies EntryLoader;

export const previewLink = async (endpoint: Endpoint, port: string) => {
  const response = await fetch(sessionUrl(endpoint, `preview-link/${port}`), {
    method: "POST",
    headers: { ...endpoint.headers, accept: "application/json" },
    ...requestOptions,
  });

  return answered(response, previewLinkOf, "Preview");
};

export const sandboxStatus = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "sandbox"), sandboxOf, "Sandbox");

export const sandboxAction = (endpoint: Endpoint, action: "stop" | "restart") =>
  call(
    endpoint,
    sessionUrl(endpoint, "sandbox"),
    "POST",
    sandboxOf,
    "Sandbox",
    JSON.stringify({ action }),
  );

export const pullRequests = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "pr?all=1"), prListOf, "Pull requests");

export const prAction = (endpoint: Endpoint, action: PrAction, key: string) =>
  command(endpoint, sessionUrl(endpoint, "pr"), key, JSON.stringify(action), prAnswerOf);

export const attachToPr = (endpoint: Endpoint, request: AttachRequest, key: string) =>
  prAction(endpoint, { action: "attach", ...request }, key);

export const sessionDebug = (endpoint: Endpoint) =>
  read(endpoint, sessionUrl(endpoint, "debug"), debugOf, "Debug");

export const createSession = (origin: Origin, request: typeof CreateSession.Type, key: string) =>
  command(origin, new URL("/api/sessions", origin.base), key, JSON.stringify(request), createdOf);

export const forkSession = (origin: Origin, request: ForkSession, key: string) =>
  command(origin, new URL(FORK_PATH, origin.base), key, JSON.stringify(request), createdOf);

export const listSessions = (origin: Origin) => read(origin, "/api/sessions", listingOf, "List");

export const storeGithubToken = (origin: Origin, token: string) =>
  call(origin, "/api/vault/github", "PUT", vaultOf, "Vault", JSON.stringify({ token }));

export const listRepos = (origin: Origin, page: number, signal?: AbortSignal) =>
  read(origin, `/api/repos?page=${page}`, reposOf, "Repos", signal);

const models = (
  origin: Origin,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: string,
) => call(origin, path, method, modelsOf, path, body);

export const modelsStatus = (origin: Origin) => models(origin, "/api/models", "GET");

export const beginChatgpt = (origin: Origin) => models(origin, "/api/models/chatgpt", "POST", "{}");

export const forgetChatgpt = (origin: Origin) => models(origin, "/api/models/chatgpt", "DELETE");

export const storeKey = (origin: Origin, vendor: Vendor, key: string) =>
  models(origin, `/api/models/keys/${vendor}`, "PUT", JSON.stringify({ key }));

export const scanSecrets = (origin: Origin, sources: Readonly<Record<string, string>>) =>
  call(origin, SECRETS_SCAN, "POST", scanOf, SECRETS_SCAN, JSON.stringify({ sources }));

export const dropKey = (origin: Origin, vendor: Vendor) =>
  models(origin, `/api/models/keys/${vendor}`, "DELETE");

export const setModel = (endpoint: Endpoint, choice: ModelChoice) =>
  call(endpoint, sessionUrl(endpoint, "model"), "PUT", choiceOf, "Model", JSON.stringify(choice));

export const skillsStatus = (origin: Origin) =>
  call(origin, "/api/skills", "GET", skillsOf, "Skills");

export const syncSkills = (origin: Origin, source: SkillSource) =>
  call(origin, "/api/skills/sync", "POST", skillsOf, "Skills sync", JSON.stringify(source));

export const readInstructions = (origin: Origin) =>
  call(origin, "/api/instructions", "GET", instructionsOf, "Instructions");

export const saveInstructions = (origin: Origin, text: string) =>
  call(
    origin,
    "/api/instructions",
    "PUT",
    instructionsOf,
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
    rowOf,
    "Edit session",
    JSON.stringify(patch),
  );

export const readPreferences = (origin: Origin) =>
  call(origin, "/api/preferences", "GET", preferencesOf, "Preferences");

export const savePreferences = (origin: Origin, preferences: typeof Preferences.Type) =>
  call(
    origin,
    "/api/preferences",
    "PUT",
    preferencesOf,
    "Preferences",
    JSON.stringify(preferences),
  );

export const listRunners = (origin: Origin) =>
  call(origin, "/api/runners", "GET", runnersOf, "Runners");

export const newRunnerCode = (origin: Origin) =>
  call(origin, "/api/runners/codes", "POST", codeOf, "Pair runner", "{}");

export const revokeRunner = (origin: Origin, name: string) =>
  call(
    origin,
    `/api/runners/${encodeURIComponent(name)}`,
    "DELETE",
    () => Option.some(true),
    "Revoke runner",
  );

const mcpOf = Schema.decodeUnknownOption(Schema.fromJsonString(McpServers));

const mcp = (
  origin: Origin,
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  body?: string,
) => call(origin, path, method, mcpOf, "MCP servers", body);

export const mcpServers = (origin: Origin) => mcp(origin, "/api/mcp/servers", "GET");

export const addMcpServer = (origin: Origin, server: AddMcpServer) =>
  mcp(origin, "/api/mcp/servers", "POST", JSON.stringify(server));

export const syncMcpServer = (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}/sync`, "POST", "{}");

export const removeMcpServer = (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}`, "DELETE");

const boxRowOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxRow));

const boxStatusOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxStatus));

const boxExecOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxExecResult));

const boxServeOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxServeResult));

const boxSqlOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxSqlResult));

const boxAppLinkOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxAppLink));

const boxFollowersOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxFollowers));

const deletedOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ deleted: Schema.Boolean })),
);

const boxPath = (id: string, suffix = "") => `/api/boxes/${encodeURIComponent(id)}${suffix}`;

export const updateBox = (origin: Origin, id: string, input: UpdateBoxBody) =>
  call(origin, boxPath(id), "PATCH", boxRowOf, "Update box", JSON.stringify(input));

export const deleteBox = (origin: Origin, id: string) =>
  call(origin, boxPath(id), "DELETE", deletedOf, "Delete box");

export const boxStatus = (origin: Origin, id: string) =>
  call(origin, boxPath(id, "/status"), "GET", boxStatusOf, "Box status");

export const boxFollowers = (origin: Origin, id: string) =>
  call(origin, boxPath(id, "/followers"), "GET", boxFollowersOf, "Box followers");

export const removeBoxFollower = (origin: Origin, id: string, session: string) =>
  call(
    origin,
    boxPath(id, `/followers/${encodeURIComponent(session)}`),
    "DELETE",
    boxFollowersOf,
    "Remove Box follower",
  );

export const boxExec = (origin: Origin, id: string, command: string, cwd?: string) =>
  call(
    origin,
    boxPath(id, "/exec"),
    "POST",
    boxExecOf,
    "Box exec",
    JSON.stringify({ command, cwd }),
  );

export const boxServe = (origin: Origin, id: string, input: BoxServeBody) =>
  call(origin, boxPath(id, "/serve"), "POST", boxServeOf, "Box serve", JSON.stringify(input));

export const boxStop = (origin: Origin, id: string, port: number) =>
  call(origin, boxPath(id, `/stop/${port}`), "POST", boxStatusOf, "Box stop", "{}");

export const boxSql = (
  origin: Origin,
  id: string,
  sql: string,
  params: ReadonlyArray<string | number | null> = [],
) =>
  call(origin, boxPath(id, "/sql"), "POST", boxSqlOf, "Box SQL", JSON.stringify({ sql, params }));

export const boxPreviewLink = (origin: Origin, id: string, port: number) =>
  call(origin, boxPath(id, `/preview-link/${port}`), "POST", previewLinkOf, "Box preview", "{}");

export const boxAppLink = (origin: Origin, id: string) =>
  call(origin, boxPath(id, "/app-link"), "POST", boxAppLinkOf, "Box app", "{}");

export const startPreview = (endpoint: Endpoint, input: BoxServeBody = {}) =>
  call(
    endpoint,
    sessionUrl(endpoint, "preview-start"),
    "POST",
    previewLinkOf,
    "Start preview",
    JSON.stringify(input),
  );

export const runSetup = (endpoint: Endpoint) =>
  call(endpoint, sessionUrl(endpoint, "setup"), "POST", sandboxOf, "Run setup", "{}");

export const stopPreview = (endpoint: Endpoint, port: number) =>
  call(
    endpoint,
    sessionUrl(endpoint, `preview-stop/${port}`),
    "POST",
    sandboxOf,
    "Stop preview",
    "{}",
  );

export const deskView = (origin: Origin) => call(origin, DESK_PATH, "GET", deskOf, "Desk");

export const answerAsk = async (endpoint: Endpoint, ask: AnswerBody, key: string) => {
  const response = await post(endpoint, sessionUrl(endpoint, "answer"), key, JSON.stringify(ask));

  const moved = response.status === 409 ? movedOf(await response.clone().text()) : Option.none();

  return Option.isSome(moved)
    ? ({ sent: false, ...moved.value } as const)
    : ({ sent: true, receipt: await answered(response, receiptOf, "Answer") } as const);
};

export const sendFeedback = (origin: Origin, feedback: FeedbackBody) =>
  call(origin, DESK_FEEDBACK_PATH, "POST", okOf, "Feedback", JSON.stringify(feedback));

const visualOf = Schema.decodeUnknownOption(VisualSource);

const htmlOf = Schema.decodeUnknownOption(HtmlSource);

export const visualSource = async (origin: Origin, session: string, rev: number) =>
  answered(
    await fetch(new URL(visualPath(session, rev), origin.base), {
      headers: { ...origin.headers, accept: "text/plain" },
      ...sameOrigin,
    }),
    visualOf,
    "Chart",
  );

export const htmlSource = async (origin: Origin, session: string, rev: number) =>
  answered(
    await fetch(new URL(htmlPath(session, rev), origin.base), {
      headers: { ...origin.headers, accept: "text/plain" },
      ...sameOrigin,
    }),
    htmlOf,
    "Preview",
  );

export const dismissBrief = (origin: Origin, id: string) =>
  call(origin, DESK_DISMISS_PATH, "POST", okOf, "Dismiss", JSON.stringify({ id }));
