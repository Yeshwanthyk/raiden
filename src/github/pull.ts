import { Option, Schema } from "effect";
import { baseType, IMAGE_TYPES, VIDEO_TYPES } from "../files/media.ts";
import { keyOf } from "../files/store.ts";
import type {
  AttachRequest,
  PrAnswer,
  PrAsset,
  PrCheck,
  PrComment,
  PrCommit,
  PrPerson,
  PrReviewer,
  PrStatus,
  PrThread,
} from "../protocol/session.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { Login } from "./proxy.ts";

export type Target = {
  readonly fetch: Fetch;
  readonly login: Login;
  readonly branch: string;
};

export type Failed = { readonly ok: false; readonly status: number; readonly message: string };

export type Answered = { readonly ok: true; readonly answer: PrAnswer } | Failed;

export const MAX_IMAGE_UPLOAD = 10 * 1024 * 1024;

export const MAX_VIDEO_UPLOAD = 100 * 1024 * 1024;

const API = "https://api.github.com";

const UPLOADS = "https://uploads.github.com/user-attachments/assets";

const WRITERS = new Set(["ADMIN", "MAINTAIN", "WRITE"]);

const failed = (status: number, message: string) =>
  ({ ok: false, status, message }) satisfies Failed;

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

const CheckRun = Schema.Struct({
  __typename: Schema.Literal("CheckRun"),
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  detailsUrl: Schema.NullOr(Schema.String),
});

const StatusContext = Schema.Struct({
  __typename: Schema.Literal("StatusContext"),
  context: Schema.String,
  state: Schema.String,
  targetUrl: Schema.NullOr(Schema.String),
});

const Actor = Schema.NullOr(Schema.Struct({ login: Schema.String, avatarUrl: Schema.String }));

const Comment = Schema.Struct({
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  body: Schema.String,
  url: Schema.String,
});

const Thread = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  comments: Schema.Struct({ nodes: Schema.Array(Comment) }),
});

const Rollup = Schema.Struct({
  state: Schema.String,
  contexts: Schema.Struct({ nodes: Schema.Array(Schema.Union([CheckRun, StatusContext])) }),
});

const Requested = Schema.NullOr(
  Schema.Struct({
    login: Schema.optional(Schema.String),
    name: Schema.optional(Schema.NullOr(Schema.String)),
    avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

const Commit = Schema.Struct({
  oid: Schema.String,
  messageHeadline: Schema.String,
  committedDate: Schema.String,
  url: Schema.String,
  author: Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
});

const Posted = Schema.Struct({
  id: Schema.String,
  author: Actor,
  body: Schema.String,
  bodyHTML: Schema.String,
  url: Schema.String,
  createdAt: Schema.String,
});

const Review = Schema.Struct({
  id: Schema.String,
  author: Actor,
  state: Schema.String,
  body: Schema.String,
  bodyHTML: Schema.String,
  url: Schema.String,
  submittedAt: Schema.NullOr(Schema.String),
});

const PullNode = Schema.Struct({
  id: Schema.String,
  number: Schema.Number,
  url: Schema.String,
  title: Schema.String,
  body: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  merged: Schema.Boolean,
  headRefName: Schema.String,
  headRefOid: Schema.String,
  baseRefName: Schema.String,
  mergeable: Schema.String,
  mergeStateStatus: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  headRepository: Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
  author: Actor,
  bodyHTML: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  createdAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
  labels: Schema.NullOr(
    Schema.Struct({ nodes: Schema.Array(Schema.Struct({ name: Schema.String })) }),
  ),
  reviewRequests: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ requestedReviewer: Requested })),
  }),
  latestReviews: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ author: Actor, state: Schema.String })),
  }),
  history: Schema.Struct({
    totalCount: Schema.Number,
    nodes: Schema.Array(Schema.Struct({ commit: Commit })),
  }),
  comments: Schema.Struct({ nodes: Schema.Array(Posted) }),
  reviews: Schema.Struct({ nodes: Schema.Array(Review) }),
  commits: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({ commit: Schema.Struct({ statusCheckRollup: Schema.NullOr(Rollup) }) }),
    ),
  }),
  reviewThreads: Schema.Struct({ nodes: Schema.Array(Thread) }),
});

export type PullNode = typeof PullNode.Type;

const Repository = Schema.Struct({
  databaseId: Schema.Number,
  nameWithOwner: Schema.String,
  viewerPermission: Schema.NullOr(Schema.String),
  defaultBranchRef: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  pullRequest: Schema.NullOr(PullNode),
});

export type Repository = typeof Repository.Type;

const statusOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Struct({ repository: Repository }) })),
);

const errorsOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ errors: Schema.Array(Schema.Struct({ message: Schema.String })) }),
  ),
);

const mutatedOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Struct({}) })),
);

const assetOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String.check(Schema.isMinLength(1)) })),
);

const messageOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ message: Schema.String })),
);

const STATUS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    databaseId
    nameWithOwner
    viewerPermission
    defaultBranchRef { name }
    pullRequest(number: $number) {
      id number url title body state isDraft merged
      headRefName headRefOid baseRefName
      mergeable mergeStateStatus reviewDecision updatedAt
      headRepository { nameWithOwner }
      author { login avatarUrl }
      bodyHTML additions deletions changedFiles createdAt closedAt
      labels(first: 20) { nodes { name } }
      reviewRequests(first: 20) {
        nodes {
          requestedReviewer {
            ... on User { login avatarUrl }
            ... on Bot { login avatarUrl }
            ... on Mannequin { login avatarUrl }
            ... on Team { name avatarUrl }
          }
        }
      }
      latestReviews(first: 20) { nodes { author { login avatarUrl } state } }
      history: commits(last: 50) {
        totalCount
        nodes { commit { oid messageHeadline committedDate url author { name } } }
      }
      comments(last: 50) {
        nodes { id author { login avatarUrl } body bodyHTML url createdAt }
      }
      reviews(last: 50) {
        nodes { id author { login avatarUrl } state body bodyHTML url submittedAt }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }
      reviewThreads(first: 100) {
        nodes {
          id isResolved path line
          comments(first: 1) { nodes { author { login } body url } }
        }
      }
    }
  }
}`;

const READY = `mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } }
}`;

const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "user-agent": "raiden",
  "x-github-api-version": "2022-11-28",
});

const rejected = async (answer: Response) => {
  const text = await answer.text();

  const said = Option.getOrUndefined(messageOf(text))?.message;

  if (
    answer.status === 429 ||
    (answer.status === 403 &&
      (answer.headers.has("retry-after") || answer.headers.get("x-ratelimit-remaining") === "0"))
  ) {
    return failed(429, "GitHub rate limit");
  }

  if (answer.status === 401) {
    return failed(401, "GitHub refused the token");
  }

  if (answer.status === 403 || answer.status === 404) {
    return failed(403, said ?? "GitHub refused the request");
  }

  return failed(
    answer.status === 422 || answer.status === 409 ? 409 : 502,
    said ?? "GitHub failed",
  );
};

const graphql = async (
  target: Target,
  token: string,
  query: string,
  variables: Readonly<Record<string, string | number>>,
) =>
  target.fetch(`${API}/graphql`, {
    method: "POST",
    headers: { ...headers(token), "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });

const stateOf = (pull: PullNode) =>
  pull.merged
    ? "merged"
    : pull.state === "CLOSED"
      ? "closed"
      : pull.isDraft
        ? "draft"
        : ("open" satisfies PrStatus["state"]);

const MERGEABLE: ReadonlyMap<string, PrStatus["mergeable"]> = new Map([
  ["MERGEABLE", "mergeable"],
  ["CONFLICTING", "conflicting"],
]);

const ROLLUP: ReadonlyMap<string, PrStatus["checksRollup"]> = new Map([
  ["SUCCESS", "success"],
  ["FAILURE", "failure"],
  ["ERROR", "failure"],
]);

const mergeableOf = (pull: PullNode) => MERGEABLE.get(pull.mergeable) ?? "unknown";

const rollupOf = (state: string | undefined) =>
  state === undefined ? "none" : (ROLLUP.get(state) ?? "pending");

const checkOf = (context: typeof CheckRun.Type | typeof StatusContext.Type) =>
  context.__typename === "CheckRun"
    ? ({
        name: context.name,
        status: context.status.toLowerCase(),
        conclusion: context.conclusion?.toLowerCase() ?? null,
        url: context.detailsUrl,
      } satisfies PrCheck)
    : ({
        name: context.context,
        status:
          context.state === "PENDING" || context.state === "EXPECTED" ? "in_progress" : "completed",
        conclusion: context.state.toLowerCase(),
        url: context.targetUrl,
      } satisfies PrCheck);

const threadOf = (thread: typeof Thread.Type) => {
  const [first] = thread.comments.nodes;

  return first === undefined
    ? []
    : [
        {
          id: thread.id,
          path: thread.path,
          line: thread.line,
          author: first.author?.login ?? "ghost",
          body: first.body,
          url: first.url,
        } satisfies PrThread,
      ];
};

const personOf = (actor: typeof Actor.Type) =>
  ({
    login: actor?.login ?? "ghost",
    avatar: actor?.avatarUrl ?? null,
  }) satisfies PrPerson;

const VERDICT: ReadonlyMap<string, PrReviewer["verdict"]> = new Map([
  ["APPROVED", "approved"],
  ["CHANGES_REQUESTED", "changes_requested"],
  ["DISMISSED", "dismissed"],
  ["PENDING", "pending"],
]);

const verdictOf = (state: string) => VERDICT.get(state) ?? "commented";

const reviewersOf = (pull: PullNode) => {
  const people = new Map<string, PrReviewer>();

  for (const { author, state } of pull.latestReviews.nodes) {
    const person = personOf(author);

    people.set(person.login, { ...person, verdict: verdictOf(state) });
  }

  for (const { requestedReviewer } of pull.reviewRequests.nodes) {
    const login = requestedReviewer?.login ?? requestedReviewer?.name ?? undefined;

    if (login !== undefined) {
      people.set(login, {
        login,
        avatar: requestedReviewer?.avatarUrl ?? null,
        verdict: "requested",
      });
    }
  }

  return [...people.values()];
};

const commitOf = ({ commit }: { readonly commit: typeof Commit.Type }) =>
  ({
    sha: commit.oid,
    title: commit.messageHeadline,
    author: commit.author?.name ?? "unknown",
    url: commit.url,
    at: commit.committedDate,
  }) satisfies PrCommit;

const commentsOf = (pull: PullNode) => {
  const posted = pull.comments.nodes.map(
    (comment) =>
      ({
        id: comment.id,
        author: personOf(comment.author),
        body: comment.body,
        url: comment.url,
        at: comment.createdAt,
        verdict: null,
      }) satisfies PrComment,
  );

  const reviewed = pull.reviews.nodes.flatMap((review) => {
    const verdict = verdictOf(review.state);

    return review.submittedAt === null || (verdict === "commented" && review.body === "")
      ? []
      : [
          {
            id: review.id,
            author: personOf(review.author),
            body: review.body,
            url: review.url,
            at: review.submittedAt,
            verdict,
          } satisfies PrComment,
        ];
  });

  return [...posted, ...reviewed].toSorted((left, right) => left.at.localeCompare(right.at));
};

const SIGNED =
  /https:\/\/private-user-images\.githubusercontent\.com\/\d+\/\d+-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})[^"\s<]*/gu;

const assetsOf = (pull: PullNode) => {
  const assets = new Map<string, PrAsset>();

  for (const { bodyHTML } of [pull, ...pull.comments.nodes, ...pull.reviews.nodes]) {
    for (const [url, id = ""] of bodyHTML.matchAll(SIGNED)) {
      assets.set(id, { id, url: url.replaceAll("&amp;", "&") });
    }
  }

  return [...assets.values()];
};

export const toStatus = (pull: PullNode) => {
  const rollup = pull.commits.nodes.at(-1)?.commit.statusCheckRollup ?? null;

  return {
    number: pull.number,
    url: pull.url,
    title: pull.title,
    body: pull.body,
    author: personOf(pull.author),
    state: stateOf(pull),
    base: pull.baseRefName,
    head: pull.headRefName,
    headSha: pull.headRefOid,
    additions: pull.additions,
    deletions: pull.deletions,
    files: pull.changedFiles,
    labels: (pull.labels?.nodes ?? []).map(({ name }) => name),
    reviewers: reviewersOf(pull),
    commits: pull.history.nodes.map(commitOf),
    commitCount: pull.history.totalCount,
    comments: commentsOf(pull),
    assets: assetsOf(pull),
    mergeable: mergeableOf(pull),
    mergeStateStatus: pull.mergeStateStatus.toLowerCase(),
    reviewDecision: pull.reviewDecision?.toLowerCase() ?? null,
    checks: (rollup?.contexts.nodes ?? []).map(checkOf),
    checksRollup: rollupOf(rollup?.state),
    threads: pull.reviewThreads.nodes.filter((thread) => !thread.isResolved).flatMap(threadOf),
    createdAt: pull.createdAt,
    updatedAt: pull.updatedAt,
    closedAt: pull.closedAt,
  } satisfies PrStatus;
};

type Inspected = {
  readonly ok: true;
  readonly token: string;
  readonly repo: string;
  readonly repository: Repository;
  readonly pull: PullNode;
};

export const guard = (target: Target, repository: Repository, pull: PullNode) => {
  const repo = target.login.repo ?? "";

  const base = repository.defaultBranchRef?.name;

  if (!same(repository.nameWithOwner, repo) || pull.headRepository === null) {
    return failed(403, "This PR is not on the session's repo");
  }

  if (!same(pull.headRepository.nameWithOwner, repo)) {
    return failed(403, "This PR's head is on a fork");
  }

  if (pull.headRefName !== target.branch) {
    return failed(403, `This session reaches only PRs from ${target.branch}`);
  }

  if (base === undefined || pull.baseRefName !== base) {
    return failed(403, `This PR does not target ${base ?? "the default branch"}`);
  }

  return undefined;
};

const inspect = async (target: Target, number: number) => {
  const { repo, token } = target.login;

  if (repo === null || token === null) {
    return failed(401, "No GitHub token is set");
  }

  const [owner = "", name = ""] = repo.split("/");

  const answer = await graphql(target, token, STATUS, { owner, name, number });

  if (!answer.ok) {
    return rejected(answer);
  }

  const text = await answer.text();

  const decoded = Option.getOrUndefined(statusOf(text));

  if (decoded === undefined) {
    const [first] = Option.getOrUndefined(errorsOf(text))?.errors ?? [];

    return failed(502, first?.message ?? "GitHub answered something unexpected");
  }

  const { repository } = decoded.data;

  const pull = repository.pullRequest;

  if (pull === null) {
    return failed(404, `PR #${number} was not found`);
  }

  return (
    guard(target, repository, pull) ??
    ({ ok: true, token, repo, repository, pull } satisfies Inspected)
  );
};

