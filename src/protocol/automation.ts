import { FeedSource, WatchInput } from "./feed.ts";
import { Cron, Result, Schema } from "effect";
import { Effort, Provider } from "../providers/contract.ts";
import { SessionId, Spend } from "./home.ts";

const label = (max: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(max));

const revision = Schema.Int.check(Schema.isGreaterThan(0));
export const TASK_KEY = "automation-task:";

export const TaskGate = Schema.Literals(["always", "commits", "activity", "failures", "custom"]);

export type TaskGate = typeof TaskGate.Type;

export const taskSettings = (gate: TaskGate | undefined, gateCode?: string) => {
  if (!gate) {
    return {};
  }

  return gate === "custom" && gateCode ? { gate, gateCode } : { gate };
};

const gate = Schema.optionalKey(TaskGate);
const gateCode = Schema.optionalKey(label(4000));

const mode = Schema.optionalKey(Schema.Literals(["task", "check", "feed"]));
const days = Schema.Literals(["daily", "weekdays", "weekly"]);
const time = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/u));
const weekday = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }));

export const RunModel = Schema.Struct({
  provider: Provider,
  model: label(128),
  effort: Effort,
  tag: Schema.optionalKey(Schema.String),
});

export type RunModel = typeof RunModel.Type;

export const AutomationArgs = Schema.Struct({
  mode,
  feed: Schema.optionalKey(WatchInput),
  gate,
  gateCode,
  action: Schema.Literals([
    "list",
    "inspect",
    "create",
    "edit",
    "pause",
    "resume",
    "run",
    "cancel",
    "delete",
  ]),
  id: Schema.optionalKey(SessionId),
  revision: Schema.optionalKey(revision),
  run: Schema.optionalKey(SessionId),
  before: Schema.optionalKey(revision),
  target: Schema.optionalKey(SessionId),
  name: Schema.optionalKey(label(80)),
  prompt: Schema.optionalKey(label(4000)),
  days: Schema.optionalKey(days),
  weekday: Schema.optionalKey(weekday),
  time: Schema.optionalKey(time),
  zone: Schema.optionalKey(label(80)),
  model: Schema.optionalKey(label(200)),
  effort: Schema.optionalKey(Effort),
  private: Schema.optionalKey(Schema.Boolean),
});

export type AutomationArgs = typeof AutomationArgs.Type;

export const Automation = Schema.Struct({
  mode,
  feed: Schema.optionalKey(FeedSource),
  gate,
  gateCode,
  id: SessionId,
  revision,
  target: SessionId,
  name: label(80),
  prompt: label(4000),
  days,
  weekday,
  time,
  zone: label(80),
  choice: RunModel,
  creator: Schema.NullOr(SessionId),
  editor: Schema.NullOr(SessionId),
  private: Schema.Boolean,
  sharedFrom: Schema.optionalKey(revision),
  next: Schema.NullOr(Schema.Number),
  failures: Schema.Int,
});

export type Automation = typeof Automation.Type;

export const Run = Schema.Struct({
  mode,
  gate,
  gateKey: Schema.optionalKey(Schema.String),
  id: SessionId,
  automation: SessionId,
  revision,
  choice: RunModel,
  prompt: Schema.optionalKey(label(4000)),
  source: Schema.optionalKey(SessionId),
  trigger: Schema.Literals(["manual", "scheduled"]),
  due: Schema.Number,
  started: Schema.Number,
  finished: Schema.NullOr(Schema.Number),
  status: Schema.Literals([
    "running",
    "skipped",
    "quiet",
    "posted",
    "completed",
    "needs_input",
    "failed",
    "cancelled",
    "unknown",
  ]),
  detail: Schema.String,
  actual: Schema.NullOr(Schema.String),
  spend: Schema.NullOr(Spend),
  brief: Schema.NullOr(Schema.String),
});

export type Run = typeof Run.Type;

export const AutomationView = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      rule: Automation,
      last: Schema.NullOr(Run),
      running: Schema.NullOr(SessionId),
    }),
  ),
  runs: Schema.Array(Run),
  before: Schema.NullOr(Schema.Number),
  selected: Schema.NullOr(SessionId),
  receipt: Schema.NullOr(SessionId),
});

export type AutomationView = typeof AutomationView.Type;

export const nextCheck = (
  rule: Pick<Automation, "days" | "weekday" | "time" | "zone">,
  after: number,
) => {
  if (!/^[a-z_]+(?:\/[a-z0-9_+-]+)*$/iu.test(rule.zone)) {
    return null;
  }

  const [hour, minute] = rule.time.split(":");
  const day = { daily: "*", weekdays: "1-5", weekly: String(rule.weekday) }[rule.days];
  const parsed = Cron.parse(`${Number(minute)} ${Number(hour)} * * ${day}`, rule.zone);

  return Result.isSuccess(parsed) ? Cron.next(parsed.success, after).getTime() : null;
};
