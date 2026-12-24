import { WorkerEntrypoint } from "cloudflare:workers";
import { OWNER } from "../home/object.ts";
import { checkToken } from "../home/vault.ts";
import { sameRepo } from "../protocol/repo.ts";
import type { AttachRequest } from "../protocol/session.ts";
import { API_HOST, GIT_HOST } from "../session/root.ts";
import { attach, pullDiff, pullStatus } from "./pull.ts";
import type { Failed, Target } from "./pull.ts";

export type Login = { readonly repo: string | null; readonly token: string | null };

const PATH =
  /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/u;

const HOSTS = new Set(["github.com", GIT_HOST]);

const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);

const FORWARDED = ["accept", "content-encoding", "content-type", "git-protocol", "user-agent"];

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

const COMMAND = /^([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) (\S+)\n?$/u;

const DROPPED = ["authorization", "cookie", "host", "content-length"];

const REPO_ROUTE = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/u;

export const branchOf = (session: string) => `raiden/${session}`;

const refuse = (status: number, text: string) => new Response(`${text}\n`, { status });

export const pushedRefs = (body: Uint8Array) => {
  const text = new TextDecoder("latin1");
  const refs: Array<string> = [];
  let offset = 0;

  while (offset + 4 <= body.length) {
    const size = text.decode(body.subarray(offset, offset + 4));

    if (!/^[0-9a-f]{4}$/u.test(size)) {
      return undefined;
    }

    const length = Number.parseInt(size, 16);

    if (length === 0) {
      return refs.length > 0 ? refs : undefined;
    }

    if (length < 4 || offset + length > body.length) {
      return undefined;
    }

    const line = text.decode(body.subarray(offset + 4, offset + length)).split("\0")[0] ?? "";

    offset += length;

    if (line.startsWith("shallow ")) {
      if (!OID.test(line.slice("shallow ".length).replace(/\n$/u, ""))) {
        return undefined;
      }

      continue;
    }

    const [, old = "", next = "", name] = COMMAND.exec(line) ?? [];

    if (name === undefined || old.length !== next.length) {
      return undefined;
    }

    refs.push(name);
  }

  return undefined;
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
  login: Login,
  defaultBranch: () => Promise<string | undefined>,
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

    const refs = pushedRefs(bytes);

    if (refs === undefined) {
      return refuse(403, "This push can't be read");
    }

    const main = await defaultBranch();

    if (main === undefined || refs.includes(`refs/heads/${main}`)) {
      return refuse(
        403,
        `Push to a branch and merge a pull request; ${main ?? "the default branch"} is not pushed to directly`,
      );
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

export const guardApi = (
  method: string,
  path: string,
  repo: string | null,
  main: string | undefined,
) => {
  const [, named, rest = ""] = REPO_ROUTE.exec(path) ?? [];

  if (named === undefined || method === "GET" || method === "HEAD") {
    return undefined;
  }

  if (method === "DELETE" && (rest === "" || rest === "/")) {
    return `raiden does not delete repositories (${named})`;
  }

  const own = repo !== null && sameRepo(repo, named);

  const ref = rest.replace(/\/$/u, "");

  if (
    own &&
    (main === undefined || ref === `/git/refs/heads/${main}` || ref === `/branches/${main}/rename`)
  ) {
    return `Merge a pull request instead; raiden does not move or rename ${main ?? "the default branch"}`;
  }

  return undefined;
};

export const apiHeaders = (incoming: Headers, token: string) => {
  const headers = new Headers(incoming);

  for (const name of DROPPED) {
    headers.delete(name);
  }

  headers.set("authorization", `Bearer ${token}`);

  return headers;
};

export const proxyApi = async (
  request: Request,
  login: Login,
  defaultBranch: () => Promise<string | undefined>,
) => {
  const url = new URL(request.url);

  if (url.hostname !== API_HOST) {
    return refuse(404, "Not a GitHub API route");
  }

  const refused = guardApi(request.method, url.pathname, login.repo, await defaultBranch());

  if (refused !== undefined) {
    return refuse(403, refused);
  }

  if (login.token === null) {
    return refuse(401, "No GitHub token is set");
  }

  return fetch(`https://${API_HOST}${url.pathname}${url.search}`, {
    method: request.method,
    headers: apiHeaders(request.headers, login.token),
    body: request.method === "GET" || request.method === "HEAD" ? null : request.body,
    redirect: "manual",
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

    const defaultBranch = async () =>
      (await this.env.Session.getByName(session).defaultBranch()) ?? undefined;

    const answer =
      new URL(request.url).hostname === API_HOST
        ? await proxyApi(request, login, defaultBranch)
        : await proxyGit(request, login, defaultBranch);

    if (answer.status === 401 && login.token !== null && (await checkToken(login.token)) === 401) {
      await this.env.Home.getByName(OWNER).refused(login.token);
    }

    return answer;
  }

  async #target() {
    const { session } = this.ctx.props;

    if (session === undefined) {
      return undefined;
    }

    const target = {
      fetch: async (input, init) => fetch(input, init),
      login: await this.#login(session),
    } satisfies Target;

    return { session, target };
  }

  async pullStatus(number: number) {
    const bound = await this.#target();

    return bound === undefined ? unbound : pullStatus(bound.target, number);
  }

  async pullDiff(number: number, page = 1, head?: string) {
    const bound = await this.#target();

    return bound === undefined ? unbound : pullDiff(bound.target, number, page, head);
  }

  async attach(number: number, request: AttachRequest) {
    const bound = await this.#target();

    return bound === undefined
      ? unbound
      : attach(bound.target, this.env.FILES, bound.session, number, request);
  }
}