export const pullStatus = async (target: Target, number: number) => {
  const inspected = await inspect(target, number);

  return inspected.ok
    ? ({ ok: true, answer: { pr: toStatus(inspected.pull) } } satisfies Answered)
    : inspected;
};

export type Diffed = { readonly ok: true; readonly diff: string } | Failed;

export const MAX_PULL_DIFF = 4 * 1024 * 1024;

export const pullDiff = async (target: Target, number: number) => {
  const inspected = await inspect(target, number);

  if (!inspected.ok) {
    return inspected;
  }

  const answer = await target.fetch(`${API}/repos/${inspected.repo}/pulls/${number}`, {
    headers: { ...headers(inspected.token), accept: "application/vnd.github.diff" },
  });

  if (answer.status === 406) {
    await answer.body?.cancel();

    return failed(413, "This PR is too large for GitHub to send as one diff");
  }

  if (!answer.ok) {
    return rejected(answer);
  }

  const diff = await answer.text();

  return diff.length > MAX_PULL_DIFF
    ? failed(413, "This PR is too large to show here")
    : ({ ok: true, diff } satisfies Diffed);
};

const refreshed = async (target: Target, number: number, note: string) => {
  const after = await pullStatus(target, number);

  return after.ok ? ({ ok: true, answer: { ...after.answer, note } } satisfies Answered) : after;
};

