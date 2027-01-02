import { MAX_AGENTS_BYTES, persist } from "./checkout.ts";
import type { Checkout } from "./checkout.ts";
import { Diff } from "./diff.ts";
import { API_HOST, GIT_HOST, ROOT } from "./root.ts";
import { isScriptFailed, said } from "./sandbox.ts";
import type { ShipFailure } from "./state.ts";
import { MAX_UNTRACKED } from "./tree.ts";

const TOO_MANY_FILES = 6;

const NOTHING = 7;

const ENDED = /has no default branch|did not finish in/u;

const failure = (text: string) => {
  const reason: typeof ShipFailure.Type = /\b429\b|rate limit/iu.test(text)
    ? "rate_limited"
    : /\b40[134]\b|not found|forbidden|unauthori[sz]ed/iu.test(text)
      ? "refused"
      : /\[rejected\]|non-fast-forward/iu.test(text)
        ? "rejected"
        : "error";

  return reason;
};

const lasting = (text: string) => failure(text) !== "error" || ENDED.test(text);

const reasonIn = (text: string) =>
  text
    .replaceAll(`http://${GIT_HOST}/`, "https://github.com/")
    .split("\n")
    .map((line) => line.replace(/^(?:(?:Error|fatal|error|remote): )+/u, "").trim())
    .filter((line) => line !== "")
    .join("\n");

const HEAD_REF = /^([0-9a-f]{40}|[0-9a-f]{64}) HEAD\0([^\n]*)/u;

const SYMREF = /(?:^| )symref=HEAD:refs\/heads\/(\S+)/u;

export const parseHead = (body: string) => {
  let offset = 0;

  while (offset + 4 <= body.length) {
    const size = body.slice(offset, offset + 4);

    if (!/^[0-9a-f]{4}$/u.test(size)) {
      return undefined;
    }

    const length = Number.parseInt(size, 16);

    if (length === 0) {
      offset += 4;
      continue;
    }

    if (length < 4 || offset + length > body.length) {
      return undefined;
    }

    const line = body.slice(offset + 4, offset + length);

    offset += length;

    const match = HEAD_REF.exec(line);

    if (match !== null) {
      const head = match[1];

      const symref = SYMREF.exec(match[2] ?? "");

      const defaultBranch = symref?.[1];

      return head !== undefined && defaultBranch !== undefined
        ? ({ head, defaultBranch } as const)
        : undefined;
    }
  }

  return undefined;
};

type Proxy = { readonly fetch: (request: Request) => Promise<Response> };

const MISSING = 404;

const probeAgents = async (proxy: Proxy, repo: string, commit?: string) => {
  const at = commit === undefined ? "" : `?ref=${commit}`;

  try {
    const file = await proxy.fetch(
      new Request(`https://${API_HOST}/repos/${repo}/contents/AGENTS.md${at}`, {
        headers: { accept: "application/vnd.github.raw+json", "user-agent": "raiden" },
      }),
    );

    if (file.ok) {
      return new TextDecoder().decode((await file.arrayBuffer()).slice(0, MAX_AGENTS_BYTES));
    }

    await file.body?.cancel();

    return file.status === MISSING ? null : undefined;
  } catch {
    return undefined;
  }
};

const probeRefs = async (proxy: Proxy, repo: string) => {
  try {
    const refs = await proxy.fetch(
      new Request(`http://${GIT_HOST}/${repo}.git/info/refs?service=git-upload-pack`),
    );

    return refs.ok ? parseHead(await refs.text()) : undefined;
  } catch {
    return undefined;
  }
};

export const probeHead = async (proxy: Proxy, repo: string, commit?: string) => {
  const [refs, agents] = await Promise.all([
    probeRefs(proxy, repo),
    probeAgents(proxy, repo, commit),
  ]);

  return refs === undefined ? undefined : { ...refs, agents };
};

const SHA = /^[0-9a-f]{40}$/u;

export const probeCommit = async (proxy: Proxy, repo: string, ref: string) => {
  const path = ref.split("/").map(encodeURIComponent).join("/");

  const found = await proxy.fetch(
    new Request(`https://${API_HOST}/repos/${repo}/commits/${path}`, {
      headers: { accept: "application/vnd.github.sha", "user-agent": "raiden" },
    }),
  );

  const text = (await found.text()).trim();

  return found.ok && SHA.test(text) ? text : undefined;
};

