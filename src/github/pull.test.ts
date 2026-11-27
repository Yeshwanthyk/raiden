import { env } from "cloudflare:workers";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { keyOf } from "../files/store.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import {
  appendParagraph,
  attach,
  escapeAlt,
  markdownOf,
  markReady,
  MAX_IMAGE_UPLOAD,
  mergePull,
  pullDiff,
  pullStatus,
} from "./pull.ts";
import type { Answered, Diffed, PullNode, Repository } from "./pull.ts";

const CANARY = "canary-token-the-pull-module-must-not-leak";

const BRANCH = "raiden/pull-test";

const HEAD = "a".repeat(40);

const PULL = {
  id: "PR_kwDO7",
  number: 7,
  url: "https://github.com/acme/widget/pull/7",
  title: "Add widget",
  body: "Summary\n\n",
  state: "OPEN",
  isDraft: false,
  merged: false,
  headRefName: BRANCH,
  headRefOid: HEAD,
  baseRefName: "main",
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  updatedAt: "2026-11-24T00:00:00Z",
  headRepository: { nameWithOwner: "acme/widget" },
  author: { login: "acme", avatarUrl: "https://avatars.example/acme" },
  bodyHTML: "<p>Summary</p>",
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  createdAt: "2026-11-23T00:00:00Z",
  closedAt: null,
  labels: { nodes: [{ name: "ui" }] },
  reviewRequests: { nodes: [] },
  latestReviews: { nodes: [] },
  history: { totalCount: 0, nodes: [] },
  comments: { nodes: [] },
  reviews: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
  reviewThreads: { nodes: [] },
} satisfies PullNode;

const REPOSITORY = {
  databaseId: 4242,
  nameWithOwner: "acme/widget",
  viewerPermission: "WRITE",
  defaultBranchRef: { name: "main" },
};

type Call = {
  readonly url: URL;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: string;
  readonly bytes: number;
};

type Answer = (call: Call, calls: ReadonlyArray<Call>) => Response;

const github = (answer: Answer) => {
  const calls: Array<Call> = [];

  const fetch: Fetch = async (input, init) => {
    const bytes = new Uint8Array(await new Response(init.body ?? null).arrayBuffer());

    const call = {
      url: new URL(input),
      method: init.method ?? "GET",
      authorization: new Headers(init.headers).get("authorization"),
      body: new TextDecoder().decode(bytes),
      bytes: bytes.byteLength,
    } satisfies Call;

    calls.push(call);

    return answer(call, calls);
  };

  return {
    calls,
    target: { fetch, login: { repo: "acme/widget", token: CANARY }, branch: BRANCH },
  };
};

type Seen = Partial<Omit<Repository, "pullRequest">>;

const status = (pull: PullNode | null, repository: Seen = {}) =>
  Response.json({ data: { repository: { ...REPOSITORY, ...repository, pullRequest: pull } } });

const isStatus = (call: Call) =>
  call.url.pathname === "/graphql" && !call.body.includes("markPullRequestReadyForReview");

const always = (pull: PullNode | null, repository: Seen = {}) => {
  const answer: Answer = (call) =>
    isStatus(call) ? status(pull, repository) : new Response("unexpected", { status: 500 });

  return answer;
};

const uploading = (pull: PullNode = PULL, repository: Seen = {}) => {
  const answer: Answer = (call, seen) => {
    if (isStatus(call)) {
      return status(pull, repository);
    }

    if (call.url.host === "uploads.github.com") {
      return Response.json({ url: `https://github.com/user-attachments/assets/${seen.length}` });
    }

    return Response.json({ id: 1 }, { status: 201 });
  };

  return answer;
};

const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ body: Schema.String })),
);

const decodeMerge = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ merge_method: Schema.String, sha: Schema.String })),
);

const decodeVariables = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      query: Schema.String,
      variables: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number])),
    }),
  ),
);

