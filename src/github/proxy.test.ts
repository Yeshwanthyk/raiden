import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { OWNER } from "../home/object.ts";
import { GH_PLACEHOLDER, GIT_HOST } from "../session/root.ts";
import { Event, Ui } from "../session/state.ts";
import { apiHeaders, branchOf, forwarded, guardApi, pushedRefs } from "./proxy.ts";

const CANARY = "canary-token-the-proxy-must-not-send";

const ZERO = "0".repeat(40);

const ONE = "1".repeat(40);

const TWO = "2".repeat(40);

const ONE64 = "1".repeat(64);

const TWO64 = "2".repeat(64);

const home = () => env.Home.getByName(OWNER);

const pkt = (line: string) => `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;

const pushBody = (updates: ReadonlyArray<readonly [string, string, string]>) =>
  new TextEncoder().encode(
    `${updates
      .map(([old, next, ref], index) =>
        pkt(index === 0 ? `${old} ${next} ${ref}\0report-status\n` : `${old} ${next} ${ref}\n`),
      )
      .join("")}0000PACK`,
  );

const own = (session: string) => `refs/heads/${branchOf(session)}`;

const seed = async (session: string, token: string | null) =>
  runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, 'acme/widget', 'Seeded', NULL, 0, ?, 0)",
      session,
      JSON.stringify(Ui.cases.new.make({})),
    );
    state.storage.sql.exec("DELETE FROM vault_secrets");

    if (token !== null) {
      state.storage.sql.exec(
        "INSERT INTO vault_secrets (kind, value, status, updated) VALUES ('github', ?, 'active', 0)",
        token,
      );
    }
  });

const cloned = async (session: string) => {
  const stub = env.Session.getByName(session);

  const events = [
    Event.cases.created.make({ repo: "acme/widget", branch: branchOf(session), key: "seed" }),
    Event.cases.cloned.make({ head: ONE, defaultBranch: "main" }),
  ];

  await runInDurableObject(stub, (_, state) => {
    for (const event of events) {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
        Date.now(),
        event._tag,
        JSON.stringify(event),
      );
    }
  });
  await evictDurableObject(stub);
};

const vault = async () =>
  runInDurableObject(home(), (_, state) =>
    state.storage.sql
      .exec("SELECT status FROM vault_secrets")
      .toArray()
      .map((row) => row.status),
  );

const through = async (session: string, url: string, init: RequestInit) =>
  runInDurableObject(env.Session.getByName(session), async (_, state) => {
    const answer = await state.exports
      .GithubProxy({ props: { session } })
      .fetch(new Request(url, init));

    return { status: answer.status, text: await answer.text() };
  });

const receive = (
  session: string,
  repo: string,
  body: Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) =>
  through(session, `https://github.com/${repo}.git/git-receive-pack`, {
    method: "POST",
    headers: { "content-type": "application/x-git-receive-pack-request", ...headers },
    body,
  });

describe("pushedRefs", () => {
  it("names every ref a push updates or deletes, in order", () => {
    const ref = own("s1");

    const shallow = (oid: string) =>
      new TextEncoder().encode(
        `${pkt(`shallow ${oid}\n`)}${pkt(`${ONE} ${TWO} ${ref}\0report-status\n`)}0000PACK`,
      );

    expect([
      pushedRefs(pushBody([[ONE, TWO, ref]])),
      pushedRefs(pushBody([[ONE, ZERO, ref]])),
      pushedRefs(pushBody([[ONE64, TWO64, ref]])),
      pushedRefs(
        pushBody([
          [ONE, TWO, ref],
          [ONE, ZERO, "refs/heads/main"],
        ]),
      ),
      pushedRefs(shallow(ONE)),
    ]).toStrictEqual([[ref], [ref], [ref], [ref, "refs/heads/main"], [ref]]);
  });

  it("refuses a push it cannot read: bad framing, mixed oid lengths, or no command", () => {
    const ref = own("s1");

    expect(
      [
        pushedRefs(new TextEncoder().encode("zzzz")),
        pushedRefs(new TextEncoder().encode(pkt(`${ONE} ${TWO} ${ref}\n`))),
        pushedRefs(pushBody([[ONE, TWO64, ref]])),
        pushedRefs(pushBody([["g".repeat(40), TWO, ref]])),
        pushedRefs(pushBody([[ONE, `${TWO}0`, ref]])),
        pushedRefs(pushBody([[`${ONE} `, TWO, ref]])),
        pushedRefs(new TextEncoder().encode("0000PACK")),
        pushedRefs(
          new TextEncoder().encode(
            `${pkt(`shallow ${"x".repeat(40)}\n`)}${pkt(`${ONE} ${TWO} ${ref}\n`)}0000PACK`,
          ),
        ),
      ].every((refs) => refs === undefined),
    ).toBe(true);
  });
});

