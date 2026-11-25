import { WorkerEntrypoint } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { OWNER } from "../home/object.ts";
import { checkToken } from "../home/vault.ts";
import { sameRepo } from "../protocol/repo.ts";
import type { AttachRequest } from "../protocol/session.ts";
import { GIT_HOST } from "../session/root.ts";
import type { ShipFailure } from "../session/state.ts";
import { attach, markReady, mergePull, pullDiff, pullStatus } from "./pull.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { Failed, Target } from "./pull.ts";

export type Login = { readonly repo: string | null; readonly token: string | null };

export type Opened =
  | { readonly ok: true; readonly number: number; readonly url: string; readonly head: string }
  | { readonly ok: false; readonly reason: typeof ShipFailure.Type };

const PATH =
  /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/u;

const HOSTS = new Set(["github.com", GIT_HOST]);

const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);

const FORWARDED = ["accept", "content-encoding", "content-type", "git-protocol", "user-agent"];

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

const COMMAND = /^([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) (\S+)\n?$/u;

const DELETED = /^0+$/u;

const API = "https://api.github.com";

export const branchOf = (session: string) => `raiden/${session}`;

const refuse = (status: number, text: string) => new Response(`${text}\n`, { status });

export const onlyRef = (body: Uint8Array, ref: string) => {
  const text = new TextDecoder("latin1");
  let offset = 0;
  let commands = 0;

  while (offset + 4 <= body.length) {
    const size = text.decode(body.subarray(offset, offset + 4));

    if (!/^[0-9a-f]{4}$/u.test(size)) {
      return false;
    }

    const length = Number.parseInt(size, 16);

    if (length === 0) {
      return commands === 1;
    }

    if (length < 4 || offset + length > body.length) {
      return false;
    }

    const line = text.decode(body.subarray(offset + 4, offset + length)).split("\0")[0] ?? "";

    offset += length;

    if (line.startsWith("shallow ")) {
      if (!OID.test(line.slice("shallow ".length).replace(/\n$/u, ""))) {
        return false;
      }

      continue;
    }

    const [, old = "", next = "", name] = COMMAND.exec(line) ?? [];

    commands += 1;

    if (name !== ref || old.length !== next.length || DELETED.test(next)) {
      return false;
    }
  }

  return false;
};

export const forwarded = (incoming: Headers, token: string) => {
  const headers = new Headers();

  for (const name of FORWARDED) {
    const value = incoming.get(name);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  headers.set("authorization", `Basic ${btoa(`x-access-token:${token}`)}`);

  return headers;
};

const rateLimited = (headers: Headers) =>
  headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0";

export const proxyGit = async (
  request: Request,
  session: string,
  login: Login,
  pushing: () => Promise<boolean>,
) => {
  const url = new URL(request.url);

  const [, repo, route] = PATH.exec(url.pathname) ?? [];

  if (!HOSTS.has(url.hostname) || repo === undefined || route === undefined) {
    return refuse(404, "Not a git route");
  }

  if (login.repo === null || !sameRepo(login.repo, repo)) {
    return refuse(403, `This session reaches only its own repo, not ${repo}`);
  }

  const service = route === "info/refs" ? url.searchParams.get("service") : route;

  if (
    service === null ||
    !SERVICES.has(service) ||
    request.method !== (route === "info/refs" ? "GET" : "POST")
  ) {
    return refuse(403, "Forbidden");
  }

  let body: BodyInit | null = request.body;

  if (route === "git-receive-pack") {
    if (request.headers.has("content-encoding")) {
      return refuse(403, "A compressed push can't be checked");
    }

    const bytes = new Uint8Array(await request.arrayBuffer());

    if (!onlyRef(bytes, `refs/heads/${branchOf(session)}`)) {
      return refuse(403, `This session pushes only to ${branchOf(session)}`);
    }

    if (!(await pushing())) {
      return refuse(403, "raiden pushes when the session ships; use the ship tool");
    }

    body = bytes;
  }

  if (login.token === null) {
    return refuse(401, "No GitHub token is set");
  }

  const headers = forwarded(request.headers, login.token);

  const answer = await fetch(`https://github.com/${login.repo}.git/${route}${url.search}`, {
    method: request.method,
    headers,
    body,
    redirect: "manual",
  });

  if (answer.status === 403 && rateLimited(answer.headers)) {
    await answer.body?.cancel();

    return refuse(429, "GitHub rate limit");
  }

  return answer;
};

const Pull = Schema.Struct({
  number: Schema.Number,
  html_url: Schema.String,
  head: Schema.Struct({ sha: Schema.String }),
  title: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const pullsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Pull)));

const pullOf = Schema.decodeUnknownOption(Schema.fromJsonString(Pull));

const failure = (answer: Response) => {
  if (answer.status === 429 || (answer.status === 403 && rateLimited(answer.headers))) {
    return { ok: false, reason: "rate_limited" } satisfies Opened;
  }

  if (answer.status === 401 || answer.status === 403 || answer.status === 404) {
    return { ok: false, reason: "refused" } satisfies Opened;
  }

  return { ok: false, reason: answer.status === 422 ? "rejected" : "error" } satisfies Opened;
};

const opened = (pull: typeof Pull.Type) =>
  ({ ok: true, number: pull.number, url: pull.html_url, head: pull.head.sha }) satisfies Opened;

export type PullRequest = {
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly was?: string | undefined;
  readonly reword?: boolean;
};

export const wordsDigest = async (title: string, body: string) => {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([title.trim(), body.replaceAll("\r\n", "\n").trim()])),
  );

  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const openPull = async (
  send: Fetch,
  session: string,
  login: Login,
  request: PullRequest,
) => {
  if (login.repo === null || login.token === null) {
    return { ok: false, reason: "refused" } satisfies Opened;
  }

  const { repo } = login;

  const headers = {
    authorization: `Bearer ${login.token}`,
    accept: "application/vnd.github+json",
    "user-agent": "raiden",
    "x-github-api-version": "2022-11-28",
  };

  const owner = repo.split("/")[0] ?? "";

  const listed = await send(
    `${API}/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branchOf(session)}`)}`,
    { headers },
  );

  if (!listed.ok) {
    return failure(listed);
  }

  const [open] = Option.getOrElse(pullsOf(await listed.text()), () => []);

  if (open !== undefined) {
    if (
      request.was !== undefined &&
      open.title !== undefined &&
      (await wordsDigest(open.title, open.body ?? "")) === request.was
    ) {
      const reworded = await send(`${API}/repos/${repo}/pulls/${open.number}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title: request.title, body: request.body }),
      }).catch(() => undefined);

      await reworded?.body?.cancel();
    }

    return opened(open);
  }

  if (request.reword === true) {
    return { ok: false, reason: "rejected" } satisfies Opened;
  }

  const created = await send(`${API}/repos/${repo}/pulls`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: request.title,
      body: request.body,
      head: branchOf(session),
      base: request.base,
    }),
  });

  if (!created.ok) {
    return failure(created);
  }

  return Option.match(pullOf(await created.text()), {
    onNone: () => ({ ok: false, reason: "error" }) satisfies Opened,
    onSome: opened,
  });
};