const safe = (calls: ReadonlyArray<Call>, result: Answered | Diffed) => {
  for (const call of calls) {
    expect(["api.github.com", "uploads.github.com"]).toContain(call.url.host);
    expect(call.authorization).toBe(`Bearer ${CANARY}`);
    expect(call.url.toString()).not.toContain(CANARY);
    expect(call.body).not.toContain(CANARY);
  }

  expect(JSON.stringify(result)).not.toContain(CANARY);
};

const stored = async (session: string, file: string, type: string, name: string, bytes: number) =>
  env.FILES.put(keyOf(session, file), new Uint8Array(bytes).fill(7), {
    httpMetadata: { contentType: type },
    customMetadata: { name },
  });

const diffing = (answered: Response, pull: PullNode = PULL) => {
  const answer: Answer = (call) => (isStatus(call) ? status(pull) : answered);

  return github(answer);
};

describe("pullDiff", () => {
  it("reads the PR's own diff after checking whose PR it is", async () => {
    const { calls, target } = diffing(new Response("diff --git a/a b/a\n"));

    const result = await pullDiff(target, 7);

    expect(result).toStrictEqual({ ok: true, diff: "diff --git a/a b/a\n" });
    expect(calls[1]?.url.pathname).toBe("/repos/acme/widget/pulls/7");
    safe(calls, result);
  });

  it("asks GitHub for nothing more when the PR is another branch's", async () => {
    const { calls, target } = diffing(new Response("diff"), { ...PULL, headRefName: "feature/x" });

    expect(await pullDiff(target, 7)).toMatchObject({ ok: false, status: 403 });
    expect(calls).toHaveLength(1);
  });

  it("says a diff GitHub will not send is too large", async () => {
    const { target } = diffing(new Response("{}", { status: 406 }));

    expect(await pullDiff(target, 7)).toMatchObject({ ok: false, status: 413 });
  });
});

