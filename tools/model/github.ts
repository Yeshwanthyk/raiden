import { Option, Schema } from "effect";
import type { PullNode } from "../../src/github/pull.ts";
import { refsOf } from "../sandbox/origin.ts";

export const CONTROL_HOST = "github.raiden.test";

const OWNED = "scripted/";

const ZERO = "0".repeat(40);

const decoder = new TextDecoder("latin1");

const Staged = Schema.Struct({
  hold: Schema.optionalKey(Schema.Literals(["create", "status", "clone", "commit"])),
  failPushes: Schema.optionalKey(Schema.Number),
  open: Schema.optionalKey(Schema.Struct({ branch: Schema.String, head: Schema.String })),
  node: Schema.optionalKey(
    Schema.Struct({
      state: Schema.optionalKey(Schema.String),
      isDraft: Schema.optionalKey(Schema.Boolean),
      merged: Schema.optionalKey(Schema.Boolean),
      title: Schema.optionalKey(Schema.String),
      headRefOid: Schema.optionalKey(Schema.String),
      headRepository: Schema.optionalKey(
        Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
      ),
      mergeable: Schema.optionalKey(Schema.String),
      mergeStateStatus: Schema.optionalKey(Schema.String),
      check: Schema.optionalKey(
        Schema.Struct({
          name: Schema.String,
          status: Schema.String,
          conclusion: Schema.NullOr(Schema.String),
        }),
      ),
      comment: Schema.optionalKey(
        Schema.Struct({
          id: Schema.String,
          login: Schema.String,
          body: Schema.String,
          at: Schema.String,
        }),
      ),
    }),
  ),
});

type Staged = typeof Staged.Type;

const stagedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Staged));

const Asked = Schema.Struct({
  variables: Schema.Struct({ owner: Schema.String, name: Schema.String, number: Schema.Number }),
});

const askedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Asked));

const Worded = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  head: Schema.optionalKey(Schema.String),
});

const wordedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Worded));

const shaOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ sha: Schema.String })),
);

type Repo = {
  readonly refs: Map<string, string>;
  readonly pulls: Map<number, PullNode>;
  readonly calls: Array<string>;
  hold: Staged["hold"];
  failPushes: number;
  release: () => void;
};

const repos = new Map<string, Repo>();

const repoOf = (name: string) => {
  const found = repos.get(name);

  if (found !== undefined) {
    return found;
  }

  const made: Repo = {
    refs: new Map(),
    pulls: new Map(),
    calls: [],
    hold: undefined,
    failPushes: 0,
    release: () => undefined,
  };

  repos.set(name, made);

  return made;
};

const nodeOf = (repo: string, number: number, branch: string, head: string) =>
  ({
    id: `PR_${number}`,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title: "Seeded title",
    body: "Seeded body",
    state: "OPEN",
    isDraft: false,
    merged: false,
    headRefName: branch,
    headRefOid: head,
    baseRefName: "main",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    updatedAt: "2026-11-24T00:00:00Z",
    headRepository: { nameWithOwner: repo },
    author: { login: "scripted", avatarUrl: "https://avatars.example/scripted" },
    bodyHTML: "<p>Seeded body</p>",
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    createdAt: "2026-11-23T00:00:00Z",
    closedAt: null,
    labels: { nodes: [] },
    reviewRequests: { nodes: [] },
    latestReviews: { nodes: [] },
    history: { totalCount: 0, nodes: [] },
    comments: { nodes: [] },
    reviews: { nodes: [] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: "SUCCESS",
              contexts: {
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "test",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                    detailsUrl: null,
                  },
                ],
              },
            },
          },
        },
      ],
    },
    reviewThreads: { nodes: [] },
  }) satisfies PullNode;

const ROLLUP: ReadonlyMap<string | null, string> = new Map([
  ["SUCCESS", "SUCCESS"],
  ["FAILURE", "FAILURE"],
]);

const checksOf = (check: NonNullable<NonNullable<Staged["node"]>["check"]>) =>
  ({
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            state: ROLLUP.get(check.conclusion) ?? "PENDING",
            contexts: { nodes: [{ __typename: "CheckRun", ...check, detailsUrl: null }] },
          },
        },
      },
    ],
  }) satisfies PullNode["commits"];

