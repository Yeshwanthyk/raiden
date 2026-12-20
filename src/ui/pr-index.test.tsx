import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Row } from "../protocol/home.ts";
import { PrEntry } from "../protocol/session.ts";
import type { PrStatus } from "../protocol/session.ts";
import { Ui } from "../session/state.ts";
import { ComposerStatus } from "./chat.tsx";
import { matchesPull, pullIndex } from "./pr-index.ts";
import type { LoadedPrs } from "./pr-index.ts";
import { PrPanel } from "./pr.tsx";

const PR = {
  number: 7,
  url: "https://github.com/acme/widget/pull/7",
  title: "Add widget",
  body: "",
  author: { login: "acme", avatar: null },
  state: "open",
  base: "main",
  head: "raiden/widget",
  headSha: "a".repeat(40),
  mergeable: "mergeable",
  mergeStateStatus: "clean",
  reviewDecision: null,
  additions: 1,
  deletions: 0,
  files: 1,
  labels: [],
  reviewers: [],
  commits: [],
  commitCount: 1,
  comments: [],
  assets: [],
  checks: [],
  checksRollup: "none",
  threads: [],
  createdAt: "2026-11-23T00:00:00Z",
  updatedAt: "2026-11-24T00:00:00Z",
  closedAt: null,
} satisfies PrStatus;

const pull = (number: number, state: PrStatus["state"], repo = "acme/widget") => {
  const url = `https://github.com/${repo}/pull/${number}`;

  return PrEntry.cases.available.make({
    number,
    url,
    pr: { ...PR, number, url, state, updatedAt: new Date(number * 1000).toISOString() },
  });
};

const loaded = (...entries: ReadonlyArray<PrEntry>) =>
  ({
    state: "loaded",
    list: { latest: entries[0]?.number ?? null, entries },
  }) satisfies LoadedPrs;

const thread = {
  id: "thread",
  rev: 1,
  updated: 0,
  title: "Political theory",
  prompt: "",
  repo: "acme/widget",
  settled: true,
  ui: Ui.cases.ready.make({}),
} satisfies Row;

const banner = (ui: Ui) =>
  renderToStaticMarkup(<ComposerStatus row={{ ...thread, ui }} act={() => undefined} />);

const panel = (state: LoadedPrs) =>
  renderToStaticMarkup(
    <PrPanel
      endpoint={{ base: "https://raiden.test", session: thread.id, headers: {} }}
      loaded={state}
      media={[]}
      now={0}
      crew={[]}
      selected={undefined}
      onSelect={() => undefined}
      onRefresh={() => undefined}
      onSend={() => Promise.resolve()}
    />,
  );

describe("linked pull requests", () => {
  it("keeps open and merged PRs out of the composer while retaining recovery actions", () => {
    expect(banner(Ui.cases.pr_open.make({ number: 84 }))).toBe("");
    expect(banner(Ui.cases.pr_open.make({ number: 84, merged: true }))).toBe("");
    expect(banner(Ui.cases.error.make({ cause: "clone", detail: "Offline" }))).toContain("Retry");
  });

  it("offers unlink directly on active rows for this session", () => {
    const html = panel(loaded(pull(84, "open"), pull(83, "draft"), pull(72, "merged")));

    expect(html).toContain('aria-label="Unlink #84"');
    expect(html).toContain('aria-label="Unlink #83"');
    expect(html).not.toContain('aria-label="Unlink #72"');
  });

  it("keeps a lone finished PR in history until selected", () => {
    const html = panel(loaded(pull(72, "merged")));

    expect(html).toContain("No open pull requests.");
    expect(html).not.toContain('aria-label="Unlink #72"');
  });
});

describe("Captain pull requests", () => {
  it("keeps open work from settled threads visible and puts finished PRs in history", () => {
    const index = pullIndex(
      loaded(),
      [thread],
      new Map([[thread.id, loaded(pull(18, "merged"), pull(19, "open"), pull(20, "closed"))]]),
    );

    expect(index.active.map(({ entry }) => entry.number)).toEqual([19]);
    expect(index.active[0]?.local).toBe(false);
    expect(index.history.map(({ entry }) => entry.number)).toEqual([20, 18]);
    expect(index.history.filter((item) => matchesPull(item, "#18"))).toHaveLength(1);
    expect(index.history.every((item) => matchesPull(item, "THEORY"))).toBe(true);
    expect(index.history.every((item) => matchesPull(item, "widget"))).toBe(true);
  });

  it("counts a shared PR once, retains its sources and distinguishes the same number in another repo", () => {
    const sibling = { ...thread, id: "sibling" };

    const index = pullIndex(
      loaded(pull(3, "draft")),
      [thread, sibling],
      new Map([
        [thread.id, loaded(pull(3, "draft", "ACME/widget"))],
        [sibling.id, loaded(pull(3, "draft"), pull(3, "open", "acme/other"))],
      ]),
    );

    expect(index.count).toBe(2);
    expect(index.active[0]).toMatchObject({
      local: true,
      owner: undefined,
      sources: [thread, sibling],
    });
    expect(index.active[1]).toMatchObject({ local: false, owner: sibling });
  });

  it("keeps unavailable statuses, failed lookups and loading separate from finished work", () => {
    const missing = PrEntry.cases.unavailable.make({
      number: PR.number,
      url: PR.url,
      detail: "Unavailable",
    });

    const failed = { ...thread, id: "failed" };

    const index = pullIndex(
      loaded(missing),
      [thread, failed],
      new Map([[failed.id, { state: "failed", detail: "Offline" }]]),
    );

    expect(index.loading).toBe(true);
    expect(index.unknown.map(({ entry }) => entry)).toEqual([missing]);
    expect(index.failures).toEqual([{ row: failed, detail: "Offline" }]);
    expect(index.history).toHaveLength(0);
    expect(
      pullIndex(loaded(missing), [thread], new Map([[thread.id, loaded(pull(7, "open"))]])).active,
    ).toHaveLength(1);
  });
});