describe("pullStatus", () => {
  it("reads the PR, its rollup and unresolved threads in one GraphQL call", async () => {
    const pull = {
      ...PULL,
      isDraft: true,
      mergeable: "CONFLICTING",
      reviewDecision: "CHANGES_REQUESTED",
      commits: {
        nodes: [
          {
            commit: {
              statusCheckRollup: {
                state: "FAILURE",
                contexts: {
                  nodes: [
                    {
                      __typename: "CheckRun",
                      name: "test",
                      status: "COMPLETED",
                      conclusion: "FAILURE",
                      detailsUrl: "https://github.com/acme/widget/runs/1",
                    },
                    {
                      __typename: "StatusContext",
                      context: "deploy",
                      state: "PENDING",
                      targetUrl: null,
                    },
                  ],
                },
              },
            },
          },
        ],
      },
      reviewThreads: {
        nodes: [
          {
            id: "T1",
            isResolved: false,
            path: "src/a.ts",
            line: 3,
            comments: {
              nodes: [{ author: null, body: "Rename this", url: "https://github.com/c/1" }],
            },
          },
          {
            id: "T2",
            isResolved: true,
            path: "src/b.ts",
            line: 9,
            comments: {
              nodes: [{ author: { login: "rev" }, body: "Done", url: "https://github.com/c/2" }],
            },
          },
        ],
      },
    } satisfies PullNode;

    const { calls, target } = github(always(pull));

    const result = await pullStatus(target, 7);

    expect(result).toStrictEqual({
      ok: true,
      answer: {
        pr: {
          number: 7,
          url: PULL.url,
          title: "Add widget",
          body: "Summary\n\n",
          author: { login: "acme", avatar: "https://avatars.example/acme" },
          state: "draft",
          base: "main",
          head: BRANCH,
          headSha: HEAD,
          additions: 12,
          deletions: 3,
          files: 2,
          labels: ["ui"],
          reviewers: [],
          commits: [],
          commitCount: 0,
          comments: [],
          assets: [],
          mergeable: "conflicting",
          mergeStateStatus: "clean",
          reviewDecision: "changes_requested",
          checks: [
            {
              name: "test",
              status: "completed",
              conclusion: "failure",
              url: "https://github.com/acme/widget/runs/1",
            },
            { name: "deploy", status: "in_progress", conclusion: "pending", url: null },
          ],
          checksRollup: "failure",
          threads: [
            {
              id: "T1",
              path: "src/a.ts",
              line: 3,
              author: "ghost",
              body: "Rename this",
              url: "https://github.com/c/1",
            },
          ],
          createdAt: PULL.createdAt,
          updatedAt: PULL.updatedAt,
          closedAt: null,
        },
      },
    });
    expect(calls).toHaveLength(1);
    expect(decodeVariables(calls[0]?.body ?? "").variables).toStrictEqual({
      owner: "acme",
      name: "widget",
      number: 7,
    });
    safe(calls, result);
  });

  it("reads reviewers, commits, comments and signed attachments", async () => {
    const id = "c3c5af8e-bcd6-4ad2-a6c5-7e14f3995ce2";

    const signed = `https://private-user-images.githubusercontent.com/1/2-${id}.png`;

    const rev = { login: "rev", avatarUrl: "https://avatars.example/rev" };

    const review = {
      id: "R1",
      author: rev,
      state: "APPROVED",
      body: "Good",
      bodyHTML: "<p>Good</p>",
      url: "https://github.com/r/1",
      submittedAt: "2026-11-24T02:00:00Z",
    };

    const { calls, target } = github(
      always({
        ...PULL,
        bodyHTML: `<img src="${signed}?a=1&amp;jwt=x" alt="shot">`,
        latestReviews: {
          nodes: [
            { author: rev, state: "APPROVED" },
            { author: null, state: "COMMENTED" },
          ],
        },
        reviewRequests: {
          nodes: [
            { requestedReviewer: { login: "rev" } },
            { requestedReviewer: { name: "core" } },
            { requestedReviewer: null },
          ],
        },
        history: {
          totalCount: 60,
          nodes: [
            {
              commit: {
                oid: HEAD,
                messageHeadline: "Add widget",
                committedDate: "2026-11-23T00:00:00Z",
                url: "https://github.com/acme/widget/commit/a",
                author: { name: "raiden" },
              },
            },
          ],
        },
        comments: {
          nodes: [
            {
              id: "C1",
              author: null,
              body: "Later",
              bodyHTML: "<p>Later</p>",
              url: "https://github.com/c/1",
              createdAt: "2026-11-24T03:00:00Z",
            },
          ],
        },
        reviews: {
          nodes: [
            review,
            { ...review, id: "R2", state: "COMMENTED", body: "" },
            { ...review, id: "R3", state: "PENDING", submittedAt: null },
          ],
        },
      }),
    );

    const result = await pullStatus(target, 7);

    expect(result.ok && result.answer.pr).toMatchObject({
      reviewers: [
        { login: "rev", verdict: "requested" },
        { login: "ghost", verdict: "commented" },
        { login: "core", verdict: "requested" },
      ],
      commitCount: 60,
      commits: [{ sha: HEAD, title: "Add widget", author: "raiden" }],
      comments: [
        { id: "R1", verdict: "approved", author: { login: "rev" } },
        { id: "C1", verdict: null, author: { login: "ghost" } },
      ],
      assets: [{ id, url: `${signed}?a=1&jwt=x` }],
    });
    safe(calls, result);
  });

  it("maps merged and closed PRs and a missing rollup", async () => {
    const merged = await pullStatus(github(always({ ...PULL, merged: true })).target, 7);
    const closed = await pullStatus(github(always({ ...PULL, state: "CLOSED" })).target, 7);

    expect(merged.ok && merged.answer.pr).toMatchObject({ state: "merged", checksRollup: "none" });
    expect(closed.ok && closed.answer.pr).toMatchObject({
      state: "closed",
      mergeable: "mergeable",
    });
  });

  it.each([
    ["another branch", { ...PULL, headRefName: "feature/x" }, {}],
    ["a fork", { ...PULL, headRepository: { nameWithOwner: "mallory/widget" } }, {}],
    ["a deleted head repo", { ...PULL, headRepository: null }, {}],
    ["another base", { ...PULL, baseRefName: "release" }, {}],
    ["another repo", PULL, { nameWithOwner: "acme/other" }],
    ["no default branch", PULL, { defaultBranchRef: null }],
  ])("refuses a PR from %s before any other call", async (_, pull, repository) => {
    const { calls, target } = github(always(pull, repository));

    const result = await pullStatus(target, 7);

    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(calls).toHaveLength(1);
    safe(calls, result);
  });

  it("matches the repo case-insensitively", async () => {
    const result = await pullStatus(
      github(always(PULL, { nameWithOwner: "Acme/Widget" })).target,
      7,
    );

    expect(result.ok).toBe(true);
  });

  it("answers 404 for a missing PR and 502 for GraphQL errors or a malformed answer", async () => {
    const missing = await pullStatus(github(always(null)).target, 8);

    const errors = await pullStatus(
      github(() => Response.json({ errors: [{ message: "Something broke" }] })).target,
      7,
    );

    const malformed = await pullStatus(
      github(() => Response.json({ data: { repository: { pullRequest: 7 } } })).target,
      7,
    );

    expect(missing).toStrictEqual({ ok: false, status: 404, message: "PR #8 was not found" });
    expect(errors).toStrictEqual({ ok: false, status: 502, message: "Something broke" });
    expect(malformed).toMatchObject({ ok: false, status: 502 });
  });

  it("maps refusals and never calls without a token", async () => {
    const offline = github(always(PULL));

    const tokenless = await pullStatus(
      { ...offline.target, login: { repo: "acme/widget", token: null } },
      7,
    );

    const refused = await pullStatus(github(() => new Response("{}", { status: 401 })).target, 7);

    const limited = await pullStatus(
      github(() => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }))
        .target,
      7,
    );

    const down = await pullStatus(github(() => new Response("", { status: 503 })).target, 7);

    expect(tokenless).toMatchObject({ ok: false, status: 401 });
    expect(offline.calls).toHaveLength(0);
    expect(refused).toMatchObject({ ok: false, status: 401 });
    expect(limited).toMatchObject({ ok: false, status: 429 });
    expect(down).toMatchObject({ ok: false, status: 502 });
  });
});