const commentOf = ({
  id,
  login,
  body,
  at,
}: NonNullable<NonNullable<Staged["node"]>["comment"]>) => ({
  id,
  author: { login, avatarUrl: `https://avatars.example/${login}` },
  body,
  bodyHTML: body,
  url: `https://github.com/comment/${id}`,
  createdAt: at,
});

const open = (repo: string, branch: string, head: string) => {
  const { pulls } = repoOf(repo);

  const pull = nodeOf(repo, pulls.size + 1, branch, head);

  pulls.set(pull.number, pull);

  return pull;
};

const held = async (repo: Repo, what: NonNullable<Staged["hold"]>) => {
  if (repo.hold === what) {
    repo.calls.push(`${what} held`);
    await new Promise<void>((resolve) => {
      const others = repo.release;

      repo.release = () => {
        others();
        resolve();
      };
    });
  }
};

const control = (name: string, method: string, text: string) => {
  const repo = repoOf(name);

  if (method === "POST") {
    const staged = Option.getOrThrow(stagedOf(text));

    repo.hold = staged.hold;
    repo.failPushes = staged.failPushes ?? 0;

    if (staged.hold === undefined) {
      repo.release();
    }

    if (staged.open !== undefined) {
      repo.refs.set(`refs/heads/${staged.open.branch}`, staged.open.head);
      open(name, staged.open.branch, staged.open.head);
    }

    const last = [...repo.pulls.values()].at(-1);

    if (last !== undefined && staged.node !== undefined) {
      const { check, comment, ...node } = staged.node;

      const commits = check === undefined ? last.commits : checksOf(check);

      const comments =
        comment === undefined
          ? last.comments
          : { nodes: [...last.comments.nodes, commentOf(comment)] };

      repo.pulls.set(last.number, { ...last, ...node, commits, comments });
    }
  }

  return Response.json({
    refs: Object.fromEntries(repo.refs),
    calls: repo.calls,
    pulls: [...repo.pulls.values()].map(({ number, title, body, merged, headRefOid }) => ({
      number,
      title,
      body,
      merged,
      head: headRefOid,
    })),
  });
};

export const pushes = {
  cloning: async (name: string) => held(repoOf(name), "clone"),
  fails: (name: string) => {
    const repo = repoOf(name);

    if (repo.failPushes === 0) {
      return false;
    }

    repo.failPushes -= 1;
    repo.calls.push("push failed");

    return true;
  },
  landed: (name: string) => {
    const repo = repoOf(name);

    for (const { ref, oid } of refsOf(name)) {
      if (ref.startsWith("refs/heads/raiden/") && repo.refs.get(ref) !== oid) {
        repo.refs.set(ref, oid);
        repo.calls.push(`push ${ref}`);

        for (const [number, pull] of repo.pulls) {
          if (!pull.merged && ref === `refs/heads/${pull.headRefName}`) {
            repo.pulls.set(number, { ...pull, headRefOid: oid });
          }
        }
      }
    }
  },
};

const rest = ({ number, url, headRefOid, title, body }: PullNode) => ({
  number,
  html_url: url,
  head: { sha: headRefOid },
  title,
  body,
});

const refused = (status: number, message: string) => Response.json({ message }, { status });

const create = async (name: string, text: string) => {
  const repo = repoOf(name);

  const { title, body, head = "" } = Option.getOrThrow(wordedOf(text));

  repo.calls.push("create");

  if ([...repo.pulls.values()].some((each) => each.headRefName === head && each.state === "OPEN")) {
    return refused(422, "A pull request already exists");
  }

  const pull = {
    ...open(name, head, repo.refs.get(`refs/heads/${head}`) ?? ZERO),
    title,
    body,
  } satisfies PullNode;

  repo.pulls.set(pull.number, pull);
  await held(repo, "create");

  return Response.json(rest(pull), { status: 201 });
};

const merge = (repo: Repo, pull: PullNode, text: string) => {
  repo.calls.push("merge");

  if (Option.getOrUndefined(shaOf(text))?.sha !== pull.headRefOid) {
    return refused(409, "Head branch was modified");
  }

  repo.pulls.set(pull.number, { ...pull, merged: true, state: "MERGED" });

  return Response.json({ merged: true });
};

const reword = (repo: Repo, pull: PullNode, text: string) => {
  const { title, body } = Option.getOrThrow(wordedOf(text));

  repo.calls.push("reword");
  repo.pulls.set(pull.number, { ...pull, title, body });

  return Response.json(rest({ ...pull, title, body }));
};

