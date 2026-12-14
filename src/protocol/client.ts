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
  BoxFetchResult,
  BoxFollowers,
  BoxRow,
  BoxServeResult,
  BoxSqlResult,
  BoxStatus,
} from "./box.ts";
import type { BoxFetchBody, BoxServeBody, UpdateBoxBody } from "./box.ts";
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

const socketUrl = (url: URL) => {
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url;
};

export const sessionUrl = (endpoint: Endpoint, leaf: string) =>
  new URL(`/api/sessions/${encodeURIComponent(endpoint.session)}/${leaf}`, endpoint.base);

export const liveUrl = (endpoint: Endpoint) => socketUrl(sessionUrl(endpoint, "live"));

export const listUrl = (origin: Origin) => socketUrl(new URL("/api/live", origin.base));

const answered = async <A>(
  response: Response,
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

const command = async <A>(
  origin: Origin,
  url: URL,
  key: string,
  body: string,
  decode: (body: string) => Option.Option<A>,
) => {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...origin.headers,
      accept: "application/json",
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body,
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, decode, url.pathname);
};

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

export const upload = async (endpoint: Endpoint, blob: Blob, name: string) => {
  const response = await fetch(sessionUrl(endpoint, "files"), {
    method: "POST",
    headers: {
      ...endpoint.headers,
      accept: "application/json",
      "content-type": blob.type,
      "x-file-name": encodeURIComponent(name),
    },
    body: blob,
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, uploadedOf, "Upload");
};

export const retryClone = (endpoint: Endpoint, key: string) =>
  command(endpoint, sessionUrl(endpoint, "retry"), key, "{}", receiptOf);

export const rerun = (endpoint: Endpoint, key: string) =>
  command(endpoint, sessionUrl(endpoint, "rerun"), key, "{}", receiptOf);

export const interrupt = async (endpoint: Endpoint) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, "interrupt"), "POST", "{}"),
    stoppedOf,
    "Stop",
  );

export const changeQueue = async (endpoint: Endpoint, change: QueueChange) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, "queue"), "POST", JSON.stringify(change)),
    okOf,
    "The queue",
  );

export const settle = async (endpoint: Endpoint, settled: boolean) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, settled ? "settle" : "unsettle"), "POST", "{}"),
    rowOf,
    settled ? "Settle" : "Unsettle",
  );