export const markReady = async (target: Target, number: number) => {
  const inspected = await inspect(target, number);

  if (!inspected.ok) {
    return inspected;
  }

  const state = stateOf(inspected.pull);

  if (state !== "draft") {
    return state === "open"
      ? ({
          ok: true,
          answer: { pr: toStatus(inspected.pull), note: "Already ready" },
        } satisfies Answered)
      : failed(409, `This PR is ${state}`);
  }

  const answer = await graphql(target, inspected.token, READY, { id: inspected.pull.id });

  if (!answer.ok) {
    return rejected(answer);
  }

  const text = await answer.text();

  if (Option.isNone(mutatedOf(text)) || Option.isSome(errorsOf(text))) {
    const [first] = Option.getOrUndefined(errorsOf(text))?.errors ?? [];

    return failed(409, first?.message ?? "GitHub did not mark the PR ready");
  }

  return refreshed(target, number, "Marked ready for review");
};

export const mergePull = async (target: Target, number: number, head: string) => {
  const inspected = await inspect(target, number);

  if (!inspected.ok) {
    return inspected;
  }

  const state = stateOf(inspected.pull);

  if (state !== "open") {
    return failed(
      409,
      state === "draft" ? "Mark the PR ready before merging" : `This PR is ${state}`,
    );
  }

  if (inspected.pull.headRefOid !== head) {
    return failed(409, "The PR head moved; refresh and confirm again");
  }

  const answer = await target.fetch(`${API}/repos/${inspected.repo}/pulls/${number}/merge`, {
    method: "PUT",
    headers: { ...headers(inspected.token), "content-type": "application/json" },
    body: JSON.stringify({ merge_method: "squash", sha: head }),
  });

  if (!answer.ok) {
    return rejected(answer);
  }

  await answer.body?.cancel();

  return refreshed(target, number, "Merged");
};