describe("markReady", () => {
  it("marks a draft ready with the PR node id and answers the refreshed status", async () => {
    const { calls, target } = github((call, seen) =>
      isStatus(call)
        ? status({ ...PULL, isDraft: seen.length === 1 })
        : Response.json({
            data: { markPullRequestReadyForReview: { pullRequest: { id: PULL.id } } },
          }),
    );

    const result = await markReady(target, 7);

    expect(result).toMatchObject({
      ok: true,
      answer: { pr: { state: "open" }, note: "Marked ready for review" },
    });
    expect(calls).toHaveLength(3);
    expect(decodeVariables(calls[1]?.body ?? "")).toMatchObject({ variables: { id: PULL.id } });
    safe(calls, result);
  });

  it("does nothing to a PR that is already open and refuses a merged one", async () => {
    const open = github(always(PULL));
    const merged = github(always({ ...PULL, merged: true }));

    expect(await markReady(open.target, 7)).toMatchObject({
      ok: true,
      answer: { note: "Already ready" },
    });
    expect(open.calls).toHaveLength(1);
    expect(await markReady(merged.target, 7)).toMatchObject({ ok: false, status: 409 });
    expect(merged.calls).toHaveLength(1);
  });

  it("answers 409 when the mutation reports errors", async () => {
    const { target } = github((call) =>
      isStatus(call)
        ? status({ ...PULL, isDraft: true })
        : Response.json({ data: {}, errors: [{ message: "Not allowed" }] }),
    );

    expect(await markReady(target, 7)).toStrictEqual({
      ok: false,
      status: 409,
      message: "Not allowed",
    });
  });
});