export const deleteSession = async (endpoint: Endpoint) =>
  answered(
    await fetch(new URL(`/api/sessions/${encodeURIComponent(endpoint.session)}`, endpoint.base), {
      method: "DELETE",
      headers: { ...endpoint.headers, accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    }),
    sessionDeletedOf,
    "Delete",
  );

export const changes = async (endpoint: Endpoint, of: "session" | "pr" = "session") => {
  const response = await fetch(sessionUrl(endpoint, of === "pr" ? "changes?of=pr" : "changes"), {
    headers: { ...endpoint.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, changesOf, "Changes");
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

    const response = await fetch(url, {
      headers: { ...endpoint.headers, accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      signal: context.abortSignal ?? null,
    });

    const { items, next } = await answered(response, historyOf, "History");

    const page = { items: items.map(historyEntryOf) };

    return next === undefined ? page : { ...page, next };
  }) satisfies EntryLoader;

export const previewLink = async (endpoint: Endpoint, port: string) => {
  const response = await fetch(sessionUrl(endpoint, `preview-link/${port}`), {
    method: "POST",
    headers: { ...endpoint.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, previewLinkOf, "Preview");
};

export const sandboxStatus = async (endpoint: Endpoint) => {
  const response = await fetch(sessionUrl(endpoint, "sandbox"), {
    headers: { ...endpoint.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, sandboxOf, "Sandbox");
};

export const sandboxAction = async (endpoint: Endpoint, action: "stop" | "restart") => {
  const response = await fetch(sessionUrl(endpoint, "sandbox"), {
    method: "POST",
    headers: {
      ...endpoint.headers,
      accept: "application/json",
      "content-type": "application/json",
    },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify({ action }),
  });

  return answered(response, sandboxOf, "Sandbox");
};

export const pullRequests = async (endpoint: Endpoint) => {
  const url = sessionUrl(endpoint, "pr");

  url.searchParams.set("all", "1");

  const response = await fetch(url, {
    headers: { ...endpoint.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, prListOf, "Pull requests");
};

export const prAction = (endpoint: Endpoint, action: PrAction, key: string) =>
  command(endpoint, sessionUrl(endpoint, "pr"), key, JSON.stringify(action), prAnswerOf);

export const attachToPr = (endpoint: Endpoint, request: AttachRequest, key: string) =>
  prAction(endpoint, { action: "attach", ...request }, key);

export const sessionDebug = async (endpoint: Endpoint) => {
  const response = await fetch(sessionUrl(endpoint, "debug"), {
    headers: { ...endpoint.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, debugOf, "Debug");
};

export const createSession = (origin: Origin, request: typeof CreateSession.Type, key: string) =>
  command(origin, new URL("/api/sessions", origin.base), key, JSON.stringify(request), createdOf);

export const forkSession = (origin: Origin, request: ForkSession, key: string) =>
  command(origin, new URL(FORK_PATH, origin.base), key, JSON.stringify(request), createdOf);

export const listSessions = async (origin: Origin) => {
  const response = await fetch(new URL("/api/sessions", origin.base), {
    headers: { ...origin.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, listingOf, "List");
};

export const storeGithubToken = async (origin: Origin, token: string) => {
  const response = await fetch(new URL("/api/vault/github", origin.base), {
    method: "PUT",
    headers: { ...origin.headers, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ token }),
    credentials: "same-origin",
    cache: "no-store",
  });

  return answered(response, vaultOf, "Vault");
};

export const listRepos = async (origin: Origin, page: number, signal?: AbortSignal) => {
  const response = await fetch(new URL(`/api/repos?page=${page}`, origin.base), {
    headers: { ...origin.headers, accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    signal: signal ?? null,
  });

  return answered(response, reposOf, "Repos");
};

const call = async (origin: Origin, url: URL, method: string, body?: string) =>
  fetch(url, {
    method,
    headers: { ...origin.headers, accept: "application/json", "content-type": "application/json" },
    body: body ?? null,
    credentials: "same-origin",
    cache: "no-store",
  });

const models = async (origin: Origin, path: string, method: string, body?: string) =>
  answered(await call(origin, new URL(path, origin.base), method, body), modelsOf, path);

export const modelsStatus = async (origin: Origin) => models(origin, "/api/models", "GET");

export const beginChatgpt = async (origin: Origin) =>
  models(origin, "/api/models/chatgpt", "POST", "{}");

export const forgetChatgpt = async (origin: Origin) =>
  models(origin, "/api/models/chatgpt", "DELETE");

export const storeKey = async (origin: Origin, vendor: Vendor, key: string) =>
  models(origin, `/api/models/keys/${vendor}`, "PUT", JSON.stringify({ key }));

export const scanSecrets = async (origin: Origin, sources: Readonly<Record<string, string>>) =>
  answered(
    await call(origin, new URL(SECRETS_SCAN, origin.base), "POST", JSON.stringify({ sources })),
    scanOf,
    SECRETS_SCAN,
  );

export const dropKey = async (origin: Origin, vendor: Vendor) =>
  models(origin, `/api/models/keys/${vendor}`, "DELETE");

export const setModel = async (endpoint: Endpoint, choice: ModelChoice) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, "model"), "PUT", JSON.stringify(choice)),
    choiceOf,
    "Model",
  );

export const skillsStatus = async (origin: Origin) =>
  answered(await call(origin, new URL("/api/skills", origin.base), "GET"), skillsOf, "Skills");

export const syncSkills = async (origin: Origin, source: SkillSource) =>
  answered(
    await call(origin, new URL("/api/skills/sync", origin.base), "POST", JSON.stringify(source)),
    skillsOf,
    "Skills sync",
  );

export const readInstructions = async (origin: Origin) =>
  answered(
    await call(origin, new URL("/api/instructions", origin.base), "GET"),
    instructionsOf,
    "Instructions",
  );

export const saveInstructions = async (origin: Origin, text: string) =>
  answered(
    await call(origin, new URL("/api/instructions", origin.base), "PUT", JSON.stringify({ text })),
    instructionsOf,
    "Instructions",
  );

export const patchSessionIdentity = async (
  origin: Origin,
  id: string,
  patch: typeof SessionIdentity.Type,
) =>
  answered(
    await call(
      origin,
      new URL(`/api/sessions/${encodeURIComponent(id)}`, origin.base),
      "PATCH",
      JSON.stringify(patch),
    ),
    rowOf,
    "Edit session",
  );

export const readPreferences = async (origin: Origin) =>
  answered(
    await call(origin, new URL("/api/preferences", origin.base), "GET"),
    preferencesOf,
    "Preferences",
  );

export const savePreferences = async (origin: Origin, preferences: typeof Preferences.Type) =>
  answered(
    await call(
      origin,
      new URL("/api/preferences", origin.base),
      "PUT",
      JSON.stringify(preferences),
    ),
    preferencesOf,
    "Preferences",
  );

export const listRunners = async (origin: Origin) =>
  answered(await call(origin, new URL("/api/runners", origin.base), "GET"), runnersOf, "Runners");

export const newRunnerCode = async (origin: Origin) =>
  answered(
    await call(origin, new URL("/api/runners/codes", origin.base), "POST", "{}"),
    codeOf,
    "Pair runner",
  );

export const revokeRunner = async (origin: Origin, name: string) =>
  answered(
    await call(origin, new URL(`/api/runners/${encodeURIComponent(name)}`, origin.base), "DELETE"),
    () => Option.some(true),
    "Revoke runner",
  );

const mcpOf = Schema.decodeUnknownOption(Schema.fromJsonString(McpServers));

const mcp = async (origin: Origin, path: string, method: string, body?: string) =>
  answered(await call(origin, new URL(path, origin.base), method, body), mcpOf, "MCP servers");

export const mcpServers = async (origin: Origin) => mcp(origin, "/api/mcp/servers", "GET");

export const addMcpServer = async (origin: Origin, server: AddMcpServer) =>
  mcp(origin, "/api/mcp/servers", "POST", JSON.stringify(server));

export const syncMcpServer = async (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}/sync`, "POST", "{}");

export const removeMcpServer = async (origin: Origin, name: string) =>
  mcp(origin, `/api/mcp/servers/${encodeURIComponent(name)}`, "DELETE");

const boxRowOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxRow));

const boxStatusOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxStatus));

const boxExecOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxExecResult));

const boxServeOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxServeResult));

const boxFetchOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxFetchResult));

const boxSqlOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxSqlResult));

const boxAppLinkOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxAppLink));

const boxFollowersOf = Schema.decodeUnknownOption(Schema.fromJsonString(BoxFollowers));

const deletedOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ deleted: Schema.Boolean })),
);

export const updateBox = async (origin: Origin, id: string, input: UpdateBoxBody) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}`, origin.base),
      "PATCH",
      JSON.stringify(input),
    ),
    boxRowOf,
    "Update box",
  );

export const deleteBox = async (origin: Origin, id: string) =>
  answered(
    await call(origin, new URL(`/api/boxes/${encodeURIComponent(id)}`, origin.base), "DELETE"),
    deletedOf,
    "Delete box",
  );

export const boxStatus = async (origin: Origin, id: string) =>
  answered(
    await call(origin, new URL(`/api/boxes/${encodeURIComponent(id)}/status`, origin.base), "GET"),
    boxStatusOf,
    "Box status",
  );

export const boxFollowers = async (origin: Origin, id: string) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/followers`, origin.base),
      "GET",
    ),
    boxFollowersOf,
    "Box followers",
  );

export const removeBoxFollower = async (origin: Origin, id: string, session: string) =>
  answered(
    await call(
      origin,
      new URL(
        `/api/boxes/${encodeURIComponent(id)}/followers/${encodeURIComponent(session)}`,
        origin.base,
      ),
      "DELETE",
    ),
    boxFollowersOf,
    "Remove Box follower",
  );

export const boxExec = async (origin: Origin, id: string, command: string, cwd?: string) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/exec`, origin.base),
      "POST",
      JSON.stringify({ command, cwd }),
    ),
    boxExecOf,
    "Box exec",
  );

export const boxServe = async (origin: Origin, id: string, input: BoxServeBody) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/serve`, origin.base),
      "POST",
      JSON.stringify(input),
    ),
    boxServeOf,
    "Box serve",
  );

export const boxStop = async (origin: Origin, id: string, port: number) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/stop/${port}`, origin.base),
      "POST",
      "{}",
    ),
    boxStatusOf,
    "Box stop",
  );

export const boxFetch = async (origin: Origin, id: string, input: BoxFetchBody) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/fetch`, origin.base),
      "POST",
      JSON.stringify(input),
    ),
    boxFetchOf,
    "Box fetch",
  );

export const boxSql = async (
  origin: Origin,
  id: string,
  sql: string,
  params: ReadonlyArray<string | number | null> = [],
) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/sql`, origin.base),
      "POST",
      JSON.stringify({ sql, params }),
    ),
    boxSqlOf,
    "Box SQL",
  );

