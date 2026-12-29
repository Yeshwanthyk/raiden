import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { arrayBuffer } from "node:stream/consumers";
import { Schema } from "effect";

const OWNED = /^scripted\/[^/]+$/u;

const ROUTE =
  /^\/(?<name>[^/]+\/[^/]+?)\.git\/(?<route>info\/refs|git-upload-pack|git-receive-pack)$/u;

const EMPTY = "scripted/empty-";

const BROKEN = 503;

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }));

export const DIR = mkdtempSync(join(tmpdir(), "raiden-tests-"));

process.on("exit", () => rmSync(DIR, { recursive: true, force: true }));

const GIT_DIR = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim();

export const GIT_ENV = {
  PATH: [GIT_DIR, process.env["PATH"]].join(delimiter),
  HOME: join(DIR, "home"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "seed",
  GIT_AUTHOR_EMAIL: "seed@example.com",
  GIT_COMMITTER_NAME: "seed",
  GIT_COMMITTER_EMAIL: "seed@example.com",
};

const git = (args: ReadonlyArray<string>, input = "") => {
  const done = spawnSync("git", [...args], { env: GIT_ENV, input, encoding: "utf8" });

  if (done.status !== 0) {
    throw new Error(done.stderr);
  }

  return done.stdout.trim();
};

const bare = (name: string) => join(DIR, "origin", `${name}.git`);

const built = (at: string, seeded: boolean) => {
  git(["init", "-q", "--bare", "-b", "main", at]);

  for (const key of [
    "http.receivepack",
    "uploadpack.allowFilter",
    "uploadpack.allowAnySHA1InWant",
  ]) {
    git(["-C", at, "config", key, "true"]);
  }

  if (seeded) {
    const blob = git(["-C", at, "hash-object", "-w", "--stdin"], "# seeded\n");

    const tree = git(["-C", at, "mktree"], `100644 blob ${blob}\tREADME.md\n`);

    git(["-C", at, "update-ref", "refs/heads/main", git(["-C", at, "commit-tree", tree], "seed")]);
  }
};

const repoOf = (name: string) => {
  const at = bare(name);

  if (!existsSync(at)) {
    const seeded = !name.startsWith(EMPTY);

    const template = join(DIR, "template", seeded ? "seeded" : "empty");

    if (!existsSync(template)) {
      built(template, seeded);
    }

    cpSync(template, at, { recursive: true });
  }

  return at;
};

export const refsOf = (name: string) =>
  git(["-C", repoOf(name), "for-each-ref", "--format=%(refname) %(objectname)"])
    .split("\n")
    .flatMap((line) => {
      const [ref, oid] = line.split(" ");

      return ref === undefined || oid === undefined ? [] : [{ ref, oid }];
    });

const header = (head: string, name: string) =>
  head
    .split("\r\n")
    .find((line) => line.toLowerCase().startsWith(`${name}:`))
    ?.slice(name.length + 1)
    .trim();

const backend = async (request: IncomingMessage, url: URL, name: string, route: string) => {
  const child = spawn("git", ["http-backend"], {
    env: {
      ...GIT_ENV,
      GIT_PROJECT_ROOT: join(DIR, "origin"),
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: `/${name}.git/${route}`,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method ?? "GET",
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
      GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
    },
  });

  request.pipe(child.stdin);

  return new Uint8Array(await arrayBuffer(child.stdout));
};

export type Origin = {
  readonly cloning: (name: string) => Promise<void>;
  readonly fails: (name: string) => boolean;
  readonly landed: (name: string) => void;
};

const answer = async (origin: Origin, request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", "http://github.internal");

  const { name = "", route = "" } = ROUTE.exec(url.pathname)?.groups ?? {};

  if (!OWNED.test(name)) {
    response.writeHead(404, { "content-type": "text/plain" }).end("Repository not found.\n");

    return;
  }

  repoOf(name);

  if (route === "info/refs" && url.searchParams.get("service") === "git-upload-pack") {
    await origin.cloning(name);
  }

  if (route === "git-receive-pack" && origin.fails(name)) {
    response.writeHead(BROKEN).end();

    return;
  }

  const out = await backend(request, url, name, route);

  const text = new TextDecoder("latin1").decode(out);

  const end = text.indexOf("\r\n\r\n");

  const head = text.slice(0, end);

  response
    .writeHead(Number(header(head, "status")?.split(" ")[0] ?? "200"), {
      "content-type": header(head, "content-type") ?? "text/plain",
    })
    .end(out.subarray(end + 4));

  if (route === "git-receive-pack") {
    origin.landed(name);
  }
};

export const serveOrigin = async (origin: Origin) => {
  const server = createServer((request, response) => void answer(origin, request, response));

  const listening = Promise.withResolvers<number>();

  server.unref();
  server.listen(0, "127.0.0.1", () => {
    const at = server.address();

    listening.resolve(portOf(at).port);
  });

  return listening.promise;
};
