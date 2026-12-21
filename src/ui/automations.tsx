import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { automation, feedView } from "../protocol/client.ts";
import { asksOf } from "../protocol/desk.ts";
import { actionServer } from "../protocol/feed.ts";
import type { FeedView } from "../protocol/feed.ts";
import { nextCheck, TaskGate, taskSettings } from "../protocol/automation.ts";
import type {
  Automation,
  AutomationArgs,
  AutomationView,
  Run,
  RunModel,
} from "../protocol/automation.ts";
import { displayName, spentLabel } from "../protocol/list.ts";
import { effortFor, startingModel, unlocked } from "../providers/contract.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { Ui } from "../session/state.ts";
import { Icon } from "./icon.tsx";
import { SidebarButton, useNow } from "./layout.tsx";
import { ModelMenu, useModels } from "./model-picker.tsx";
import { PAGE, useSessions } from "./sessions.tsx";
import { FIRST_DEFAULTS, useDefaults } from "./settings.tsx";
import "./automations.css";
import { WatchSummary } from "./watch-summary.tsx";
import { FeedFields, useFeed } from "./watch.tsx";

const week = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const when = (at: number, zone?: string) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
  });

const cadence = (rule: Automation) =>
  ({ daily: "Daily", weekdays: "Weekdays", weekly: week[rule.weekday] })[rule.days];

const modelName = (choice: RunModel) =>
  choice.provider + "/" + (choice.tag ?? choice.model) + " · " + choice.effort;

const gates = {
  always: "Every time",
  commits: "Default branch changes",
  activity: "Published activity changes",
  failures: "Failing sessions change",
  custom: "Custom JavaScript",
} satisfies Record<TaskGate, string>;

const hints = {
  commits: "Runs once, then only when the GitHub default branch points to a different commit.",
  activity: "Runs once, then only when published session or Desk activity changes.",
  failures: "Runs when at least one session is failing and the set of errors has changed.",
  custom:
    "Use facts.sessions, facts.briefs and facts.tracks. Return true, false or { wakeAgent: true, key: 'version' }. No network, files or tools.",
};

const outcomes = {
  completed: "Completed",
  needs_input: "Needs input",
  posted: "Brief posted",
  quiet: "Quiet",
  failed: "Failed",
  running: "Running",
  cancelled: "Cancelled",
  skipped: "Skipped",
  unknown: "Interrupted",
};

const preparedInFeed = (rule: Automation, run: Run) =>
  run.mode === "feed" && run.status === "posted" && (!rule.when || rule.then === "draft");

const Outcome = ({ rule, run }: { rule: Automation; run: Run }) => (
  <span className="check-status" data-status={run.status}>
    {preparedInFeed(rule, run) ? "Prepared for Feed" : outcomes[run.status]}
  </span>
);

type Mode = "task" | "check" | "feed";

const modeNames = { task: "Task", check: "Check", feed: "MCP feed" } as const;

const modeLabels = {
  task: "Run a task · Fresh Thread",
  check: "Check activity · Read only",
  feed: "Prepare for Feed · MCP watch",
} as const;

const nameHints = {
  task: "Daily test run",
  check: "Morning release check",
  feed: "New issue watch",
} as const;

const promptLabels = {
  task: "What should the agent do?",
  check: "What should the model check?",
  feed: "What should the watch prepare?",
} as const;

const promptHints = {
  task: "Run the test suite, fix failures and verify the changes.",
  check: "Flag newly failing Threads that still need attention.",
  feed: "Prepare a draft reply when a new issue is assigned to me.",
} as const;

const modeName = (mode: Automation["mode"]) => modeNames[mode ?? "check"];

const modeLabel = (mode: Automation["mode"]) => modeLabels[mode ?? "check"];

const awaitingApproval = (rule: Automation) =>
  rule.next === null && rule.coverage === "Awaiting owner approval";

const triggerStatus = (rule: Automation) =>
  rule.ended
    ? "Ended"
    : awaitingApproval(rule)
      ? "Awaiting owner approval"
      : rule.next === null
        ? "Paused"
        : rule.feed || rule.when?.crew
          ? "Active"
          : "Scheduled";

const triggerName = (rule: Automation) =>
  rule.when?.call
    ? "Question reminder"
    : rule.feed
      ? "MCP follow-up"
      : rule.when?.crew
        ? "Crew follow-up"
        : rule.then === "resume"
          ? "One-shot follow-up"
          : "One-shot reminder";

const exactTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });

type Commit = (args: AutomationArgs) => void;

type Route = {
  id: string | undefined;
  target: string | undefined;
  run: string | undefined;
  suggestion?: string | undefined;
};

type Suggestion = {
  target: string;
  prompt: string;
  duplicate: boolean | undefined;
};