export const clone = async (
  checkout: Checkout,
  repo: string,
  branch: string,
  sparse?: ReadonlyArray<string> | null,
) => {
  const started = Date.now();

  try {
    await checkout.sandbox.start();

    const paths = sparse ?? [];

    const answer = await persist(
      async () => said(checkout.sandbox, "clone", [ROOT, repo, branch, ...paths]),
      lasting,
    );

    const [head, defaultBranch] = answer.split(" ");

    if (head === undefined || defaultBranch === undefined) {
      return { ok: false, reason: `The clone of ${repo} said nothing.` } as const;
    }

    checkout.cloned(repo, branch, head, defaultBranch, sparse, Date.now() - started);
    checkout.touch();
    await checkout.save().catch(() => undefined);

    return { ok: true, head, defaultBranch } as const;
  } catch (error) {
    return { ok: false, reason: reasonIn(String(error)) } as const;
  }
};

export const inspect = async (checkout: Checkout, base: string) => {
  const old = checkout.legacy();

  if (old !== undefined) {
    return old.inspect(base);
  }

  const row = await checkout.latest();

  return row === undefined
    ? { changes: false, ahead: false }
    : { changes: row.changes === 1, ahead: row.head !== base };
};

export const unshipped = async (checkout: Checkout, base: string) => {
  const old = checkout.legacy();

  if (old !== undefined) {
    return old.unshipped(base);
  }

  try {
    const { head, changes } = await checkout.fresh();

    return changes === 1 || head !== base ? ("changed" as const) : ("clean" as const);
  } catch {
    return "unreadable" as const;
  }
};

export const savedDiff = (checkout: Checkout, base: string, row = checkout.saved()) => {
  if (row === undefined || row.stale !== 0 || row.note !== null) {
    return Diff.cases.unreadable.make({ reason: "not_ready" });
  }

  if (row.head === base && row.changes === 0) {
    return Diff.cases.clean.make({});
  }

  if (row.base !== base) {
    return Diff.cases.unreadable.make({ reason: "failed" });
  }

  if (row.full === 1) {
    return Diff.cases.unreadable.make({ reason: "too_many_files" });
  }

  const patch = checkout.patch(row);

  return patch === "" ? Diff.cases.clean.make({}) : Diff.cases.changed.make({ patch });
};

const patchOf = async (checkout: Checkout, base: string) => {
  const found = await checkout.fresh();

  if (found.base !== base && !(found.head === base && found.changes === 0)) {
    await checkout.wake();

    return savedDiff(checkout, base, await checkout.fresh());
  }

  return savedDiff(checkout, base, found);
};

export const diff = async (checkout: Checkout, base: string) => {
  const old = checkout.legacy();

  if (old !== undefined) {
    return old.diff(base);
  }

  return patchOf(checkout, base).catch(() => Diff.cases.unreadable.make({ reason: "failed" }));
};

export const commit = async (checkout: Checkout, base: string, message: string) => {
  try {
    await checkout.wake();
    checkout.touch();

    const head = await said(checkout.sandbox, "commit", [
      ROOT,
      base,
      String(MAX_UNTRACKED),
      message,
    ]);

    checkout.touch();
    await checkout.save();

    return { ok: true, head } as const;
  } catch (error) {
    if (isScriptFailed(error) && error.exit === TOO_MANY_FILES) {
      return { ok: false, reason: "too_many_files" } as const;
    }

    return isScriptFailed(error) && error.exit === NOTHING
      ? ({ ok: false, reason: "rejected" } as const)
      : ({ ok: false, reason: failure(String(error)) } as const);
  }
};

export type PushMode = "fast-forward" | "replace";

export const push = async (
  checkout: Checkout,
  repo: string,
  branch: string,
  head: string,
  mode: PushMode,
) => {
  try {
    await checkout.wake();
    await persist(
      async () => said(checkout.sandbox, "push", [ROOT, repo, branch, head, mode]),
      lasting,
    );

    return { ok: true } as const;
  } catch (error) {
    return { ok: false, reason: failure(String(error)) } as const;
  }
};
