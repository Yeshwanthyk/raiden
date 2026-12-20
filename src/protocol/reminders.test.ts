import { Schema } from "effect";
import { expect, it } from "vitest";
import { AutomationArgs, AutomationView } from "./automation.ts";
import { DeskView } from "./desk.ts";

const decodeArgs = Schema.decodeUnknownSync(Schema.fromJsonString(AutomationArgs));
const decodeAutomations = Schema.decodeUnknownSync(Schema.fromJsonString(AutomationView));
const decodeDesk = Schema.decodeUnknownSync(Schema.fromJsonString(DeskView));

const deadline = "2027-01-15T09:00:00+05:30";

it("preserves the exact reminder target and call through the API decoder", () => {
  const notice = {
    action: "create",
    name: "Rollout reminder",
    prompt: "Check the rollout dashboard",
    target: "thread",
    when: { afterMinutes: 30 },
    then: "notify",
    private: true,
  };

  const question = { ...notice, when: { at: deadline, call: "owner-ask:rollout-v2" } };

  expect(decodeArgs(JSON.stringify(notice))).toStrictEqual(notice);
  expect(decodeArgs(JSON.stringify(question))).toStrictEqual(question);
  expect(Schema.is(AutomationArgs)({ ...notice, when: { afterMinutes: 0 } })).toBe(false);
  expect(Schema.is(AutomationArgs)({ ...notice, when: { afterMinutes: 1.5 } })).toBe(false);
});

it("keeps scheduled creation and approval as distinct automation commands", () => {
  const scheduled = {
    action: "create",
    mode: "task",
    name: "Daily test run",
    prompt: "Run the smoke test",
    target: "thread",
    days: "daily",
    time: "09:00",
    zone: "UTC",
    model: "cloudflare/legacy-check-model",
    effort: "medium",
  };

  const approve = { action: "resume", id: "follow-up", revision: 3 };

  expect(decodeArgs(JSON.stringify(scheduled))).toStrictEqual(scheduled);
  expect(decodeArgs(JSON.stringify(approve))).toStrictEqual(approve);
  expect(Schema.is(AutomationArgs)({ ...approve, revision: 0 })).toBe(false);
});

it("keeps legacy scheduled rules and receipts readable alongside reminders awaiting approval", () => {
  const choice = { provider: "cloudflare", model: "legacy-check-model", effort: "medium" };

  const rule = {
    id: "calendar-rule",
    revision: 3,
    target: "thread",
    name: "Daily check",
    prompt: "Review the latest activity",
    days: "daily",
    weekday: 0,
    time: "09:00",
    zone: "UTC",
    choice,
    creator: null,
    editor: null,
    private: true,
    next: 1_800_000_000_000,
    failures: 0,
  };

  const last = {
    id: "run-3",
    automation: rule.id,
    revision: rule.revision,
    choice,
    trigger: "scheduled",
    due: 1_799_913_600_000,
    started: 1_799_913_600_100,
    finished: 1_799_913_600_200,
    status: "posted",
    detail: "Brief posted",
    actual: null,
    spend: null,
    brief: "thread:automation:calendar-rule:run-3",
  };

  const followUp = {
    ...rule,
    id: "follow-up",
    name: "Finish the rollout",
    when: { at: deadline },
    then: "resume",
    creator: "thread",
    next: null,
    coverage: "Awaiting owner approval",
  };

  const payload = {
    entries: [
      { rule, last, running: null },
      { rule: followUp, last: null, running: null },
    ],
    runs: [last],
    before: null,
    selected: null,
    receipt: null,
  };

  expect(decodeAutomations(JSON.stringify(payload))).toStrictEqual(payload);
});

it("accepts Desk snapshots before and after per-item snooze fields were added", () => {
  const legacy = { briefs: [], tracks: [], events: [] };

  const updated = {
    ...legacy,
    snoozed: [{ id: "thread:owner-ask:v1", until: 1_800_000_000_000 }],
    resurfaced: ["thread:owner-ask:v2"],
  };

  expect(decodeDesk(JSON.stringify(legacy))).toStrictEqual(legacy);
  expect(decodeDesk(JSON.stringify(updated))).toStrictEqual(updated);
});