const Editor = ({
  rule,
  preset,
  suggestion,
  watch = false,
  commit,
  cancel,
  busy,
}: {
  rule: Automation | undefined;
  preset: string | undefined;
  suggestion?: Suggestion | undefined;
  watch?: boolean;
  commit: Commit;
  cancel: () => void;
  busy: boolean;
}) => {
  const { rows } = useSessions();
  const { defaults } = useDefaults();
  const { status } = useModels(true);
  const [revision] = useState(rule?.revision);
  const [target, setTarget] = useState(rule?.target ?? suggestion?.target ?? preset ?? "");

  const [mode, setMode] = useState<Mode>(
    rule ? (rule.mode ?? (rule.feed ? "feed" : "check")) : watch ? "feed" : "task",
  );

  const watching = mode === "feed";

  const [gate, setGate] = useState<TaskGate>(rule?.gate ?? "always");
  const feed = useFeed(rule, mode === "feed");

  const [code, setCode] = useState(
    rule?.gateCode ?? 'return facts.sessions.some(s => s.ui._tag === "error");',
  );

  const [prompt, setPrompt] = useState(rule?.prompt ?? suggestion?.prompt ?? "");
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const missingRepo = mode === "task" && gate === "commits" && !rows.get(target)?.repo;

  const importFile = async (file: File) => {
    setReading(true);
    setFileError(undefined);

    try {
      const text = file.size <= 16_000 ? (await file.text()).trim() : "";

      if (!text || text.length > 4000 || text.includes("\0")) {
        setFileError("Choose a Markdown file with 1 to 4,000 characters.");

        return;
      }

      setPrompt(text);
    } catch {
      setFileError("Could not read this Markdown file.");
    } finally {
      setReading(false);
    }
  };

  const [days, setDays] = useState<Automation["days"]>(
    rule?.days ?? (suggestion ? "weekly" : "weekdays"),
  );

  const [weekday, setWeekday] = useState(rule?.weekday ?? 1);
  const [time, setTime] = useState(rule?.time ?? "09:00");
  const [zone, setZone] = useState(rule?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [selected, choose] = useState<ModelChoice | undefined>(rule?.choice);
  const tier = rows.get(target)?.kind === "captain" ? "captain" : "thread";
  const choice: ModelChoice = selected ?? startingModel((defaults ?? FIRST_DEFAULTS)[tier], status);
  const locked = status !== undefined && !unlocked(status, choice.provider);
  const schedule = { days, weekday, time, zone: zone.trim() };
  const now = useNow();
  const next = zone && time ? nextCheck(schedule, now) : null;
  const following = next === null ? null : nextCheck(schedule, next);

  const options = [...rows.values()].filter(
    (row) =>
      row.kind !== "subagent" &&
      !Ui.guards.deleted(row.ui) &&
      (!row.settled || row.id === rule?.target || row.id === suggestion?.target),
  );

  return (
    <form
      className="check-form"
      onSubmit={(event) => {
        event.preventDefault();

        if (suggestion && suggestion.duplicate !== false) {
          return;
        }

        const data = new FormData(event.currentTarget);

        const action =
          rule && revision
            ? ({ action: "edit", id: rule.id, revision } as const)
            : ({ action: "create" } as const);

        const shared = {
          ...action,
          ...schedule,
          target,
          name: String(data.get("name")).trim(),
          prompt: prompt.trim(),
          ...taskSettings(mode === "task" ? gate : undefined, code.trim()),
          private: data.has("private"),
          model: choice.provider + "/" + choice.model,
          effort: effortFor(choice.provider, choice.model, choice.effort),
        };

        if (mode === "feed") {
          if (!feed.source) {
            return;
          }

          commit({ ...shared, mode: "feed", feed: feed.source });

          return;
        }

        commit({ ...shared, mode });
      }}
    >
      <h2>
        {watching
          ? rule
            ? "Edit watch"
            : "New watch"
          : rule
            ? "Edit automation"
            : "New automation"}
      </h2>
      <label>
        Name
        <input
          name="name"
          maxLength={80}
          required
          defaultValue={rule?.name}
          placeholder={nameHints[mode]}
        />
      </label>
      <label>
        Captain or Thread
        <select
          value={target}
          required
          disabled={!!rule}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="" disabled>
            Choose a target
          </option>
          {options.map((row) => (
            <option key={row.id} value={row.id}>
              {row.kind === "captain" ? "Captain" : "Thread"} · {displayName(row)}
              {options.some(
                (other) => other.id !== row.id && displayName(other) === displayName(row),
              )
                ? " · " + row.id
                : ""}
            </option>
          ))}
        </select>
      </label>
      {!options.length ? (
        <p>
          Create a <Link to="/">Captain or Thread</Link> first.
        </p>
      ) : null}
      <label>
        Action
        <select
          value={mode}
          onChange={(event) => {
            const value = event.target.value;

            if (value === "task" || value === "check" || value === "feed") {
              setMode(value);
            }
          }}
        >
          <option value="task">Run a task</option>
          <option value="check">Check activity · read only</option>
          <option value="feed">Prepare for Feed · MCP watch</option>
        </select>
      </label>
      <div className="check-instructions">
        <div className="check-heading">
          <label htmlFor="check-prompt">{promptLabels[mode]}</label>
          <button
            type="button"
            className="check-link"
            disabled={reading}
            onClick={() => input.current?.click()}
          >
            {prompt ? "Replace from .md" : "Import .md"}
          </button>
          <input
            ref={input}
            type="file"
            hidden
            accept=".md,.markdown,text/markdown"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";

              if (file) {
                void importFile(file);
              }
            }}
          />
        </div>
        <label>
          <textarea
            name="prompt"
            rows={4}
            maxLength={4000}
            required
            id="check-prompt"
            value={prompt}
            readOnly={reading}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={promptHints[mode]}
          />
        </label>
        {fileError ? <span role="alert">{fileError}</span> : null}
      </div>
      {mode === "task" ? (
        <>
          <p>
            Each run starts a fresh Thread without the original chat or unsaved changes.{" "}
            {target && !rows.get(target)?.repo
              ? "This workspace supports file tools without a terminal."
              : "The agent can edit files and run commands using the project’s runner."}{" "}
            Connected tools may change external systems. Results go to Desk.
          </p>
          <label>
            Run when
            <select
              value={gate}
              onChange={(event) => {
                const value = TaskGate.literals.find((g) => g === event.target.value);

                if (value) {
                  setGate(value);
                }
              }}
            >
              {TaskGate.literals.map((g) => (
                <option key={g} value={g} disabled={g === "commits" && !rows.get(target)?.repo}>
                  {gates[g]}
                </option>
              ))}
            </select>
          </label>
          {gate !== "always" ? (
            <p>
              {missingRepo ? "Choose a target with a GitHub project." : hints[gate]} Skips use zero
              tokens, including Run now.
            </p>
          ) : null}
          {gate === "custom" ? (
            <label>
              Gate code
              <textarea
                rows={4}
                maxLength={4000}
                required
                value={code}
                spellCheck={false}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
          ) : null}
        </>
      ) : null}
      {mode === "check" ? (
        <p>
          Reads published activity and Desk updates for this {tier}
          {tier === "captain" ? " and its crew" : ""}. New findings go to Desk. No tools or chat
          messages.
        </p>
      ) : null}
      {mode === "feed" ? (
        <>
          <p>
            Reads one MCP source on schedule. Unchanged source content uses zero tokens. Changed
            content goes to the selected model with the instructions above. Prepared items appear in
            Feed with an editable draft. Review before any action runs.
          </p>
          <FeedFields feed={feed} />
        </>
      ) : null}
      <div className="check-fields">
        <label>
          Repeat
          <select
            value={days}
            onChange={(event) => {
              const value = event.target.value;

              if (value === "weekly" || value === "daily" || value === "weekdays") {
                setDays(value);
              }
            }}
          >
            <option value="daily">Daily</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekly">Weekly</option>
          </select>
        </label>
        {days === "weekly" ? (
          <label>
            Day
            <select value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>
              {week.map((day, i) => (
                <option key={day} value={i}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Time
          <input
            required
            type="time"
            value={time}
            onChange={(event) => setTime(event.target.value)}
          />
        </label>
        <label>
          Time zone
          <input
            required
            value={zone}
            list="check-zones"
            onChange={(event) => setZone(event.target.value)}
          />
        </label>
        <datalist id="check-zones">
          {Intl.supportedValuesOf("timeZone").map((name) => (
            <option value={name} key={name} />
          ))}
        </datalist>
      </div>
      <p>
        {next && following
          ? "Next dates · " +
            when(next, zone.trim()) +
            " and " +
            when(following, zone.trim()) +
            " (" +
            zone.trim() +
            ")"
          : "Enter a valid time and IANA time zone."}
      </p>
      <div className="check-model">
        <strong>Run model</strong>
        <ModelMenu
          status={status}
          label="Run model"
          saving={false}
          value={choice}
          below
          onChoose={choose}
        />
      </div>
      {locked ? (
        <p>
          <Link to="/settings">Connect this provider</Link> or choose another model.
        </p>
      ) : null}
      {choice.provider === "ollama" ? (
        <p>Save with the current Ollama tag · {status?.ollamaModel}</p>
      ) : null}
      {status?.local ? <p>Local schedules run only while this server is running.</p> : null}
      <label className="check-private">
        <input
          key={mode}
          type="checkbox"
          name="private"
          defaultChecked={rule?.private ?? mode === "feed"}
        />{" "}
        Only I can manage this automation and view its history
      </label>
      {mode === "feed" ? (
        <p>
          When shared, the target and its Captain can manage this watch within their MCP access.
          Only you can approve actions in Feed.
        </p>
      ) : null}
      {suggestion && suggestion.duplicate === true ? (
        <p>An automation with this target and instructions already exists.</p>
      ) : suggestion && suggestion.duplicate === undefined ? (
        <p>Checking existing automations…</p>
      ) : null}
      <div className="check-actions">
        <button
          type="submit"
          className="check-button primary"
          disabled={
            busy ||
            reading ||
            missingRepo ||
            !next ||
            !target ||
            locked ||
            !status ||
            (mode === "feed" && (!feed.source || !feed.consent)) ||
            (suggestion !== undefined && suggestion.duplicate !== false)
          }
        >
          {watching
            ? rule
              ? "Save watch"
              : "Create watch"
            : rule
              ? "Save changes"
              : "Create automation"}
        </button>
        <button className="check-button" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
};

const approvalNote =
  "Approval enables this trigger only; it does not approve a future Feed action or external change.";

const evidenceOf = (rule: Automation) => {
  const trigger = rule.when;

  if (!trigger) {
    return "";
  }

  if (trigger.require) {
    return {
      latest:
        "Latest read · current snapshot only. Cannot prove absence; changes between reads can be missed.",
      each: "Each occurrence · complete occurrence history with stable IDs, verified on first read.",
      absence:
        "Absence at deadline · complete history through the deadline. Unknown coverage blocks delivery.",
    }[trigger.require];
  }

  if (trigger.condition === "unchanged") {
    return "Legacy unchanged · snapshot equality only. Intermediate changes can be missed; not verified as absence.";
  }

  if (trigger.crew) {
    return trigger.reports
      ? "Accepted assignment reports (opt-in)."
      : "Published terminal states only. Terminal states do not prove the work succeeded.";
  }

  if (trigger.call) {
    return "Exact unanswered question.";
  }

  if (trigger.at && !rule.feed) {
    return "Scheduled time";
  }

  return trigger.condition === "matches"
    ? "Current snapshot on change; a missing field is unverified, not a negative match."
    : "Current snapshot only.";
};

const deliveryOf = (rule: Automation) => {
  const trigger = rule.when;

  if (!trigger) {
    return "";
  }

  const parts = [
    trigger.event?.delivery === "webhook" ? "Signed webhook" : trigger.event ? "Polled events" : "",
    trigger.intervalMinutes ? "Snapshot every " + trigger.intervalMinutes + " minutes" : "",
    trigger.crew ? "Crew publication" : "",
    trigger.call
      ? "Desk question resurface"
      : trigger.at || trigger.afterMinutes
        ? "Deadline notice"
        : "",
  ].filter(Boolean);

  return parts.length ? parts.join(" + ") : "Scheduled";
};

const recoveryOf = (rule: Automation) => {
  const trigger = rule.when;

  if (!trigger) {
    return "";
  }

  if (trigger.call) {
    return "Answered, withdrawn or replaced questions end quietly. No new question or message is created.";
  }

  if (trigger.crew) {
    return "Captured assignments are checked; if they no longer match, this ends instead of following replacements.";
  }

  if (trigger.event?.delivery === "webhook") {
    return "Home renews the subscription and preserves pending work. After a gap, history rules require complete coverage. A snapshot alone can miss intermediate changes.";
  }

  if (trigger.event?.delivery === "poll") {
    return "Home polls events in pages and saves the cursor with accepted work. Resume recovers the saved cursor and pending work.";
  }

  if (trigger.condition === "unchanged" || trigger.require === "absence") {
    return "Incomplete evidence blocks delivery. After three failed checks the rule pauses for review.";
  }

  if (!rule.feed && rule.then === "notify") {
    return "If the server is offline, the reminder arrives when it returns.";
  }

  return "Home checks for an existing admission before retrying. Check the receipt for an interrupted draft.";
};

const permissionOf = (rule: Automation) =>
  rule.private
    ? "Owner only · only you can manage this rule and view its history."
    : "Shared with target · the target and its Captain can manage within MCP access; only you can approve actions or change the source.";

const TriggerFact = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </>
);

export const TriggerReview = ({ plan }: { plan: NonNullable<AutomationView["preview"]> }) =>
  !plan.rule.feed && plan.rule.then === "notify" && plan.rule.when?.at ? (
    <dl className="check-trigger">
      <TriggerFact label="Delivery">
        {plan.rule.when.call ? "Bring back this question in Desk" : "Desk and the linked chat"}
      </TriggerFact>
      <TriggerFact label="Cost">{plan.cost}</TriggerFact>
      <TriggerFact label="Access">
        {plan.rule.private ? "Only you can manage this reminder." : "Shared with the chat."}
      </TriggerFact>
      <TriggerFact label="Recovery">{recoveryOf(plan.rule)}</TriggerFact>
    </dl>
  ) : (
    <section className="check-review" aria-label="Trigger review">
      <h3>Trigger review</h3>
      <dl className="check-trigger">
        <TriggerFact label="Evidence">
          {plan.evidence}
          {plan.rule.when?.require === "latest" ? " Cannot prove absence." : null}
        </TriggerFact>
        <TriggerFact label="Coverage">
          {plan.rule.coverage ?? (plan.approval ? "Awaiting owner approval" : "Scheduled")}
        </TriggerFact>
        <TriggerFact label="Delivery">{plan.delivery}</TriggerFact>
        <TriggerFact label="Cost">{plan.cost}</TriggerFact>
        <TriggerFact label="Permission">{permissionOf(plan.rule)}</TriggerFact>
        <TriggerFact label="Recovery">{recoveryOf(plan.rule)}</TriggerFact>
        <TriggerFact label="Approval">
          {plan.approval ? "Paused until the owner approves and enables it. " : "Enabled on save. "}
          {approvalNote}
        </TriggerFact>
      </dl>
    </section>
  );

const MAX_REMINDER_DELAY = 525_600;

const isFuture = (at: number) => at > Date.now();

const Reminder = ({
  preset,
  commit,
  cancel,
  busy,
}: {
  preset: string | undefined;
  commit: Commit;
  cancel: () => void;
  busy: boolean;
}) => {
  const { rows } = useSessions();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [question, setQuestion] = useState(false);
  const [relative, setRelative] = useState(true);
  const [askId, setAskId] = useState("");
  const [invalid, setInvalid] = useState<string>();
  const [checking, setChecking] = useState(false);

  const [review, setReview] = useState<{
    args: AutomationArgs;
    plan: NonNullable<AutomationView["preview"]>;
  }>();

  const targets = [...rows.values()].filter(
    (row) => row.kind !== "subagent" && !Ui.guards.deleted(row.ui) && !row.settled,
  );

  const eligible = new Set(targets.map((row) => row.id));
  const asks = asksOf(rows).filter((ask) => ask.call && eligible.has(ask.row.id));
  const ask = asks.find((item) => item.id === askId);

  const targetRow = review && rows.get(review.args.target ?? "");

  return (
    <>
      {review ? (
        <>
          <h2>{review.plan.rule.name}</h2>
          <p>
            {targetRow ? displayName(targetRow) : review.args.target} ·{" "}
            {review.args.when?.afterMinutes
              ? review.args.when.afterMinutes +
                (review.args.when.afterMinutes === 1 ? " minute" : " minutes") +
                " after saving"
              : exactTime(Date.parse(review.plan.rule.when?.at ?? ""))}
          </p>
          <p className="check-prompt">
            {review.args.when?.call ? ask?.question : review.args.prompt}
          </p>
          <TriggerReview plan={review.plan} />
          {invalid ? <p role="alert">{invalid}</p> : null}
          <div className="check-actions">
            <button
              type="button"
              className="check-button primary"
              disabled={
                busy || checking || !targetRow || !eligible.has(targetRow.id) || (question && !ask)
              }
              onClick={() => commit(review.args)}
            >
              Create reminder
            </button>
            <button
              type="button"
              className="check-button"
              disabled={busy || checking}
              onClick={() => {
                setReview(undefined);
                setInvalid(undefined);
              }}
            >
              Back to edit
            </button>
          </div>
        </>
      ) : null}
      <div hidden={!!review}>
        <form
          className="check-form"
          onSubmit={(event) => {
            event.preventDefault();
            setInvalid(undefined);
            const data = new FormData(event.currentTarget);
            const name = String(data.get("name") ?? "").trim();
            const prompt = question ? name : String(data.get("prompt") ?? "").trim();
            const target = question ? ask?.row.id : String(data.get("target") ?? "");
            const call = question ? ask?.call : undefined;
            const delay = Number(data.get("delay"));
            const due = new Date(String(data.get("due") ?? ""));

            if (!name || !prompt || !target || !eligible.has(target) || (question && !call)) {
              setInvalid(
                "Enter a name and choose an available chat or question. Add a message for a notice.",
              );

              return;
            }

            if (
              relative
                ? !Number.isInteger(delay) || delay < 1 || delay > MAX_REMINDER_DELAY
                : !isFuture(due.getTime())
            ) {
              setInvalid("Choose a future time or a delay between 1 and 525,600 minutes.");

              return;
            }

            const deadline = relative ? { afterMinutes: delay } : { at: due.toISOString() };

            const args = {
              action: "create",
              name,
              prompt,
              target,
              when: call ? { ...deadline, call } : deadline,
              then: "notify",
              private: true,
            } satisfies AutomationArgs;

            const check = async () => {
              setChecking(true);

              try {
                const result = await automation(PAGE, { ...args, action: "preview" });

                if (result.preview) {
                  setReview({ args, plan: result.preview });
                } else {
                  setInvalid("Could not review this reminder.");
                }
              } catch (error_) {
                setInvalid(String(error_));
              } finally {
                setChecking(false);
              }
            };

            void check();
          }}
        >
          <h2>New reminder</h2>
          <label>
            Reminder type
            <select
              value={question ? "question" : "notice"}
              onChange={(event) => setQuestion(event.target.value === "question")}
            >
              <option value="notice">Post a notice</option>
              <option value="question">Bring back an unanswered question</option>
            </select>
          </label>
          <label>
            Name
            <input name="name" maxLength={80} required />
          </label>
          {question ? (
            <>
              <label>
                Current question
                <select
                  required
                  value={ask ? askId : ""}
                  onChange={(event) => setAskId(event.target.value)}
                >
                  <option value="" disabled>
                    Choose a question
                  </option>
                  {asks.map((item) => (
                    <option key={item.id} value={item.id}>
                      {displayName(item.row)} · {item.question}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {askId && !ask
                  ? "That question is no longer current. Choose a question again."
                  : !asks.length
                    ? "No Captain or Thread has a current question."
                    : "If this exact question is still unanswered, it returns to Desk. No new question or message is created."}
              </p>
            </>
          ) : (
            <>
              <label>
                Captain or Thread
                <select
                  name="target"
                  required
                  defaultValue={preset && eligible.has(preset) ? preset : ""}
                >
                  <option value="" disabled>
                    Choose a target
                  </option>
                  {targets.map((row) => (
                    <option key={row.id} value={row.id}>
                      {displayName(row)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Message for Desk
                <textarea name="prompt" rows={3} maxLength={4000} required />
              </label>
            </>
          )}
          <div className="check-fields">
            <label>
              When
              <select
                value={relative ? "delay" : "date"}
                onChange={(event) => setRelative(event.target.value === "delay")}
              >
                <option value="delay">After a delay</option>
                <option value="date">At a date and time</option>
              </select>
            </label>
            {relative ? (
              <label>
                Delay (minutes)
                <input
                  key="delay"
                  name="delay"
                  type="number"
                  min={1}
                  max={MAX_REMINDER_DELAY}
                  defaultValue={60}
                  required
                />
              </label>
            ) : (
              <label>
                Local date and time ({tz})
                <input key="due" name="due" type="datetime-local" required />
              </label>
            )}
          </div>
          <p>Runs once. No model is used.</p>
          {invalid ? <p role="alert">{invalid}</p> : null}
          <div className="check-actions">
            <button
              type="submit"
              className="check-button primary"
              disabled={busy || checking || (question ? !ask : !targets.length)}
            >
              {checking ? "Reviewing…" : "Review reminder"}
            </button>
            <button className="check-button" type="button" disabled={busy} onClick={cancel}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </>
  );
};

export const TriggerDetails = ({ rule, running }: { rule: Automation; running: boolean }) => {
  const { rows } = useSessions();
  const trigger = rule.when;
  const source = rule.feed;

  if (!trigger) {
    return null;
  }

  const status = running && !rule.ended ? "Running" : triggerStatus(rule);
  const condition = trigger.condition ?? (source ? "changed" : undefined);

  const action = {
    resume: "Resume the linked chat",
    draft: "Prepare a draft for review in Desk",
    notify: trigger.call
      ? "Bring this question back to Desk if still unanswered"
      : "Post a notice to Desk",
  }[rule.then ?? "notify"];

  return (
    <dl className="check-trigger">
      <TriggerFact label="Status">{status}</TriggerFact>
      <TriggerFact label="Coverage">{rule.coverage ?? "Not recorded yet"}</TriggerFact>
      {trigger.at ? (
        <TriggerFact label="Deadline">
          <time dateTime={trigger.at}>{exactTime(Date.parse(trigger.at))}</time>
          <br />
          <code>{trigger.at}</code>
        </TriggerFact>
      ) : trigger.afterMinutes !== undefined ? (
        <TriggerFact label="Delay">{trigger.afterMinutes} minutes</TriggerFact>
      ) : null}
      {!running &&
      rule.next !== null &&
      !rule.ended &&
      rule.next !== Date.parse(trigger.at ?? "") ? (
        <TriggerFact label={source || trigger.crew ? "Next check" : "Due"}>
          {exactTime(rule.next)}
        </TriggerFact>
      ) : null}
      {trigger.call ? (
        <TriggerFact label="Question">
          <Link
            to="/s/$sessionId"
            params={{ sessionId: rule.target }}
            search={{ call: trigger.call }}
          >
            Open question
          </Link>
          <br />
          <code>{trigger.call}</code>
        </TriggerFact>
      ) : null}
      {trigger.crew ? (
        <TriggerFact label="When crew finish">
          <ul>
            {trigger.crew.map((id) => {
              const member = rows.get(id);

              return (
                <li key={id}>
                  <Link to="/s/$sessionId" params={{ sessionId: id }}>
                    {member ? `${displayName(member)} · ${id}` : id}
                  </Link>
                </li>
              );
            })}
          </ul>
        </TriggerFact>
      ) : null}
      {source ? (
        <>
          <TriggerFact label="MCP source">
            <code>
              {source.server} · {source.read}
            </code>
            <br />
            Revision <code>{source.revision}</code>
            <pre>{source.args}</pre>
          </TriggerFact>
          {source.action ? (
            <TriggerFact label="Proposed action">
              <code>
                {actionServer(source)} · {source.action.tool}
              </code>
              <br />
              Revision <code>{source.action.revision}</code>
              <pre>{source.action.args}</pre>
              {source.action.field ? (
                <>
                  Draft field · <code>{source.action.field}</code>
                </>
              ) : (
                "Fixed arguments"
              )}
            </TriggerFact>
          ) : null}
        </>
      ) : null}
      {trigger.event ? (
        <TriggerFact label="Event">
          <code>{trigger.event.name}</code>
          <pre>{trigger.event.args}</pre>
        </TriggerFact>
      ) : null}
      <TriggerFact label="Delivery">{deliveryOf(rule)}</TriggerFact>
      {condition ? (
        <TriggerFact label="Condition">
          {condition === "matches" ? (
            <>
              On change, <code>{trigger.field}</code> equals <code>{trigger.equals}</code>
            </>
          ) : (
            {
              changed: trigger.collection
                ? "Separate notice for each new or changed item · up to 8 cursor pages"
                : "Source value changed",
              unchanged: "Source value still unchanged at the deadline",
            }[condition]
          )}
        </TriggerFact>
      ) : null}
      <TriggerFact label="Evidence">{evidenceOf(rule)}</TriggerFact>
      <TriggerFact label="Recovery">{recoveryOf(rule)}</TriggerFact>
      <TriggerFact label="Permission">{permissionOf(rule)}</TriggerFact>
      {awaitingApproval(rule) || rule.feed?.action || rule.then === "draft" ? (
        <TriggerFact label="Approval">
          {awaitingApproval(rule) ? "Paused until approved and enabled. " : ""}
          {approvalNote}
        </TriggerFact>
      ) : null}
      <TriggerFact label="Then">{action}</TriggerFact>
      {rule.then === "draft" ? (
        <TriggerFact label="Draft model">{modelName(rule.choice)}</TriggerFact>
      ) : null}
    </dl>
  );
};

export const History = ({
  view,
  rule,
  busy,
  only,
  older,
}: {
  view: AutomationView;
  rule: Automation;
  busy: boolean;
  only: string | undefined;
  older: (cursor: number | undefined) => void;
}) => (
  <section className="check-history">
    <h3>Run history</h3>
    {only ? (
      <Link to="/automations" search={{ id: rule.id }}>
        All runs
      </Link>
    ) : null}
    {!view.runs.length ? (
      <p>
        {only
          ? "This run is unavailable."
          : rule.when
            ? "No runs recorded."
            : "No runs yet. Choose Run now to get started."}
      </p>
    ) : null}
    {view.runs.map((item) => (
      <details key={item.id} open={item.id === only || undefined}>
        <summary>
          <Outcome rule={rule} run={item} />
          <span>
            {when(item.started)} · {rule.when ? "automatic" : item.trigger}
          </span>
          <span>
            {item.mode === "feed" && item.status === "quiet" && !item.spend
              ? "0 tokens"
              : item.spend
                ? spentLabel(item.spend)
                : null}
          </span>
          <Icon name="chevronDown" size={14} />
        </summary>
        <div className="check-receipt">
          <strong>{item.detail}</strong>
          {item.status === "unknown" ? (
            <span>
              Not retried automatically. Check the linked chat or source before replacing.
            </span>
          ) : null}
          {item.admitted ? (
            <span>
              Admission authorized · the linked chat may still finish after a pause. Inspect the
              chat for the outcome.
            </span>
          ) : null}
          {item.status === "needs_input" ? (
            <span>
              {rule.when
                ? "Answer in the linked chat."
                : "Answer in the run Thread, then resume the schedule when ready."}
            </span>
          ) : null}
          {item.source ? (
            <Link to="/s/$sessionId" params={{ sessionId: item.source }}>
              {item.mode === "task" ? "Open run Thread" : "Open source"}
            </Link>
          ) : null}
          {item.prompt && item.prompt !== rule.prompt ? (
            <span>Original instructions · {item.prompt}</span>
          ) : null}
          {item.gate ? <span>Run when · {gates[item.gate]}</span> : null}
          {!rule.when || rule.then === "draft" ? (
            <span>Saved model · {modelName(item.choice)}</span>
          ) : null}
          <span>
            {item.actual
              ? "Actual model · " + item.actual
              : rule.when && rule.then !== "draft"
                ? null
                : item.status === "running"
                  ? "In progress"
                  : item.mode === "task" && !item.source
                    ? "No model called · 0 tokens"
                    : item.mode === "feed" && item.status === "quiet" && !item.spend
                      ? "Source unchanged · 0 tokens"
                      : item.status === "unknown" ||
                          item.status === "cancelled" ||
                          item.status === "failed"
                        ? "No usage returned"
                        : "No model called"}
            {item.spend ? " · " + item.spend.tokens.toLocaleString() + " tokens" : ""}
          </span>
          <span>
            Due {new Date(item.due).toLocaleString()} · Started{" "}
            {new Date(item.started).toLocaleString()}
            {item.finished ? " · Finished " + new Date(item.finished).toLocaleTimeString() : ""}
          </span>
          <span>
            Revision {item.revision} · Run {item.id}
          </span>
          {preparedInFeed(rule, item) ? (
            <Link to="/desk" search={{ item: item.id }}>
              Review prepared item in Feed
            </Link>
          ) : item.brief ? (
            <Link to="/desk" search={{ item: item.brief }}>
              {rule.when?.call ? "Open Desk question" : "Open Desk brief"}
            </Link>
          ) : null}
        </div>
      </details>
    ))}
    {view.before !== null ? (
      <button
        type="button"
        className="check-button"
        disabled={busy}
        onClick={() => older(view.before ?? undefined)}
      >
        Older runs
      </button>
    ) : null}
    {!only && view.runs[0]?.id !== view.entries[0]?.last?.id ? (
      <button type="button" className="check-button" onClick={() => older(undefined)}>
        Latest runs
      </button>
    ) : null}
  </section>
);

export const Detail = ({
  running,
  rule,
  commit,
  edit,
  busy,
}: {
  rule: Automation;
  commit: Commit;
  running: string | null;
  edit: () => void;
  busy: boolean;
}) => {
  const { rows } = useSessions();
  const { status } = useModels(!rule.when || rule.then === "draft");
  const [confirm, setConfirm] = useState(false);
  const approval = awaitingApproval(rule);
  const scheduled = rule.next !== null;
  const row = rows.get(rule.target);

  const change = (action: AutomationArgs["action"]) =>
    commit({ action, id: rule.id, revision: rule.revision });

  const who = (actor: string | null) => {
    const by = actor && rows.get(actor);

    return actor === null ? "you" : by ? displayName(by) : actor;
  };

  return (
    <>
      <h2>{rule.name}</h2>
      <Link to="/s/$sessionId" params={{ sessionId: rule.target }}>
        {row ? displayName(row) : rule.target}
      </Link>
      {rule.when && row ? (
        <>
          {" "}
          · <code>{rule.target}</code>
        </>
      ) : null}
      {rule.when ? (
        <>
          <p>{triggerName(rule)}</p>
          {rule.when.call && rule.prompt === rule.name ? null : (
            <p className="check-prompt">{rule.prompt}</p>
          )}
          <TriggerDetails rule={rule} running={running !== null} />
        </>
      ) : (
        <>
          {rule.feed ? null : <p>{modeLabel(rule.mode)}</p>}
          {rule.mode === "task" ? <p>Run when · {gates[rule.gate ?? "always"]}</p> : null}
          {rule.feed ? (
            <WatchSummary
              source={rule.feed}
              access={rule.private ? "Owner only" : "Shared with target"}
              creator={who(rule.creator)}
              editor={who(rule.editor)}
            />
          ) : null}
          {rule.gateCode ? (
            <details>
              <summary>Gate code</summary>
              <pre className="check-prompt">{rule.gateCode}</pre>
            </details>
          ) : null}
          <p className="check-prompt">{rule.prompt}</p>
          <p>
            {cadence(rule)} at {rule.time} · {rule.zone}
            <br />
            {rule.next ? "Next run " + when(rule.next, rule.zone) : "Paused"} ·{" "}
            {modelName(rule.choice)}
          </p>
        </>
      )}
      {(!rule.when || rule.then === "draft") &&
      status &&
      (!unlocked(status, rule.choice.provider) ||
        (rule.choice.provider === "ollama" && rule.choice.tag !== status.ollamaModel)) ? (
        <Link to="/settings">Needs connection</Link>
      ) : null}
      {!rule.when && rule.feed ? null : (
        <p>
          Created by {who(rule.creator)} · Last edited by {who(rule.editor)}
          {rule.when ? null : (
            <> · {rule.private ? "Owner only" : "Shared with target"} · Results go to Desk</>
          )}
        </p>
      )}
      {approval && !rule.ended ? (
        <p>
          This agent-created rule is paused. Review the saved trigger and action before enabling it.{" "}
          {approvalNote}
        </p>
      ) : null}
      {rule.ended ? (
        <p>
          Ended · this rule will not run again. Read the last receipt to see whether it delivered,
          went quiet or was cancelled.
        </p>
      ) : null}
      <div className="check-actions">
        {!rule.when && !rule.ended ? (
          <button
            className="check-button primary"
            type="button"
            disabled={busy || !rule.next}
            onClick={() =>
              running
                ? commit({ action: "cancel", id: rule.id, revision: rule.revision, run: running })
                : change("run")
            }
          >
            <Icon name={running ? "stop" : "play"} size={13} />
            {running ? "Cancel run" : "Run now"}
          </button>
        ) : null}
        {!rule.ended ? (
          <button
            className={approval ? "check-button primary" : "check-button"}
            type="button"
            disabled={busy}
            onClick={() => change(scheduled ? "pause" : "resume")}
          >
            {approval ? "Approve and enable" : scheduled ? "Pause" : "Resume"}
          </button>
        ) : null}
        {!rule.when && !rule.ended ? (
          <button className="check-button" type="button" disabled={busy} onClick={edit}>
            Edit
          </button>
        ) : null}
        <button
          className="check-button danger"
          type="button"
          disabled={busy}
          onClick={() => setConfirm(!confirm)}
        >
          {confirm ? "Keep" : "Delete"}
        </button>
      </div>
      {confirm ? (
        <p>
          Remove this automation and its run history?{" "}
          <button
            className="check-button danger"
            type="button"
            disabled={busy}
            onClick={() => change("delete")}
          >
            Delete permanently
          </button>
        </p>
      ) : null}
    </>
  );
};

export const Automations = ({ id, target, run, suggestion }: Route) => {
  const { desk, rows, connection } = useSessions();
  const navigate = useNavigate();
  const [view, setView] = useState<AutomationView>();
  const [editing, setEditing] = useState<"automation" | "watch" | "reminder">();
  const [dismissed, setDismissed] = useState(false);
  const [suggestions, setSuggestions] = useState<FeedView["suggestions"]>();
  const [suggestionError, setSuggestionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [before, older] = useState<number>();
  const [refresh, reload] = useState(0);
  const writing = useRef(false);
  const rule = id ? view?.entries[0]?.rule : undefined;
  const watch = suggestion === "watch" && !dismissed;
  const suggestionId = suggestion && suggestion !== "watch" && !dismissed ? suggestion : undefined;

  useEffect(() => {
    if (!suggestionId) {
      return;
    }

    let fresh = true;

    const load = async () => {
      try {
        const result = await feedView(PAGE);

        if (fresh) {
          setSuggestions(result.suggestions);
          setSuggestionError(undefined);
        }
      } catch (error_) {
        if (fresh) {
          setSuggestionError(String(error_));
        }
      }
    };

    void load();

    return () => {
      fresh = false;
    };
  }, [suggestionId, desk, connection]);

  const activeSuggestion = suggestionId
    ? suggestions?.find((item) => item.id === suggestionId)
    : undefined;

  const duplicate = activeSuggestion
    ? view
      ? view.entries.some(
          (entry) =>
            entry.rule.target === activeSuggestion.target &&
            entry.rule.prompt === activeSuggestion.prompt,
        )
      : undefined
    : false;

  const suggestionNotice =
    suggestionId && !suggestionError && suggestions !== undefined && !activeSuggestion
      ? "This suggestion is no longer available."
      : suggestionId
        ? suggestionError
        : undefined;

  const editorOpen = editing !== undefined || watch || activeSuggestion !== undefined;

  const active = view?.entries.some((entry) => entry.running !== null);
  useEffect(() => {
    let fresh = true;
    const query: AutomationArgs = id ? { action: "inspect", id } : { action: "list" };
    const filter = run ? { ...query, run } : query;

    const load = async () => {
      try {
        const result = await automation(PAGE, before ? { ...filter, before } : filter);

        if (fresh && !writing.current) {
          setView(result);
        }
      } catch (error_) {
        if (fresh) {
          setError(String(error_));
        }
      }
    };

    void load();
    const timer = active ? window.setInterval(() => void load(), 3000) : undefined;

    return () => {
      fresh = false;
      window.clearInterval(timer);
    };
  }, [desk, connection, id, run, before, refresh, active]);

  const commit: Commit = (args) => {
    if (writing.current) {
      return;
    }

    if (!args.id && args.action === "create" && activeSuggestion && duplicate !== false) {
      return;
    }

    writing.current = true;
    setBusy(true);
    setError(undefined);

    const send = async () => {
      try {
        const result = await automation(PAGE, args);
        setEditing(undefined);
        older(undefined);

        if (result.selected !== id || run) {
          await navigate({ to: "/automations", search: { id: result.selected ?? undefined } });
        } else {
          setView(result);
        }
      } catch (error_) {
        setError(String(error_));
      } finally {
        writing.current = false;
        setBusy(false);
        reload((n) => n + 1);
      }
    };

    void send();
  };

  const list = !editorOpen && !id && !suggestionId;

  return (
    <div className="page">
      <header className="header">
        <SidebarButton />
        <div className="header-title">
          <h1>Automations</h1>
        </div>
        <Link to="/desk" className="check-link">
          <Icon name="list" size={16} />
          Desk
        </Link>
      </header>
      <main className="check-scroll" data-scroll>
        <div className="check-page">
          {!list && !editing ? (
            suggestion === "watch" ? (
              <Link className="check-link" to="/desk">
                <Icon name="chevronLeft" size={14} /> Back to Feed
              </Link>
            ) : (
              <Link className="check-link" to="/automations">
                <Icon name="chevronLeft" size={14} /> All automations
              </Link>
            )
          ) : null}
          {list ? (
            <>
              <div className="check-heading">
                <h2>Automations</h2>
                <div className="check-actions">
                  <button
                    className="check-button"
                    type="button"
                    onClick={() => setEditing("reminder")}
                  >
                    <Icon name="plus" size={14} />
                    New reminder
                  </button>
                  <button
                    className="check-button"
                    type="button"
                    onClick={() => setEditing("watch")}
                  >
                    <Icon name="plus" size={14} />
                    New watch
                  </button>
                  <button
                    className="check-button primary"
                    type="button"
                    onClick={() => setEditing("automation")}
                  >
                    <Icon name="plus" size={14} />
                    New automation
                  </button>
                </div>
              </div>
              <p>
                {target
                  ? "New reminders, watches and automations will start with this chat selected."
                  : "Set a reminder, create a watch for Feed, or schedule work. You can also ask a Captain or Thread to create a follow-up."}
              </p>
              {view?.entries.length === 0 ? (
                <div className="check-empty">
                  <Icon name="bolt" size={24} />
                  <h3>No watches or automations yet</h3>
                  <p>
                    Create a watch to review MCP updates in Feed, or schedule a task or reminder.
                  </p>
                </div>
              ) : null}
              {view?.entries.map(({ rule: item, last }) => {
                const row = rows.get(item.target);

                return (
                  <Link
                    className="check-row"
                    key={item.id}
                    to="/automations"
                    search={{ id: item.id }}
                  >
                    <div>
                      <strong>{item.name}</strong>
                      <span>
                        {item.when ? triggerName(item) : modeName(item.mode)} ·{" "}
                        {row ? displayName(row) : item.target}
                        {!item.when || item.then === "draft"
                          ? " · " + modelName(item.choice)
                          : null}
                      </span>
                    </div>
                    <div>
                      {last ? <Outcome rule={item} run={last} /> : <span>No runs yet</span>}
                      <span>
                        {item.when
                          ? triggerStatus(item)
                          : item.next
                            ? "Next " + when(item.next, item.zone) + " " + item.zone
                            : "Paused"}
                      </span>
                    </div>
                    <Icon name="chevronRight" size={15} />
                  </Link>
                );
              })}
            </>
          ) : null}
          {editing === "reminder" ? (
            <Reminder
              preset={target}
              busy={busy}
              commit={commit}
              cancel={() => {
                setEditing(undefined);
                setError(undefined);
              }}
            />
          ) : editorOpen ? (
            <Editor
              rule={rule}
              preset={target}
              suggestion={
                activeSuggestion
                  ? {
                      target: activeSuggestion.target,
                      prompt: activeSuggestion.prompt,
                      duplicate,
                    }
                  : undefined
              }
              watch={watch || editing === "watch"}
              busy={busy}
              cancel={() => {
                setEditing(undefined);

                if (suggestion) {
                  setDismissed(true);
                }

                setError(undefined);
              }}
              commit={commit}
            />
          ) : null}
          {view && rule && !editorOpen ? (
            <>
              <Detail
                running={view.entries[0]?.running ?? null}
                rule={rule}
                busy={busy}
                edit={() => setEditing("automation")}
                commit={commit}
              />
              <History view={view} rule={rule} only={run} older={older} busy={busy} />
            </>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          {suggestionNotice ? <p role="alert">{suggestionNotice}</p> : null}
          {suggestionId && !suggestionNotice && !suggestions ? <p>Loading suggestion…</p> : null}
          {!view && !error && !editorOpen && !suggestionId ? <p>Loading automations…</p> : null}
        </div>
      </main>
    </div>
  );
};
