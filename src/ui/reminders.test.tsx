import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { feedOf } from "../protocol/desk.ts";
import type { Brief, DeskView } from "../protocol/desk.ts";
import type { Automation, AutomationView, Run } from "../protocol/automation.ts";
import type { FeedSource } from "../protocol/feed.ts";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import { Automations, Detail, History, TriggerDetails, TriggerReview } from "./automations.tsx";
import { Desk } from "./desk.tsx";
import { grouped, InboxList } from "./inbox.tsx";
import { DeskContext, SessionsContext } from "./sessions.tsx";
import type { Sessions } from "./sessions.tsx";

const NOW = 1_800_000_000_000;

const THREAD = {
  id: "rollout",
  title: "Release rollout",
  prompt: "Roll out the release",
  kind: "session",
  parent: null,
  repo: "acme/web",
  rev: 2,
  updated: NOW - 3000,
  ui: Ui.cases.ready.make({}),
} satisfies Row;

const SESSIONS: Sessions = {
  rows: new Map([[THREAD.id, THREAD]]),
  boxes: new Map(),
  projects: ["acme/web"],
  desk: 0,
  connection: "open",
  loaded: true,
};

const render = async (node: ReactNode, path: string) => {
  const root = createRootRoute({
    component: () => <SessionsContext value={SESSIONS}>{node}</SessionsContext>,
  });

  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/desk" }),
      createRoute({ getParentRoute: () => root, path: "/automations" }),
      createRoute({ getParentRoute: () => root, path: "/s/$sessionId" }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });

  await router.load();

  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const notice = {
  id: "rollout:reminder:c8c98ac0-eb7c-4e8e-89eb-40b159504477",
  session: THREAD.id,
  title: "Check the rollout",
  body: "Verify the dashboard before leaving.",
  tone: "review",
  at: NOW - 1000,
  dismissed: false,
  actions: [],
  files: [],
  visual: null,
  html: null,
} satisfies Brief;

const older = {
  ...notice,
  id: "rollout:review-1",
  title: "Review the changelog",
  at: NOW - 2000,
};

const desk = (view: DeskView, item?: string) =>
  render(
    <DeskContext
      value={{
        view,
        loading: false,
        error: undefined,
        dismissed: () => undefined,
        snoozed: new Map(view.snoozed?.map(({ id, until }) => [id, until])),
        snooze: async () => undefined,
      }}
    >
      <Desk item={item} />
    </DeskContext>,
    "/desk",
  );

it("offers a reminder without replacing the existing automation entry point", async () => {
  const html = await render(
    <Automations id={undefined} target={undefined} run={undefined} />,
    "/automations",
  );

  expect(html).toContain("New reminder</button>");
  expect(html).toContain("New automation</button>");
});

it("moves only the snoozed notice to Later and offers Restore even when it is the last item", async () => {
  const state = {
    briefs: [older, notice],
    tracks: [],
    events: [],
    snoozed: [{ id: notice.id, until: NOW + 3_600_000 }],
  } satisfies DeskView;

  const selected = await desk(state, notice.id);

  expect(selected).toContain("Inbox <span>1</span>");
  expect(selected).toContain("Needs you<span>1</span>");
  expect(selected).toContain("Later<span>1</span>");
  expect(selected).toContain(`data-row="${notice.id}" data-status="review" aria-current="true"`);
  expect(selected).toContain('class="post-kind">Reminder</span>');
  expect(selected).toContain("Restore</button>");

  const only = await desk({ ...state, briefs: [notice] });

  expect(only).toContain("Later<span>1</span>");
  expect(only).not.toContain("Needs you<span>");
  expect(only).toContain("Restore</button>");
  expect(only).not.toContain(" Later</button>");
});