export const boxPreviewLink = async (origin: Origin, id: string, port: number) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/preview-link/${port}`, origin.base),
      "POST",
      "{}",
    ),
    previewLinkOf,
    "Box preview",
  );

export const boxAppLink = async (origin: Origin, id: string) =>
  answered(
    await call(
      origin,
      new URL(`/api/boxes/${encodeURIComponent(id)}/app-link`, origin.base),
      "POST",
      "{}",
    ),
    boxAppLinkOf,
    "Box app",
  );

export const startPreview = async (endpoint: Endpoint, input: BoxServeBody = {}) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, "preview-start"), "POST", JSON.stringify(input)),
    previewLinkOf,
    "Start preview",
  );

export const runSetup = async (endpoint: Endpoint) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, "setup"), "POST", "{}"),
    sandboxOf,
    "Run setup",
  );

export const stopPreview = async (endpoint: Endpoint, port: number) =>
  answered(
    await call(endpoint, sessionUrl(endpoint, `preview-stop/${port}`), "POST", "{}"),
    sandboxOf,
    "Stop preview",
  );

export const deskView = async (origin: Origin) =>
  answered(await call(origin, new URL(DESK_PATH, origin.base), "GET"), deskOf, "Desk");

export const answerAsk = async (endpoint: Endpoint, ask: AnswerBody, key: string) => {
  const url = sessionUrl(endpoint, "answer");

  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...endpoint.headers,
      accept: "application/json",
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify(ask),
    credentials: "same-origin",
    cache: "no-store",
  });

  const moved = response.status === 409 ? movedOf(await response.clone().text()) : Option.none();

  return Option.isSome(moved)
    ? ({ sent: false, ...moved.value } as const)
    : ({ sent: true, receipt: await answered(response, receiptOf, "Answer") } as const);
};

export const sendFeedback = async (origin: Origin, feedback: FeedbackBody) =>
  answered(
    await call(origin, new URL(DESK_FEEDBACK_PATH, origin.base), "POST", JSON.stringify(feedback)),
    okOf,
    "Feedback",
  );

const visualOf = Schema.decodeUnknownOption(VisualSource);

const htmlOf = Schema.decodeUnknownOption(HtmlSource);

export const visualSource = async (origin: Origin, session: string, rev: number) =>
  answered(
    await fetch(new URL(visualPath(session, rev), origin.base), {
      headers: { ...origin.headers, accept: "text/plain" },
      credentials: "same-origin",
    }),
    visualOf,
    "Chart",
  );

export const htmlSource = async (origin: Origin, session: string, rev: number) =>
  answered(
    await fetch(new URL(htmlPath(session, rev), origin.base), {
      headers: { ...origin.headers, accept: "text/plain" },
      credentials: "same-origin",
    }),
    htmlOf,
    "Preview",
  );

export const dismissBrief = async (origin: Origin, id: string) =>
  answered(
    await call(origin, new URL(DESK_DISMISS_PATH, origin.base), "POST", JSON.stringify({ id })),
    okOf,
    "Dismiss",
  );