export const escapeAlt = (name: string) =>
  name
    .replaceAll("\\", String.raw`\\`)
    .replaceAll("[", String.raw`\[`)
    .replaceAll("]", String.raw`\]`)
    .replaceAll(/[\r\n]+/gu, " ");

export const appendParagraph = (body: string, paragraph: string) => {
  const kept = body.trimEnd();

  return kept === "" ? paragraph : `${kept}\n\n${paragraph}`;
};

const capOf = (type: string) =>
  IMAGE_TYPES.has(type) ? MAX_IMAGE_UPLOAD : VIDEO_TYPES.has(type) ? MAX_VIDEO_UPLOAD : undefined;

type Uploaded = { readonly name: string; readonly type: string; readonly url: string };

const upload = async (
  target: Target,
  token: string,
  repositoryId: number,
  bucket: R2Bucket,
  session: string,
  file: string,
) => {
  const object = await bucket.get(keyOf(session, file));

  if (object === null) {
    return failed(404, `${file} is not a file in this session`);
  }

  const type = baseType(object.httpMetadata?.contentType ?? "");

  const name = object.customMetadata?.name ?? file;

  const cap = capOf(type);

  if (cap === undefined || object.size > cap) {
    await object.body.cancel();

    return failed(
      413,
      cap === undefined
        ? `${name} is ${type || "an unknown type"}; GitHub takes images and videos`
        : `${name} is over GitHub's ${cap / 1024 / 1024} MiB limit`,
    );
  }

  const url = new URL(UPLOADS);

  url.searchParams.set("name", name.replaceAll(/[/\\]/gu, "_"));
  url.searchParams.set("content_type", type);
  url.searchParams.set("repository_id", String(repositoryId));

  const answer = await target.fetch(url.toString(), {
    method: "POST",
    headers: {
      ...headers(token),
      "content-type": "application/octet-stream",
      "content-length": String(object.size),
    },
    body: object.body,
  });

  if (!answer.ok) {
    return answer.status === 404
      ? failed(403, "GitHub refused the upload; the token needs write access")
      : rejected(answer);
  }

  return Option.match(assetOf(await answer.text()), {
    onNone: () => failed(502, "GitHub answered the upload without a URL"),
    onSome: (asset) => ({ ok: true, uploaded: { name, type, url: asset.url } }) as const,
  });
};

export const markdownOf = (uploaded: ReadonlyArray<Uploaded>, comment?: string) =>
  [
    ...(comment === undefined || comment.trim() === "" ? [] : [comment.trim()]),
    ...uploaded.map((each) =>
      VIDEO_TYPES.has(each.type) ? each.url : `![${escapeAlt(each.name)}](${each.url})`,
    ),
  ].join("\n\n");

export const attach = async (
  target: Target,
  bucket: R2Bucket,
  session: string,
  number: number,
  request: AttachRequest,
) => {
  const inspected = await inspect(target, number);

  if (!inspected.ok) {
    return inspected;
  }

  if (!WRITERS.has(inspected.repository.viewerPermission ?? "")) {
    return failed(403, "The GitHub token can't write to this repo");
  }

  const uploaded: Array<Uploaded> = [];

  let stopped: Failed | undefined;

  for (const file of new Set(request.files)) {
    const result = await upload(
      target,
      inspected.token,
      inspected.repository.databaseId,
      bucket,
      session,
      file,
    );

    if (!result.ok) {
      stopped = result;

      break;
    }

    uploaded.push(result.uploaded);
  }

  if (uploaded.length === 0) {
    return stopped ?? failed(422, "Nothing to attach");
  }

  const markdown = markdownOf(uploaded, request.comment);

  const place = request.place ?? "comment";

  const written = await target.fetch(
    place === "body"
      ? `${API}/repos/${inspected.repo}/pulls/${number}`
      : `${API}/repos/${inspected.repo}/issues/${number}/comments`,
    {
      method: place === "body" ? "PATCH" : "POST",
      headers: { ...headers(inspected.token), "content-type": "application/json" },
      body: JSON.stringify({
        body: place === "body" ? appendParagraph(inspected.pull.body, markdown) : markdown,
      }),
    },
  );

  if (!written.ok) {
    return rejected(written);
  }

  await written.body?.cancel();

  const note = `Attached ${uploaded.length} file${uploaded.length === 1 ? "" : "s"} to the PR ${place}${
    stopped === undefined ? "" : `; stopped at a failure: ${stopped.message}`
  }`;

  return refreshed(target, number, note);
};