describe("guardApi", () => {
  it("passes reads and other repos' writes, refuses repo deletes and moving the default branch", () => {
    expect([
      guardApi("GET", "/repos/acme/widget/git/refs/heads/main", "acme/widget", "main"),
      guardApi("POST", "/graphql", "acme/widget", "main"),
      guardApi("POST", "/repos/acme/widget/pulls", "acme/widget", "main"),
      guardApi("PUT", "/repos/acme/widget/pulls/7/merge", "acme/widget", "main"),
      guardApi("PATCH", "/repos/acme/widget/git/refs/heads/feature", "acme/widget", "main"),
      guardApi("PATCH", "/repos/acme/other/git/refs/heads/main", "acme/widget", "main"),
    ]).toStrictEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(
      [
        guardApi("DELETE", "/repos/acme/other", "acme/widget", "main"),
        guardApi("PATCH", "/repos/acme/widget/git/refs/heads/main", "acme/widget", "main"),
        guardApi("DELETE", "/repos/ACME/widget/git/refs/heads/main/", "acme/widget", "main"),
        guardApi("POST", "/repos/acme/widget/branches/main/rename", "acme/widget", "main"),
        guardApi("POST", "/repos/acme/widget/pulls", "acme/widget", undefined),
      ].filter((refused) => refused === undefined),
    ).toStrictEqual([]);
  });
});

describe("apiHeaders", () => {
  it("swaps the placeholder for the vault token and drops cookies and host", () => {
    const headers = apiHeaders(
      new Headers({
        authorization: `token ${GH_PLACEHOLDER}`,
        accept: "application/vnd.github+json",
        cookie: "session=1",
        host: "api.github.com",
        "x-github-api-version": "2022-11-28",
      }),
      "tok",
    );

    expect([...headers.entries()]).toStrictEqual([
      ["accept", "application/vnd.github+json"],
      ["authorization", "Bearer tok"],
      ["x-github-api-version", "2022-11-28"],
    ]);
  });
});

describe("forwarded", () => {
  it("sends GitHub only the git headers and the vault token", () => {
    const incoming = new Headers({
      accept: "application/x-git-receive-pack-result",
      "content-type": "application/x-git-receive-pack-request",
      "git-protocol": "version=2",
      "user-agent": "git/isomorphic-git",
      authorization: "Bearer stolen",
      cookie: "session=1",
      host: "evil.example",
      "x-github-token": "stolen",
      "x-forwarded-for": "10.0.0.1",
      "content-length": "9",
      "x-anything-else": "1",
    });

    expect([...forwarded(incoming, "tok").entries()]).toStrictEqual([
      ["accept", "application/x-git-receive-pack-result"],
      ["authorization", `Basic ${btoa("x-access-token:tok")}`],
      ["content-type", "application/x-git-receive-pack-request"],
      ["git-protocol", "version=2"],
      ["user-agent", "git/isomorphic-git"],
    ]);
  });
});