describe("mergePull", () => {
  it("merges with a merge commit at the confirmed head and answers the refreshed status", async () => {
    const { calls, target } = github((call, seen) =>
      isStatus(call)
        ? status({ ...PULL, merged: seen.length > 1 })
        : Response.json({ merged: true, sha: "b".repeat(40) }),
    );

    const result = await mergePull(target, 7, HEAD);

    expect(result).toMatchObject({ ok: true, answer: { pr: { state: "merged" }, note: "Merged" } });
    expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toStrictEqual([
      "POST /graphql",
      "PUT /repos/acme/widget/pulls/7/merge",
      "POST /graphql",
    ]);
    expect(decodeMerge(calls[1]?.body ?? "")).toStrictEqual({ merge_method: "merge", sha: HEAD });
    safe(calls, result);
  });

  it.each([
    ["a moved head", PULL, "c".repeat(40), "The PR head moved; refresh and confirm again"],
    ["a draft", { ...PULL, isDraft: true }, HEAD, "Mark the PR ready before merging"],
    ["a closed PR", { ...PULL, state: "CLOSED" }, HEAD, "This PR is closed"],
  ])("never sends the merge for %s", async (_, pull, head, message) => {
    const { calls, target } = github(always(pull));

    expect(await mergePull(target, 7, head)).toStrictEqual({ ok: false, status: 409, message });
    expect(calls).toHaveLength(1);
  });

  it("never sends the merge for a PR the guard refuses", async () => {
    const { calls, target } = github(always({ ...PULL, headRefName: "main" }));

    expect(await mergePull(target, 7, HEAD)).toMatchObject({ ok: false, status: 403 });
    expect(calls).toHaveLength(1);
  });

  it("answers 409 when GitHub refuses the merge", async () => {
    const { target } = github((call) =>
      isStatus(call)
        ? status(PULL)
        : Response.json({ message: "Head branch was modified" }, { status: 409 }),
    );

    expect(await mergePull(target, 7, HEAD)).toStrictEqual({
      ok: false,
      status: 409,
      message: "Head branch was modified",
    });
  });
});

describe("markdown", () => {
  it("escapes alt text, keeps videos as bare links and puts the comment first", () => {
    expect(escapeAlt("a]b[c\\d\r\ne.png")).toBe(String.raw`a\]b\[c\\d e.png`);
    expect(
      markdownOf(
        [
          { name: "shot ].png", type: "image/png", url: "https://github.com/u/1" },
          { name: "run.mp4", type: "video/mp4", url: "https://github.com/u/2" },
        ],
        "  Before and after  ",
      ),
    ).toBe(
      String.raw`Before and after

![shot \].png](https://github.com/u/1)

https://github.com/u/2`,
    );
    expect(appendParagraph("Body\n\n  ", "New")).toBe("Body\n\nNew");
    expect(appendParagraph("  ", "New")).toBe("New");
  });
});