it("brings the same notice back ahead of older reviews when it resurfaces", async () => {
  const state = { briefs: [older, notice], tracks: [], events: [] };
  const before = await desk(state);
  const after = await desk({ ...state, resurfaced: [notice.id] });

  expect(before).toContain(`data-row="${older.id}" data-status="review" aria-current="true"`);
  expect(after).toContain(`data-row="${notice.id}" data-status="review" aria-current="true"`);
  expect(after).toContain("Needs you<span>2</span>");
  expect(after).not.toContain("Restore</button>");
  expect(after.match(/data-row="rollout:reminder:/gu)).toHaveLength(1);
  expect(after).toContain(" Later</button>");
});

const question = (call: string, question: string) =>
  Ui.cases.waiting.make({ call, question, options: [{ label: "Yes" }, { label: "No" }] });

it("does not carry a snooze to a different question in the same Thread", () => {
  const rows = new Map([
    [THREAD.id, { ...THREAD, ui: question("rollout-v2", "Proceed with the amended rollout?") }],
    ["other", { ...THREAD, id: "other", ui: question("other-call", "Publish the notes?") }],
  ]);

  const deferred = new Set(["rollout:rollout-v1", "other:other-call"]);
  const groups = grouped(feedOf(rows, { briefs: [], tracks: [], events: [] }, [...deferred]));

  const html = renderToStaticMarkup(
    <InboxList
      groups={groups}
      active="rollout:rollout-v2"
      now={NOW}
      rows={rows}
      deferred={deferred}
      select={() => undefined}
    />,
  );

  expect(html).toContain("Needs you<span>1</span>");
  expect(html).toContain("Later<span>1</span>");
  expect(html).toContain('data-row="rollout:rollout-v2" data-status="ask" aria-current="true"');
  expect(html).not.toContain('data-row="rollout:rollout-v1"');
});

const choice = {
  provider: "cloudflare",
  model: "legacy-check-model",
  effort: "medium",
} satisfies Automation["choice"];

const follow = (overrides: Partial<Automation> = {}) =>
  ({
    id: "follow-up",
    revision: 1,
    target: THREAD.id,
    name: "Follow-up",
    prompt: "Check the source",
    days: "daily",
    weekday: 0,
    time: "09:00",
    zone: "UTC",
    choice,
    creator: null,
    editor: null,
    private: true,
    next: NOW + 60_000,
    failures: 0,
    when: { afterMinutes: 30 },
    then: "notify",
    coverage: "Scheduled",
    ...overrides,
  }) satisfies Automation;

const source = {
  server: "github",
  revision: "r1",
  read: "get_issue",
  args: "{}",
} satisfies FeedSource;

const run = (overrides: Partial<Run> = {}) =>
  ({
    id: "run-1",
    automation: "follow-up",
    revision: 1,
    choice,
    trigger: "scheduled",
    due: NOW,
    started: NOW,
    finished: NOW + 1000,
    status: "posted",
    detail: "Reminder delivered.",
    actual: null,
    spend: null,
    brief: null,
    ...overrides,
  }) satisfies Run;

const view = (runs: Array<Run>) =>
  ({
    entries: [{ rule: follow(), last: runs[0] ?? null, running: null }],
    runs,
    before: null,
    selected: null,
    receipt: null,
  }) satisfies AutomationView;

it("distinguishes required evidence, legacy unchanged snapshots and crew verification", async () => {
  const each = await render(
    <TriggerDetails
      rule={follow({
        feed: source,
        when: { require: "each", intervalMinutes: 5, condition: "changed" },
      })}
      running={false}
    />,
    "/automations",
  );

  expect(each).toContain("Each occurrence");
  expect(each).toContain("complete occurrence history");
  expect(each).toContain("Snapshot every 5 minutes");
  expect(each).toContain("Coverage");
  expect(each).toContain("Scheduled");
  expect(each).toContain("Owner only");

  const absence = await render(
    <TriggerDetails
      rule={follow({
        feed: source,
        when: { require: "absence", condition: "unchanged", at: "2027-01-15T09:00:00Z" },
      })}
      running={false}
    />,
    "/automations",
  );

  expect(absence).toContain("Absence at deadline");
  expect(absence).toContain("complete history through the deadline");
  expect(absence).not.toContain("Legacy unchanged");

  const latest = await render(
    <TriggerDetails
      rule={follow({
        feed: source,
        when: { require: "latest", condition: "matches", field: "state", equals: "open" },
      })}
      running={false}
    />,
    "/automations",
  );

  expect(latest).toContain("Latest read");
  expect(latest).toContain("Cannot prove absence");
  expect(latest).not.toContain("snapshot equality");

  const legacy = await render(
    <TriggerDetails
      rule={follow({
        feed: source,
        when: { condition: "unchanged", at: "2027-01-15T09:00:00Z" },
      })}
      running={false}
    />,
    "/automations",
  );

  expect(legacy).toContain("Legacy unchanged");
  expect(legacy).toContain("snapshot equality only");
  expect(legacy).not.toContain("Absence at deadline");

  const reports = await render(
    <TriggerDetails
      rule={follow({ when: { crew: [THREAD.id], reports: true } })}
      running={false}
    />,
    "/automations",
  );

  expect(reports).toContain("Accepted assignment reports");
  expect(reports).not.toContain("Published terminal states only");

  const terminal = await render(
    <TriggerDetails rule={follow({ when: { crew: [THREAD.id] } })} running={false} />,
    "/automations",
  );

  expect(terminal).toContain("Published terminal states only");
  expect(terminal).toContain("do not prove the work succeeded");
  expect(terminal).not.toContain("Accepted assignment reports");
});

it("shows coverage, recovery, actual delivery, permission and approval apart from external effects", async () => {
  const rule = follow({
    private: false,
    coverage: "Delivery gap · checking current state only",
    then: "draft",
    feed: {
      ...source,
      action: { tool: "add_comment", revision: "r2", args: "{}", field: "body" },
    },
    when: {
      event: { name: "issue.updated", args: "{}", delivery: "webhook" },
      intervalMinutes: 10,
      require: "latest",
    },
  });

  const html = await render(<TriggerDetails rule={rule} running={false} />, "/automations");

  expect(html).toContain("Delivery gap · checking current state only");
  expect(html).toContain("Signed webhook + Snapshot every 10 minutes");
  expect(html).toContain("Home renews the subscription");
  expect(html).toContain("Shared with target");
  expect(html).toContain("Approval");
  expect(html).toContain("does not approve a future Feed action");

  const detail = await render(
    <Detail
      rule={follow({
        next: null,
        coverage: "Awaiting owner approval",
        when: { at: "2027-01-15T09:00:00Z" },
        then: "draft",
      })}
      running={null}
      commit={() => undefined}
      edit={() => undefined}
      busy={false}
    />,
    "/automations",
  );

  expect(detail).toContain("Awaiting owner approval");
  expect(detail).toContain("Approve and enable");
  expect(detail).toContain("does not approve a future Feed action");
  expect(detail).toContain("Owner only");
});

it("shows actual model, unknown recovery and authorized admission in run receipts", async () => {
  const html = await render(
    <History
      view={view([
        run({
          id: "run-1",
          status: "completed",
          detail: "Recovered the chat's prior admission.",
          actual: "cloudflare/legacy-check-model",
          admitted: true,
        }),
        run({
          id: "run-2",
          status: "unknown",
          detail: "Could not confirm the original chat admission.",
          actual: null,
        }),
      ])}
      rule={follow({ when: { afterMinutes: 30 }, then: "resume" })}
      busy={false}
      only={undefined}
      older={() => undefined}
    />,
    "/automations",
  );

  expect(html).toContain("Actual model · cloudflare/legacy-check-model");
  expect(html).toContain("Admission authorized");
  expect(html).toContain("may still finish after a pause");
  expect(html).toContain("Not retried automatically");
  expect(html).toContain("Check the linked chat or source before replacing");
});

it("reviews evidence, coverage, delivery, cost, permission and approval before creation", async () => {
  const plan = {
    rule: follow({
      next: null,
      coverage: "Awaiting owner approval",
      private: false,
      when: { require: "latest", condition: "changed" },
      feed: source,
    }),
    evidence: "Current snapshot only",
    cost: "No model",
    approval: true,
    delivery: "Scheduled",
  } satisfies NonNullable<AutomationView["preview"]>;

  const html = await render(<TriggerReview plan={plan} />, "/automations");

  expect(html).toContain("Trigger review");
  expect(html).toContain("Current snapshot only");
  expect(html).toContain("Cannot prove absence");
  expect(html).toContain("Awaiting owner approval");
  expect(html).toContain("Scheduled");
  expect(html).toContain("No model");
  expect(html).toContain("Shared with target");
  expect(html).toContain("Paused until the owner approves and enables it");
  expect(html).toContain("Approval enables this trigger only");
});