const unbound = { ok: false, status: 404, message: "Not found" } satisfies Failed;

export class GithubProxy extends WorkerEntrypoint<Env, Partial<{ session: string }>> {
  async #login(session: string) {
    return this.env.Home.getByName(OWNER).tokenForProxy(session);
  }

  override async fetch(request: Request) {
    const { session } = this.ctx.props;

    if (session === undefined) {
      return refuse(404, "Not found");
    }

    const login = await this.#login(session);

    const answer = await proxyGit(request, session, login, async () =>
      this.env.Session.getByName(session).pushing(),
    );

    if (answer.status === 401 && login.token !== null && (await checkToken(login.token)) === 401) {
      await this.env.Home.getByName(OWNER).refused(login.token);
    }

    return answer;
  }

  async openPull(request: PullRequest) {
    const { session } = this.ctx.props;

    if (session === undefined) {
      return { ok: false, reason: "refused" } satisfies Opened;
    }

    return openPull(
      async (input, init) => fetch(input, init),
      session,
      await this.#login(session),
      request,
    );
  }

  async #target() {
    const { session } = this.ctx.props;

    if (session === undefined) {
      return undefined;
    }

    const target = {
      fetch: async (input, init) => fetch(input, init),
      login: await this.#login(session),
      branch: branchOf(session),
    } satisfies Target;

    return { session, target };
  }

  async pullStatus(number: number) {
    const bound = await this.#target();

    return bound === undefined ? unbound : pullStatus(bound.target, number);
  }

  async pullDiff(number: number) {
    const bound = await this.#target();

    return bound === undefined ? unbound : pullDiff(bound.target, number);
  }

  async markReady(number: number) {
    const bound = await this.#target();

    return bound === undefined ? unbound : markReady(bound.target, number);
  }

  async mergePull(number: number, head: string) {
    const bound = await this.#target();

    return bound === undefined ? unbound : mergePull(bound.target, number, head);
  }

  async attach(number: number, request: AttachRequest) {
    const bound = await this.#target();

    return bound === undefined
      ? unbound
      : attach(bound.target, this.env.FILES, bound.session, number, request);
  }
}
