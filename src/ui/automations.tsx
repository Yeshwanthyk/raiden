import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { automation } from "../protocol/client.ts";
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

const Outcome = ({ run }: { run: Run }) => (
  <span className="check-status" data-status={run.status}>
    {outcomes[run.status]}
  </span>
);

type Commit = (args: AutomationArgs) => void;

type Route = { id: string | undefined; target: string | undefined; run: string | undefined };

const Editor = ({
  rule,
  preset,
  commit,
  cancel,
  busy,
}: {
  rule: Automation | undefined;
  preset: string | undefined;
  commit: Commit;
  cancel: () => void;
  busy: boolean;
}) => {
  const { rows } = useSessions();
  const { defaults } = useDefaults();
  const { status } = useModels(true);
  const [revision] = useState(rule?.revision);
  const [target, setTarget] = useState(rule?.target ?? preset ?? "");
  const [mode, setMode] = useState<"task" | "check">(rule ? (rule.mode ?? "check") : "task");
  const [gate, setGate] = useState<TaskGate>(rule?.gate ?? "always");

  const [code, setCode] = useState(
    rule?.gateCode ?? 'return facts.sessions.some(s => s.ui._tag === "error");',
  );

  const [prompt, setPrompt] = useState(rule?.prompt ?? "");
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

  const [days, setDays] = useState<Automation["days"]>(rule?.days ?? "weekdays");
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
      (!row.settled || row.id === rule?.target),
  );

  return (
    <form
      className="check-form"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);

        const action =
          rule && revision
            ? ({ action: "edit", id: rule.id, revision } as const)
            : ({ action: "create" } as const);

        commit({
          ...action,
          ...schedule,
          mode,
          target,
          name: String(data.get("name")).trim(),
          prompt: prompt.trim(),
          ...taskSettings(mode === "task" ? gate : undefined, code.trim()),
          private: data.has("private"),
          model: choice.provider + "/" + choice.model,
          effort: effortFor(choice.provider, choice.model, choice.effort),
        });
      }}
    >
      <h2>{rule ? "Edit automation" : "New automation"}</h2>
      <label>
        Name
        <input
          name="name"
          maxLength={80}
          required
          defaultValue={rule?.name}
          placeholder={mode === "task" ? "Daily test run" : "Morning release check"}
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
          onChange={(event) => setMode(event.target.value === "task" ? "task" : "check")}
        >
          <option value="task">Run a task</option>
          <option value="check">Check activity · read only</option>
        </select>
      </label>
      <div className="check-instructions">
        <div className="check-heading">
          <label htmlFor="check-prompt">
            {mode === "task" ? "What should the agent do?" : "What should the model check?"}
          </label>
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
            placeholder={
              mode === "task"
                ? "Run the test suite, fix failures and verify the changes."
                : "Flag newly failing Threads that still need attention."
            }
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
      ) : (
        <p>
          Reads published activity and Desk updates for this {tier}
          {tier === "captain" ? " and its crew" : ""}. New findings go to Desk. No tools or chat
          messages.
        </p>
      )}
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
        <input type="checkbox" name="private" defaultChecked={rule?.private} /> Only I can manage
        this automation and view its history
      </label>
      <div className="check-actions">
        <button
          type="submit"
          className="check-button primary"
          disabled={busy || reading || missingRepo || !next || !target || locked || !status}
        >
          {rule ? "Save changes" : "Create automation"}
        </button>
        <button className="check-button" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
};

