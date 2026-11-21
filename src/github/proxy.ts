import { WorkerEntrypoint } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { OWNER } from "../home/object.ts";
import { checkToken } from "../home/vault.ts";
import type { ShipFailure } from "../session/state.ts";

export type Login = { readonly repo: string | null; readonly token: string | null };

export type Opened =
  | { readonly ok: true; readonly number: number; readonly url: string; readonly head: string }
  | { readonly ok: false; readonly reason: typeof ShipFailure.Type };

const PATH =
  /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/u;

const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);

const DROPPED = [
  "host",
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "x-github-token",
  "x-forwarded-for",
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
];

const DELETED = /^0{40}$/u;

const API = "https://api.github.com";

export const branchOf = (session: string) => `raiden/${session}`;

const refuse = (status: number, text: string) => new Response(`${text}\n`, { status });

export const onlyRef = (body: Uint8Array, ref: string) => {
  const text = new TextDecoder("latin1");
  let offset = 0;

  while (offset + 4 <= body.length) {
    const size = text.decode(body.subarray(offset, offset + 4));

    if (!/^[0-9a-f]{4}$/u.test(size)) {
      return false;
    }

    const length = Number.parseInt(size, 16);

    if (length === 0) {
      return true;
    }

    if (length < 4 || offset + length > body.length) {
      return false;
    }

    const line = text.decode(body.subarray(offset + 4, offset + length)).split("\0")[0] ?? "";

    offset += length;

    if (line.startsWith("shallow ")) {
      continue;
    }

    const [, next, name] = line.trimEnd().split(" ");

    if (name !== ref || next === undefined || DELETED.test(next)) {
      return false;
    }
  }

  return false;
};

const rateLimited = (headers: Headers) =>
  headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0";

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

export const proxyGit = async (request: Request, session: string, login: Login) => {
  const url = new URL(request.url);

  const [, repo, route] = PATH.exec(url.pathname) ?? [];

  if (url.hostname !== "github.com" || repo === undefined || route === undefined) {
    return refuse(404, "Not a git route");
  }

  if (login.repo === null || !same(login.repo, repo)) {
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

    body = bytes;
  }

  if (login.token === null) {
    return refuse(401, "No GitHub token is set");
  }

  const headers = new Headers(request.headers);

  for (const name of DROPPED) {
    headers.delete(name);
  }

  headers.set("authorization", `Basic ${btoa(`x-access-token:${login.token}`)}`);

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
});

const pullsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Pull)));

const pullOf = Schema.decodeUnknownOption(Schema.fromJsonString(Pull));

const repoOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ default_branch: Schema.String })),
);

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

export const openPull = async (session: string, login: Login, title: string, body: string) => {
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

  const listed = await fetch(
    `${API}/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branchOf(session)}`)}`,
    { headers },
  );

  if (!listed.ok) {
    return failure(listed);
  }

  const [open] = Option.getOrElse(pullsOf(await listed.text()), () => []);

  if (open !== undefined) {
    return opened(open);
  }

  const described = await fetch(`${API}/repos/${repo}`, { headers });

  if (!described.ok) {
    return failure(described);
  }

  const base = repoOf(await described.text());

  if (Option.isNone(base)) {
    return { ok: false, reason: "error" } satisfies Opened;
  }

  const created = await fetch(`${API}/repos/${repo}/pulls`, {
    method: "POST",
    headers,
    body: JSON.stringify({ title, body, head: branchOf(session), base: base.value.default_branch }),
  });

  if (!created.ok) {
    return failure(created);
  }

  return Option.match(pullOf(await created.text()), {
    onNone: () => ({ ok: false, reason: "error" }) satisfies Opened,
    onSome: opened,
  });
};

export class GithubProxy extends WorkerEntrypoint<Env, Partial<{ session: string }>> {
  async #login(session: string) {
    return this.env.Home.getByName(OWNER).github(session);
  }

  override async fetch(request: Request) {
    const { session } = this.ctx.props;

    if (session === undefined) {
      return refuse(404, "Not found");
    }

    const login = await this.#login(session);

    const answer = await proxyGit(request, session, login);

    if (answer.status === 401 && login.token !== null && (await checkToken(login.token)) === 401) {
      await this.env.Home.getByName(OWNER).refused();
    }

    return answer;
  }

  async openPull(title: string, body: string) {
    const { session } = this.ctx.props;

    if (session === undefined) {
      return { ok: false, reason: "refused" } satisfies Opened;
    }

    return openPull(session, await this.#login(session), title, body);
  }
}