const pulls = async (name: string, route: string, url: URL, method: string, text: string) => {
  const repo = repoOf(name);

  if (route === "") {
    const branch = url.searchParams.get("head")?.split(":")[1];

    return method === "POST"
      ? create(name, text)
      : Response.json(
          [...repo.pulls.values()].flatMap((each) =>
            each.headRefName === branch && each.state === "OPEN" ? [rest(each)] : [],
          ),
        );
  }

  const [, number = "", act] = route.split("/");

  const pull = repo.pulls.get(Number(number));

  if (pull === undefined) {
    return refused(404, "Not Found");
  }

  return act === "merge" ? merge(repo, pull, text) : reword(repo, pull, text);
};

const status = async (text: string) => {
  const { owner, name, number } = Option.getOrThrow(askedOf(text)).variables;

  const full = `${owner}/${name}`;

  if (!full.startsWith(OWNED)) {
    return undefined;
  }

  await held(repoOf(full), "status");

  return Response.json({
    data: {
      repository: {
        databaseId: 1,
        nameWithOwner: full,
        viewerPermission: "WRITE",
        defaultBranchRef: { name: "main" },
        pullRequest: repoOf(full).pulls.get(number) ?? null,
      },
    },
  });
};

type Call = {
  readonly url: string;
  readonly method: string;
  readonly headers: Iterable<readonly [string, string]>;
  readonly body: ArrayBuffer;
};

const PULLS = /^\/repos\/(?<name>scripted\/[^/]+)\/pulls(?<route>.*)$/u;

const REFS = /^\/(?<name>scripted\/[^/]+?)\.git\/info\/refs$/u;

const AGENTS = /^\/repos\/(?<name>scripted\/[^/]+)\/contents\/AGENTS\.md$/u;

const COMMITS = /^\/repos\/(?<name>scripted\/[^/]+)\/commits\/(?<ref>.+)$/u;

const packet = (line: string) => `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;

const advertised = (head: string) =>
  new Response(
    `${packet("# service=git-upload-pack\n")}0000${packet(`${head} HEAD\0symref=HEAD:refs/heads/main\n`)}0000`,
  );

export const github = async ({ url: from, method, headers, body }: Call) => {
  const url = new URL(from);

  const text = decoder.decode(body);

  if (url.host === CONTROL_HOST) {
    return control(url.pathname.slice(1), method, text);
  }

  const repo = REFS.exec(url.pathname)?.groups?.["name"];

  if (url.host === "github.com" && repo !== undefined) {
    const head = refsOf(repo).find(({ ref }) => ref === "refs/heads/main")?.oid;

    if (repo.includes("github-down")) {
      return refused(503, "Unavailable");
    }

    return head === undefined ? refused(404, "Not Found") : advertised(head);
  }

  const seeded = AGENTS.exec(url.pathname)?.groups?.["name"];

  if (seeded !== undefined) {
    if (![...headers].some(([header]) => header.toLowerCase() === "user-agent")) {
      return refused(403, "Please make sure your request has a User-Agent header");
    }

    const ref = url.searchParams.get("ref");

    return seeded.includes("agents-down")
      ? refused(503, "Unavailable")
      : new Response(`Instructions of ${seeded}${ref === null ? "" : ` at ${ref}`}\n`);
  }

  const named = COMMITS.exec(url.pathname)?.groups;

  if (named !== undefined) {
    const repo = repoOf(named["name"] ?? "");

    await held(repo, "commit");

    const { refs } = repo;
    const ref = decodeURIComponent(named["ref"] ?? "");
    const sha = refs.get(`refs/heads/${ref}`) ?? [...refs.values()].find((oid) => oid === ref);

    return sha === undefined ? refused(422, "No commit found") : new Response(sha);
  }

  const { name = "", route = "" } = PULLS.exec(url.pathname)?.groups ?? {};

  if (url.host !== "api.github.com") {
    return undefined;
  }

  if (
    url.pathname === "/repos/scripted/gated/commits" &&
    method === "GET" &&
    url.search === "?per_page=1"
  ) {
    return Response.json([{ sha: "a".repeat(40) }]);
  }

  if (url.pathname === "/user/repos") {
    return refused(401, "Bad credentials");
  }

  return url.pathname === "/graphql"
    ? status(text)
    : name === ""
      ? undefined
      : pulls(name, route, url, method, text);
};