describe("attach", () => {
  it("uploads each file once and posts one comment with the markdown", async () => {
    const session = "attach-comment";
    await stored(session, "f1", "image/png", "shot [1].png", 1200);
    await stored(session, "f2", "video/mp4; codecs=avc1", "run.mp4", 3000);
    const { calls, target } = github(uploading());

    const result = await attach(target, env.FILES, session, 7, {
      files: ["f1", "f2", "f1"],
      comment: "Before and after",
    });

    expect(result).toMatchObject({
      ok: true,
      answer: { pr: { number: 7 }, note: "Attached 2 files to the PR comment" },
    });
    const uploads = calls.filter((call) => call.url.host === "uploads.github.com");
    expect(uploads.map((call) => Object.fromEntries(call.url.searchParams))).toStrictEqual([
      { name: "shot [1].png", content_type: "image/png", repository_id: "4242" },
      { name: "run.mp4", content_type: "video/mp4", repository_id: "4242" },
    ]);
    expect(uploads.map((call) => [call.method, call.url.pathname, call.bytes])).toStrictEqual([
      ["POST", "/user-attachments/assets", 1200],
      ["POST", "/user-attachments/assets", 3000],
    ]);
    const [comment] = calls.filter((call) => call.url.pathname.endsWith("/comments"));
    expect(comment?.url.pathname).toBe("/repos/acme/widget/issues/7/comments");
    expect(decodeBody(comment?.body ?? "").body).toBe(
      String.raw`Before and after

![shot \[1\].png](https://github.com/user-attachments/assets/2)

https://github.com/user-attachments/assets/3`,
    );
    safe(calls, result);
  });

  it("appends to the PR body when asked", async () => {
    const session = "attach-body";
    await stored(session, "f1", "image/webp", "a/b.webp", 10);
    const { calls, target } = github(uploading());

    const result = await attach(target, env.FILES, session, 7, { files: ["f1"], place: "body" });

    expect(result).toMatchObject({ ok: true, answer: { note: "Attached 1 file to the PR body" } });
    const [patch] = calls.filter((call) => call.method === "PATCH");
    expect(patch?.url.pathname).toBe("/repos/acme/widget/pulls/7");
    expect(decodeBody(patch?.body ?? "").body).toBe(
      "Summary\n\n![a/b.webp](https://github.com/user-attachments/assets/2)",
    );
    expect(
      calls.find((call) => call.url.host === "uploads.github.com")?.url.searchParams.get("name"),
    ).toBe("a_b.webp");
  });

  it("refuses a token that can't write before any upload", async () => {
    const session = "attach-read";
    await stored(session, "f1", "image/png", "shot.png", 10);
    const { calls, target } = github(uploading(PULL, { viewerPermission: "READ" }));

    expect(await attach(target, env.FILES, session, 7, { files: ["f1"] })).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(calls).toHaveLength(1);
  });

  it("refuses an oversized image or a non-media file without uploading", async () => {
    const session = "attach-caps";
    await stored(session, "big", "image/png", "big.png", MAX_IMAGE_UPLOAD + 1);
    await stored(session, "doc", "text/plain", "notes.txt", 10);
    const big = github(uploading());
    const doc = github(uploading());

    expect(await attach(big.target, env.FILES, session, 7, { files: ["big"] })).toStrictEqual({
      ok: false,
      status: 413,
      message: "big.png is over GitHub's 10 MiB limit",
    });
    expect(await attach(doc.target, env.FILES, session, 7, { files: ["doc"] })).toMatchObject({
      ok: false,
      status: 413,
    });
    expect([...big.calls, ...doc.calls].every(isStatus)).toBe(true);
  });

  it("still posts what uploaded when a later file fails, and names the failure", async () => {
    const session = "attach-partial";
    await stored(session, "f1", "image/gif", "one.gif", 10);
    const { calls, target } = github(uploading());

    const result = await attach(target, env.FILES, session, 7, { files: ["f1", "gone"] });

    expect(result).toMatchObject({
      ok: true,
      answer: {
        note: "Attached 1 file to the PR comment; stopped at a failure: gone is not a file in this session",
      },
    });
    expect(calls.filter((call) => call.url.pathname.endsWith("/comments"))).toHaveLength(1);
  });

  it("answers the first failure when nothing uploaded", async () => {
    const session = "attach-none";
    await stored(session, "f1", "image/png", "one.png", 10);

    const { calls, target } = github((call) =>
      isStatus(call) ? status(PULL) : new Response("", { status: 404 }),
    );

    expect(await attach(target, env.FILES, session, 7, { files: ["f1"] })).toStrictEqual({
      ok: false,
      status: 403,
      message: "GitHub refused the upload; the token needs write access",
    });
    expect(calls.some((call) => call.url.pathname.endsWith("/comments"))).toBe(false);
  });
});