describe("GithubProxy", () => {
  it("refuses the default branch, other repos and unreadable pushes before it reads the token", async () => {
    const session = "proxy-refuse";

    await seed(session, CANARY);
    await cloned(session);

    const refused = [
      await receive(session, "acme/widget", pushBody([[ONE, TWO, "refs/heads/main"]])),
      await receive(session, "acme/widget", pushBody([[ONE, ZERO, "refs/heads/main"]])),
      await receive(
        session,
        "acme/widget",
        pushBody([
          [ONE, TWO, own(session)],
          [ONE, TWO, "refs/heads/main"],
        ]),
      ),
      await receive(session, "acme/widget", pushBody([[ONE, TWO, own(session)]]), {
        "content-encoding": "gzip",
      }),
      await receive(session, "acme/widget", new TextEncoder().encode("zzzz")),
      await receive(session, "acme/other", pushBody([[ONE, TWO, own(session)]])),
      await through(
        session,
        "https://github.com/acme/other.git/info/refs?service=git-upload-pack",
        {
          method: "GET",
        },
      ),
      await through(session, "https://github.com/acme/widget.git/info/refs?service=git-foo", {
        method: "GET",
      }),
      await through(session, "https://api.github.com/repos/acme/widget", { method: "DELETE" }),
      await through(session, "https://api.github.com/repos/acme/widget/git/refs/heads/main", {
        method: "PATCH",
        body: JSON.stringify({ sha: TWO, force: true }),
      }),
    ];

    expect(refused.map((answer) => answer.status)).toStrictEqual(refused.map(() => 403));
    expect(refused.map((answer) => answer.text).join("")).not.toContain(CANARY);
    expect(await vault()).toStrictEqual(["active"]);
  });

  it("refuses a host or path that is not a git or API route", async () => {
    const session = "proxy-route";

    await seed(session, CANARY);

    const elsewhere = await through(session, "https://uploads.github.com/x", { method: "GET" });

    expect(elsewhere.status).toBe(404);
  });

  it("lets any branch push and any gh call through to the token step once the repo is cloned", async () => {
    const session = "proxy-own";

    await seed(session, null);

    const push = async (ref: string, host = "github.com") =>
      through(session, `https://${host}/acme/widget.git/git-receive-pack`, {
        method: "POST",
        headers: { "content-type": "application/x-git-receive-pack-request" },
        body: pushBody([[ONE, TWO, ref]]),
      });

    const early = await push(own(session));

    await cloned(session);

    const listed = await through(
      session,
      "https://github.com/ACME/widget.git/info/refs?service=git-receive-pack",
      { method: "GET" },
    );

    const api = await through(session, "https://api.github.com/graphql", {
      method: "POST",
      headers: { authorization: `token ${GH_PLACEHOLDER}` },
      body: "{}",
    });

    expect(early.status).toBe(403);
    expect(
      [
        await push(own(session)),
        await push("refs/heads/feature/x", GIT_HOST),
        await push("refs/tags/v1"),
        listed,
        api,
      ].map((answer) => answer.status),
    ).toStrictEqual([401, 401, 401, 401, 401]);
  });

  it("marks the vault refused only for the token GitHub refused", async () => {
    await seed("proxy-vault", "token-b");
    await home().refused("token-a");

    const afterOld = await vault();

    await home().refused("token-b");

    expect([afterOld, await vault()]).toStrictEqual([["active"], ["refused"]]);
  });

  it("answers PR calls without a token or a known session as 401, before any network", async () => {
    await seed("proxy-pr-tokenless", null);

    const answers = await Promise.all(
      ["proxy-pr-tokenless", "proxy-pr-unknown"].map(async (session) =>
        runInDurableObject(env.Session.getByName(session), async (_, state) => {
          const proxy = state.exports.GithubProxy({ props: { session } });

          return [
            await proxy.pullStatus(7),
            await proxy.pullDiff(7),
            await proxy.attach(7, { files: ["f1"] }),
          ];
        }),
      ),
    );

    expect(answers.flat()).toStrictEqual(
      Array.from({ length: 6 }, () => ({
        ok: false,
        status: 401,
        message: "No GitHub token is set",
      })),
    );
  });

  it("refuses a session Home doesn't know", async () => {
    const session = "proxy-unknown";

    await seed("proxy-someone-else", CANARY);

    const answer = await receive(session, "acme/widget", pushBody([[ONE, TWO, own(session)]]));

    expect(answer.status).toBe(403);
    expect(await vault()).toStrictEqual(["active"]);
  });
});