const History = ({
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
      <p>{only ? "This run is unavailable." : "No runs yet. Choose Run now to get started."}</p>
    ) : null}
    {view.runs.map((item) => (
      <details key={item.id} open={item.id === only || undefined}>
        <summary>
          <Outcome run={item} />
          <span>
            {when(item.started)} · {item.trigger}
          </span>
          <span>{item.spend ? spentLabel(item.spend) : null}</span>
          <Icon name="chevronDown" size={14} />
        </summary>
        <div className="check-receipt">
          <strong>{item.detail}</strong>
          {item.status === "needs_input" ? (
            <span>Answer in the run Thread, then resume the schedule when ready.</span>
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
          <span>Saved model · {modelName(item.choice)}</span>
          <span>
            {item.actual
              ? "Ran on " + item.actual
              : item.status === "running"
                ? "In progress"
                : item.mode === "task" && !item.source
                  ? "No model called · 0 tokens"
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
          {item.brief ? (
            <Link to="/desk" search={{ item: item.brief }}>
              Open Desk brief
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

const Detail = ({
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
  const { status } = useModels(true);
  const [confirm, setConfirm] = useState(false);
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
      <p>{rule.mode === "task" ? "Run a task · Fresh Thread" : "Check activity · Read only"}</p>
      {rule.mode === "task" ? <p>Run when · {gates[rule.gate ?? "always"]}</p> : null}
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
        {rule.next ? "Next run " + when(rule.next, rule.zone) : "Paused"} · {modelName(rule.choice)}
      </p>
      {status &&
      (!unlocked(status, rule.choice.provider) ||
        (rule.choice.provider === "ollama" && rule.choice.tag !== status.ollamaModel)) ? (
        <Link to="/settings">Needs connection</Link>
      ) : null}
      <p>
        Created by {who(rule.creator)} · Last edited by {who(rule.editor)} ·{" "}
        {rule.private ? "Owner only" : "Shared with target"} · Results go to Desk
      </p>
      <div className="check-actions">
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
        <button
          className="check-button"
          type="button"
          disabled={busy}
          onClick={() => change(rule.next ? "pause" : "resume")}
        >
          {rule.next ? "Pause" : "Resume"}
        </button>
        <button className="check-button" type="button" disabled={busy} onClick={edit}>
          Edit
        </button>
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

export const Automations = ({ id, target, run }: Route) => {
  const { desk, rows, connection } = useSessions();
  const navigate = useNavigate();
  const [view, setView] = useState<AutomationView>();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [before, older] = useState<number>();
  const [refresh, reload] = useState(0);
  const writing = useRef(false);
  const rule = id ? view?.entries[0]?.rule : undefined;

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

    writing.current = true;
    setBusy(true);
    setError(undefined);

    const send = async () => {
      try {
        const result = await automation(PAGE, args);
        setEditing(false);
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

  const list = !editing && !id;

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
            <Link className="check-link" to="/automations">
              <Icon name="chevronLeft" size={14} /> All automations
            </Link>
          ) : null}
          {list ? (
            <>
              <div className="check-heading">
                <h2>Automations</h2>
                <button
                  className="check-button primary"
                  type="button"
                  onClick={() => setEditing(true)}
                >
                  <Icon name="plus" size={14} />
                  New automation
                </button>
              </div>
              <p>
                {target
                  ? "New automations will start with this chat selected."
                  : "Run tasks or check activity on a schedule. Results go to Desk."}
              </p>
              {view?.entries.length === 0 ? (
                <div className="check-empty">
                  <Icon name="bolt" size={24} />
                  <h3>No automations yet</h3>
                  <p>Schedule a task here or ask a Captain to set one up.</p>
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
                        {item.mode === "task" ? "Task" : "Check"} ·{" "}
                        {row ? displayName(row) : item.target} · {modelName(item.choice)}
                      </span>
                    </div>
                    <div>
                      {last ? <Outcome run={last} /> : <span>No runs yet</span>}
                      <span>
                        {item.next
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
          {editing ? (
            <Editor
              rule={rule}
              preset={target}
              busy={busy}
              cancel={() => {
                setEditing(false);
                setError(undefined);
              }}
              commit={commit}
            />
          ) : null}
          {view && rule && !editing ? (
            <>
              <Detail
                running={view.entries[0]?.running ?? null}
                rule={rule}
                busy={busy}
                edit={() => setEditing(true)}
                commit={commit}
              />
              <History view={view} rule={rule} only={run} older={older} busy={busy} />
            </>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          {!view && !error && !editing ? <p>Loading automations…</p> : null}
        </div>
      </main>
    </div>
  );
};
