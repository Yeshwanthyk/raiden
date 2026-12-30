import { openFollowUps } from "./follow-ups.ts";
import type { openMcpEvents } from "./mcp-events.ts";
import type { openReceiver } from "./event-receiver.ts";

import { fallbackBlocks, WatchInput, objectArgs } from "../protocol/feed.ts";
import { Option, Schema } from "effect";
import { Automation, Run, nextCheck, taskSettings } from "../protocol/automation.ts";
import type { AutomationArgs, AutomationView } from "../protocol/automation.ts";
import type { Row, Spend } from "../protocol/home.ts";
import { deskItemId } from "../protocol/desk.ts";
import type { DeskView, Posted } from "../protocol/desk.ts";
import {
  FIRST_MODEL,
  effortFor,
  lockedOut,
  modelNamed,
  offered,
  unlocked,
  unmatched,
} from "../providers/contract.ts";
import type { ModelsStatus } from "../providers/contract.ts";
import { Ui } from "../session/state.ts";
import { unfinished } from "../session/subagents.ts";
import { evaluateGate } from "./gate.ts";
import type { openFeed } from "./feed.ts";
import type { Finding } from "./check.ts";
import { sha256 } from "../core/sha256.ts";

const { ignore: _ignore, ...pinned } = WatchInput.fields;
const sameSource = Schema.toEquivalence(Schema.Struct(pinned));
const ruleOf = Schema.decodeUnknownSync(Schema.fromJsonString(Automation));
const runOf = Schema.decodeUnknownSync(Schema.fromJsonString(Run));
const PAGE = 20;
const TASK_TIMEOUT = 60 * 60_000;
const TIMEOUT = 180_000;
const GRACE = 600_000;
const RETRY = 15_000;
const FINDINGS = 5;
const FINDING_CHARS = 600;
const MAX_ACTIVE = 32;
const DAY = 1440 * 60_000;

const DAY_RUNS = 100;
const RULE_RUNS = 12;
export const DAY_TOKENS = 60_000_000;
export const TASK_TOKENS = 20_000_000;

export type AutomationHost = {
  events?: ReturnType<typeof openMcpEvents>;
  receiver?: ReturnType<typeof openReceiver>;
  resurface?: (id: string) => void;
  dismiss?: (id: string) => void;
  lookup?: (rule: Automation, operation: string) => Promise<"accepted" | "absent" | "invalid">;
  follow?: (rule: Automation, operation: string) => Promise<"accepted" | "busy" | "invalid">;
  feed: ReturnType<typeof openFeed>;
  row: (id: string) => Row | undefined;
  crew: (id: string) => ReadonlyArray<string>;
  resting: (id: string) => boolean;
  desk: () => DeskView;
  models: () => ModelsStatus;
  githubToken: () => string | null;
  startTask: (rule: Automation, id: string, target: Row) => Promise<void>;
  stopTask: (id: string) => Promise<void>;
  evaluate: (rule: Automation, facts: string, signal: AbortSignal) => Promise<Finding>;
  post: (target: string, call: string, brief: Posted) => boolean;
  changed: () => void;
  later: (work: Promise<void>) => void;
};

const enabled = (rule: Automation, status: ModelsStatus) => {
  const { choice } = rule;

  if (!offered(choice.provider, choice.model) || unmatched(choice) !== undefined) {
    return "Choose an available model and effort.";
  }

  if (!unlocked(status, choice.provider)) {
    return lockedOut(choice.provider);
  }

  if (choice.provider === "ollama" && choice.tag !== status.ollamaModel) {
    return "The Ollama tag changed. Edit and save the automation to confirm the new tag.";
  }

  return undefined;
};

const prepare = (
  args: AutomationArgs,
  old: Automation | undefined,
  target: string,
  actor: string | null,
  status: ModelsStatus,
  now: number,
  delegated: boolean,
) => {
  const name = args.name ?? old?.name;
  const prompt = args.prompt ?? old?.prompt;

  if (args.when) {
    const when = args.when;
    const then = args.then ?? "notify";
    const source = args.feed;

    const at = when.at
      ? Date.parse(when.at)
      : when.afterMinutes
        ? now + when.afterMinutes * 60_000
        : undefined;

    if (
      !name ||
      !prompt ||
      args.gate ||
      args.gateCode ||
      args.time ||
      args.days ||
      args.weekday ||
      args.zone ||
      args.mode === "task" ||
      delegated ||
      old
    ) {
      return "Give the follow-up a name and prompt. Replace it to change its trigger.";
    }

    if (
      (when.at && (when.afterMinutes || !/(Z|[+-]\d\d:\d\d)$/u.test(when.at))) ||
      (at !== undefined && (!Number.isFinite(at) || at <= now))
    ) {
      return "Use a future ISO timestamp with offset or afterMinutes.";
    }

    if (when.call && (at === undefined || source || when.crew || then !== "notify")) {
      return "An unanswered question needs a notification deadline.";
    }

    if (when.crew && (source || at !== undefined || new Set(when.crew).size !== when.crew.length)) {
      return "Choose distinct direct children only.";
    }

    if (
      !source &&
      (when.condition ||
        when.intervalMinutes ||
        when.event ||
        (!when.crew && !at) ||
        then === "draft")
    ) {
      return "Choose a deadline, crew or readable MCP source.";
    }

    if (
      source &&
      ((when.condition === "unchanged") !== !!at || (!at && !when.event && !when.intervalMinutes))
    ) {
      return "For a source, use unchanged with a deadline, or choose event or intervalMinutes.";
    }

    if (when.condition === "matches" ? !when.field || !when.equals : when.field || when.equals) {
      return "matches needs field and equals.";
    }

    if (
      when.collection &&
      (!source || then !== "notify" || (when.condition && when.condition !== "changed"))
    ) {
      return "Collections support changed notifications only.";
    }

    if (when.reports && !when.crew) {
      return "Choose direct assignments for report verification.";
    }

    if (
      source?.ignore &&
      (when.collection || when.require === "each" || when.require === "absence")
    ) {
      return "Ignored fields apply to snapshot comparison, not collections or occurrence history.";
    }

    if (when.require && !source) {
      return "Source evidence needs a pinned read.";
    }

    if (
      when.require === "each" &&
      (when.collection || then !== "notify" || (when.condition && when.condition !== "changed"))
    ) {
      return "Each occurrence requires a complete history read and notifications.";
    }

    if (when.require === "absence" && when.condition !== "unchanged") {
      return "Absence requires unchanged with a deadline.";
    }

    if (when.require === "latest" && when.condition === "unchanged") {
      return "A current snapshot cannot prove absence.";
    }

    if (source?.action && then !== "draft") {
      return "Only a draft can propose an action.";
    }

    if (when.event && Option.isNone(objectArgs(when.event.args))) {
      return "Use JSON object arguments for the event.";
    }

    const found = args.model ? modelNamed(args.model) : undefined;

    if (then === "draft" && !found) {
      return "Choose a model for draft preparation.";
    }

    if (found && !found.ok) {
      return found.reason;
    }

    const choice = found
      ? {
          ...found.choice,
          effort: args.effort ?? effortFor(found.choice.provider, found.choice.model),
          ...(found.choice.provider === "ollama" &&
            status.ollamaModel && { tag: status.ollamaModel }),
        }
      : FIRST_MODEL;

    const pending = actor !== null && (then === "resume" || !!source);

    const rule: Automation = {
      id: crypto.randomUUID(),
      revision: 1,
      target,
      name,
      prompt,
      creator: actor,
      editor: actor,
      private: args.private ?? (actor === null && !!source),
      failures: 0,
      days: "daily",
      weekday: 1,
      time: "00:00",
      zone: "UTC",
      choice,
      mode: source ? "feed" : "check",
      ...(source && { feed: source }),
      when: { ...when, ...(at && { at: new Date(at).toISOString() }) },
      then,
      next: pending ? null : source || when.crew ? now : (at ?? null),
      coverage: pending ? "Awaiting owner approval" : "Scheduled",
    };

    return then === "draft" ? (enabled(rule, status) ?? rule) : rule;
  }

  if (args.then || old?.when) {
    return "Replace this follow-up to change its trigger.";
  }

  const time = args.time ?? old?.time;
  const zone = args.zone ?? old?.zone;
  const days = args.days ?? old?.days ?? "daily";
  const weekday = args.weekday ?? old?.weekday;

  if (
    !name ||
    !prompt ||
    !time ||
    !zone ||
    (!args.model && !old) ||
    (days === "weekly" && weekday === undefined)
  ) {
    return "Supply name, prompt, model, time (HH:MM), IANA zone and weekday for weekly checks.";
  }

  const found = modelNamed(args.model ?? `${old?.choice.provider}/${old?.choice.model}`);

  if (!found.ok) {
    return found.reason;
  }

  const { provider, model } = found.choice;
  const effort = args.effort ?? effortFor(provider, model, old?.choice.effort);

  const base = { provider, model, effort };

  const choice =
    provider === "ollama" && status.ollamaModel ? { ...base, tag: status.ollamaModel } : base;

  const calendar = { days, weekday: weekday ?? 1, time, zone };
  const next = nextCheck(calendar, now);

  if (next === null) {
    return "Use a valid IANA time zone like Asia/Kolkata.";
  }

  const waiting = old && old.next !== null && old.next <= now && nextCheck(old, now) === next;

  const mode = args.mode ?? old?.mode ?? "check";
  const gate = mode === "task" ? (args.gate ?? old?.gate ?? "always") : undefined;
  const code = args.gateCode ?? old?.gateCode;

  if (gate === "custom" && !code) {
    return "Provide JavaScript for the custom gate.";
  }

  if ((!gate && args.gate) || (gate !== "custom" && args.gateCode)) {
    return "Choose a task for a gate and a custom gate for JavaScript.";
  }

  const rule: Automation = {
    ...calendar,
    mode,
    ...taskSettings(gate, code),
    id: old?.id ?? crypto.randomUUID(),
    revision: (old?.revision ?? 0) + 1,
    name,
    prompt,
    target,
    choice,
    creator: old ? old.creator : actor,
    editor: actor,
    private: args.private ?? old?.private ?? (mode === "feed" && actor === null),
    next: old?.next === null || waiting ? old.next : next,
    failures: 0,
  };

  if (mode === "feed") {
    const source = args.feed ?? old?.feed;

    if (!source) {
      return "Select a readable MCP tool with watch_sources.";
    }

    const feed =
      delegated || old?.feed?.audience === "subagent"
        ? { ...source, audience: "subagent" as const }
        : source;

    const watch: Automation = { ...rule, feed };

    return enabled(watch, status) ?? watch;
  }

  if (args.feed) {
    return "Choose Prepare for Desk to add an MCP source.";
  }

  return enabled(rule, status) ?? rule;
};

const openBudget = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS automation_calls (id TEXT PRIMARY KEY, at INTEGER NOT NULL, tokens INTEGER)",
  );

  if (
    !sql
      .exec("PRAGMA table_info(automation_calls)")
      .toArray()
      .some((column) => column.name === "tokens")
  ) {
    sql.exec("ALTER TABLE automation_calls ADD COLUMN tokens INTEGER");
  }

  const exhausted = (followUp?: string) => {
    sql.exec("DELETE FROM automation_calls WHERE at<=?", Date.now() - DAY);
    let runs = 0;
    let own = 0;
    let tokens = 0;

    for (const row of sql
      .exec("SELECT id,at,tokens FROM automation_calls ORDER BY at DESC")
      .toArray()) {
      runs++;
      own += followUp && String(row.id).startsWith(followUp + ":") ? 1 : 0;
      tokens += Number(row.tokens ?? 0);

      const reached =
        tokens >= DAY_TOKENS
          ? `Daily automation limit reached (${DAY_TOKENS.toLocaleString("en-US")} tokens in 24 hours).`
          : runs >= DAY_RUNS
            ? `Daily automation limit reached (${DAY_RUNS} runs in 24 hours).`
            : own >= RULE_RUNS
              ? `This follow-up reached its daily limit (${RULE_RUNS} runs in 24 hours).`
              : undefined;

      if (reached) {
        const at = new Date(Math.ceil((Number(row.at) + DAY) / 60_000) * 60_000).toISOString();

        return `${reached} Capacity returns at ${at.slice(0, 16).replace("T", " ")} UTC.`;
      }
    }

    return undefined;
  };

  return {
    exhausted,
    start: (id: string) => {
      sql.exec("INSERT INTO automation_calls(id,at) VALUES(?,?)", id, Date.now());
    },
    spent: (id: string, { tokens }: Spend) => {
      sql.exec("UPDATE automation_calls SET tokens=? WHERE id=?", tokens, id);
    },
  };
};

export type Budget = ReturnType<typeof openBudget>;

const denied = { error: "No such automation in this scope." };

export const openAutomations = (storage: DurableObjectStorage, host: AutomationHost) => {
  const { sql } = storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS automations (id TEXT PRIMARY KEY, target TEXT NOT NULL, due INTEGER, data TEXT NOT NULL, checkpoint TEXT)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS automation_due ON automations(due)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS automation_runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, rule TEXT NOT NULL, target TEXT NOT NULL, slot INTEGER, deadline INTEGER, started INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(rule,slot))",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS automation_history ON automation_runs(rule,seq)");
  sql.exec("CREATE INDEX IF NOT EXISTS automation_running ON automation_runs(deadline)");
  const budget = openBudget(sql);
  sql.exec(
    "CREATE TABLE IF NOT EXISTS automation_requests (key TEXT PRIMARY KEY, body TEXT NOT NULL, rule TEXT NOT NULL, run TEXT)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS automation_stops (id TEXT PRIMARY KEY, retry INTEGER NOT NULL)",
  );
  const live = new Map<string, AbortController>();

  const read = (id: string) => {
    const [row] = sql.exec("SELECT data FROM automations WHERE id=?", id).toArray();

    return row ? ruleOf(row.data) : undefined;
  };

  const save = (rule: Automation) => {
    sql.exec(
      "INSERT INTO automations(id,target,due,data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET due=CASE WHEN json_extract(automations.data,'$.next') IS excluded.due THEN automations.due ELSE excluded.due END,data=excluded.data",
      rule.id,
      rule.target,
      rule.next,
      JSON.stringify(rule),
    );
  };

  const scope = (actor: string | null, target: string) => {
    const row = host.row(target);

    if (!row || row.kind === "subagent" || Ui.guards.deleted(row.ui)) {
      return false;
    }

    if (actor === null) {
      return true;
    }

    const owner = host.row(actor);

    return (
      owner !== undefined &&
      owner.kind !== "subagent" &&
      !Ui.guards.deleted(owner.ui) &&
      (actor === target || (owner.kind === "captain" && row.parent === actor))
    );
  };

  const canManage = (
    actor: string | null,
    target: string,
    creator: string | null,
    delegated: boolean,
  ) => {
    if (actor === null || !delegated) {
      return scope(actor, target);
    }

    const row = host.row(actor);

    return (
      actor === creator &&
      row?.parent === target &&
      !Ui.guards.deleted(row.ui) &&
      scope(null, target)
    );
  };

  const visible = (actor: string | null, rule: Automation) => {
    if (actor === null) {
      return true;
    }

    const delegated = host.row(actor)?.kind === "subagent";

    return (
      !rule.private &&
      (!delegated || rule.feed?.audience === "subagent") &&
      canManage(actor, rule.target, rule.creator, delegated) &&
      (!rule.feed || host.feed.valid(rule.feed))
    );
  };

  const view = (
    actor: string | null,
    selected: string | null,
    receipt: string | null = null,
    before = Number.MAX_SAFE_INTEGER,
    only?: string,
  ) => {
    const rules =
      selected === null
        ? sql.exec("SELECT data FROM automations ORDER BY rowid DESC")
        : sql.exec("SELECT data FROM automations WHERE id=?", selected);

    const entries = rules.toArray().flatMap((row) => {
      const rule = ruleOf(row.data);

      if (!visible(actor, rule)) {
        return [];
      }

      const [latest] = sql
        .exec("SELECT data FROM automation_runs WHERE rule=? ORDER BY seq DESC LIMIT 1", rule.id)
        .toArray();

      const last = latest ? runOf(latest.data) : null;

      const [running] = sql
        .exec("SELECT id FROM automation_runs WHERE deadline IS NOT NULL AND rule=?", rule.id)
        .toArray();

      return [
        {
          rule,
          last: actor !== null && last && last.revision < (rule.sharedFrom ?? 1) ? null : last,
          running: running ? String(running.id) : null,
        },
      ];
    });

    const floor = actor === null ? null : (entries[0]?.rule.sharedFrom ?? null);

    const rows =
      selected && entries.length
        ? sql
            .exec(
              "SELECT seq,data FROM automation_runs WHERE rule=? AND seq<? AND (? IS NULL OR id=?) AND (? IS NULL OR json_extract(data,'$.revision')>=?) ORDER BY seq DESC LIMIT ?",
              selected,
              before,
              only ?? null,
              only ?? null,
              floor,
              floor,
              PAGE + 1,
            )
            .toArray()
        : [];

    return {
      entries,
      selected,
      receipt,
      runs: rows.slice(0, PAGE).map((row) => runOf(row.data)),
      before: rows.length > PAGE ? Number(rows[PAGE - 1]?.seq) : null,
    } satisfies AutomationView;
  };

  const current = (id: string) => {
    const [row] = sql
      .exec("SELECT data FROM automation_runs WHERE id=? AND deadline IS NOT NULL", id)
      .toArray();

    return row ? runOf(row.data) : undefined;
  };

  const retireWatch = (rule: Automation) => {
    host.feed.retire(rule.id, false);

    if (rule.feed) {
      sql.exec("UPDATE automations SET checkpoint=NULL WHERE id=?", rule.id);
    }
  };

  const finish = (
    run: Run,
    status: Run["status"],
    detail: string,
    answer?: { actual: string | null; spend: Spend | null },
    brief: string | null = null,
  ) => {
    const ended: Run = {
      ...run,
      status,
      detail,
      finished: Date.now(),
      actual: answer?.actual ?? run.actual,
      spend: answer?.spend ?? run.spend,
      brief,
    };

    sql.exec(
      "UPDATE automation_runs SET data=?,deadline=NULL WHERE id=? AND deadline IS NOT NULL",
      JSON.stringify(ended),
      run.id,
    );
    const rule = read(run.automation);

    if (
      rule &&
      !rule.when &&
      rule.revision === run.revision &&
      (status === "failed" ||
        status === "unknown" ||
        status === "posted" ||
        status === "quiet" ||
        status === "completed")
    ) {
      if (status === "completed" && run.gateKey) {
        sql.exec("UPDATE automations SET checkpoint=? WHERE id=?", run.gateKey, rule.id);
      }

      const failures = status === "failed" || status === "unknown" ? rule.failures + 1 : 0;

      if (failures !== rule.failures) {
        save({ ...rule, failures, next: failures >= 3 ? null : rule.next });

        if (failures === 3) {
          retireWatch(rule);
          const call = `automation:${rule.id}:${run.id}`;

          if (
            host.post(rule.target, call, {
              title: "Automation paused after three failures",
              body: `${rule.name}\n${detail}`,
              tone: "risk",
            })
          ) {
            sql.exec(
              "UPDATE automation_runs SET data=? WHERE id=?",
              JSON.stringify({ ...ended, brief: deskItemId(rule.target, call) }),
              run.id,
            );
          }
        }
      }
    }
  };

  const follow = openFollowUps(storage, host, {
    read,
    save,
    finish,
    current,
    budget,
    modelReady: (rule) => !enabled(rule, host.models()),
  });

  const requestStop = (run: Run) => {
    if (run.mode === "task" && run.source) {
      sql.exec("INSERT OR IGNORE INTO automation_stops(id,retry) VALUES(?,?)", run.id, Date.now());
    }
  };

  const flushStops = () => {
    for (const row of sql
      .exec("SELECT id FROM automation_stops WHERE retry<=? LIMIT 16", Date.now())
      .toArray()) {
      const id = String(row.id);
      sql.exec("UPDATE automation_stops SET retry=? WHERE id=?", Date.now() + 15_000, id);
      host.later(
        host
          .stopTask(id)
          .then(() => {
            sql.exec("DELETE FROM automation_stops WHERE id=?", id);
            host.changed();
          })
          .catch(() => undefined),
      );
    }
  };

  const cancel = (id: string, reason: string) => {
    const run = current(id);

    if (run) {
      requestStop(run);
      finish(run, "cancelled", reason);
      live.get(id)?.abort();
    }
  };

  const stop = (rule: Automation) => {
    for (const row of sql
      .exec("SELECT id FROM automation_runs WHERE rule=? AND deadline IS NOT NULL", rule.id)
      .toArray()) {
      const run = current(String(row.id));

      if (run && follow.authorized(run.id)) {
        finish(
          run,
          "unknown",
          "Admission already authorized. Check the linked chat for the outcome.",
        );
      } else {
        cancel(String(row.id), "Cancelled before delivery.");
      }
    }
  };

  const retire = (id: string, remove: boolean) => {
    if (remove) {
      host.feed.clear(id);
    }

    if (remove && current(id)?.mode === "task") {
      cancel(id, "Run Thread deleted.");
    }

    const rows = sql.exec("SELECT data FROM automations WHERE target=?", id).toArray();

    for (const row of rows) {
      const rule = ruleOf(row.data);
      stop(rule);
      follow.stop(rule, remove, !remove);

      if (remove || rule.when) {
        host.feed.retire(rule.id, remove);
      } else {
        retireWatch(rule);
      }

      if (remove) {
        sql.exec("DELETE FROM automation_runs WHERE rule=?", rule.id);
        sql.exec("DELETE FROM automations WHERE id=?", rule.id);
      } else if (rule.next !== null) {
        save({ ...rule, revision: rule.revision + 1, next: null });
      }
    }

    return rows.length > 0;
  };

  const snapshot = (rule: Automation, run: Run) => {
    const row = host.row(rule.target);

    if (!row || host.resting(rule.target) || Ui.guards.deleted(row.ui)) {
      return "Target unavailable or settled.";
    }

    if (
      rule.mode !== "task" &&
      unfinished(row) &&
      !(run.trigger === "manual" && Ui.guards.running_turn(row.ui))
    ) {
      return "Target busy or waiting for an answer.";
    }

    const ids = row.kind === "captain" ? host.crew(row.id) : [row.id];

    const members = ids.slice(0, 100);

    const sessions = (rule.mode === "task" ? members.toSorted() : members).flatMap((id) => {
      const member = host.row(id);

      if (!member || member.settled || Ui.guards.deleted(member.ui)) {
        return [];
      }

      const { title, activity, summary, ui } = member;

      const session = { id, title, activity, summary, ui };

      return [rule.mode === "task" ? { ...session, rev: member.rev } : session];
    });

    const desk = host.desk();
    const included = new Set(sessions.map((s) => s.id));

    const briefs = desk.briefs.flatMap((b) =>
      included.has(b.session) && !b.id.startsWith(`${b.session}:automation:`) ? [b.title] : [],
    );

    const tracks = desk.tracks.flatMap((t) =>
      included.has(t.session) ? [{ title: t.title, status: t.status, steps: t.steps }] : [],
    );

    const facts = JSON.stringify({ sessions, briefs, tracks });

    if (ids.length > 100 || facts.length > 48_000) {
      return "Crew snapshot exceeds the check limit.";
    }

    return { facts, included, sessions };
  };

  const findings = (rule: Automation) =>
    sql
      .exec(
        "SELECT r.data,f.state FROM automation_runs r LEFT JOIN feed_cards f ON f.id=r.id WHERE r.rule=? AND json_extract(r.data,'$.status')='posted' ORDER BY r.seq DESC LIMIT ?",
        rule.id,
        FINDINGS,
      )
      .toArray()
      .map((row) => {
        const { finished, started, source, detail } = runOf(row.data);

        return {
          posted: new Date(finished ?? started).toISOString(),
          status: row.state === "open" ? "open" : "closed",
          source,
          finding: detail.slice(0, FINDING_CHARS),
        };
      });

  const reserve = (rule: Automation, run: Run) => {
    const blocked = enabled(rule, host.models());

    if (blocked) {
      finish(run, "failed", blocked);

      return false;
    }

    const exhausted = budget.exhausted();

    if (exhausted) {
      finish(run, "skipped", exhausted);

      return false;
    }

    budget.start(run.id);

    return true;
  };

  const update = (run: Run) => {
    sql.exec(
      "UPDATE automation_runs SET data=? WHERE id=? AND deadline IS NOT NULL",
      JSON.stringify(run),
      run.id,
    );
  };

  const startTask = async (rule: Automation, run: Run) => {
    const target = host.row(rule.target);

    if (!target || host.resting(rule.target) || Ui.guards.deleted(target.ui)) {
      finish(run, "skipped", "Target unavailable or settled.");

      return;
    }

    let gateKey: string | undefined;

    if (rule.gate && rule.gate !== "always") {
      const result = await evaluateGate(rule, target, () => snapshot(rule, run), host.githubToken);

      if (!current(run.id)) {
        return;
      }

      if (read(rule.id)?.revision !== rule.revision || host.resting(rule.target)) {
        finish(run, "skipped", "The automation changed during the gate.");

        return;
      }

      if ("error" in result) {
        finish(run, "failed", result.error);

        return;
      }

      if ("quiet" in result) {
        if (rule.gate === "failures") {
          sql.exec("UPDATE automations SET checkpoint=NULL WHERE id=?", rule.id);
        }

        finish(run, "quiet", result.quiet);

        return;
      }

      gateKey = result.key;
      const [stored] = sql.exec("SELECT checkpoint FROM automations WHERE id=?", rule.id).toArray();

      if (gateKey && stored?.checkpoint === gateKey) {
        finish(run, "quiet", "Gate unchanged since the last completed task.");

        return;
      }
    }

    if (!reserve(rule, run)) {
      return;
    }

    const dispatch = { ...run, source: run.id, detail: "Starting a new Thread…" };
    const started = gateKey ? { ...dispatch, gateKey } : dispatch;
    update(started);

    try {
      await host.startTask(rule, run.id, target);
    } catch {
      if (current(run.id)) {
        requestStop(started);
        finish(started, "unknown", "Could not confirm startup. Check the Thread before retrying.");
        flushStops();
      }
    }
  };

  const progress = (run: Run, row: Row, excerpt?: string, model?: string) => {
    const rule = read(run.automation);

    if (!rule) {
      return;
    }

    const { ui } = row;

    const receipt = {
      ...run,
      spend: row.spend ?? null,
      actual: row.spend && model ? model : run.actual,
    };

    if (row.spend) {
      budget.spent(run.id, row.spend);
    }

    const working =
      Ui.guards.cloning(ui) ||
      Ui.guards.running_command(ui) ||
      Ui.guards.running_turn(ui) ||
      Ui.guards.resuming(ui) ||
      Ui.guards.shipping(ui);

    const over =
      working && row.spend && row.spend.tokens > TASK_TOKENS
        ? `Stopped after ${row.spend.tokens.toLocaleString("en-US")} tokens. One task may use ${TASK_TOKENS.toLocaleString("en-US")}.`
        : undefined;

    if (over) {
      requestStop(run);
    } else if (working) {
      update({
        ...receipt,
        detail: Ui.guards.cloning(ui)
          ? "Preparing checkout…"
          : Ui.guards.running_command(ui)
            ? ui.command
            : "Working in the run Thread…",
      });

      return;
    }

    if (Ui.guards.new(ui)) {
      return;
    }

    if (Ui.guards.ready(ui) || Ui.guards.deleted(ui)) {
      finish(receipt, "cancelled", "Thread stopped before returning an answer.");

      return;
    }

    const waiting = Ui.guards.waiting(ui);
    const failed = over !== undefined || Ui.guards.error(ui);
    const status = failed ? "failed" : waiting ? "needs_input" : "completed";

    const detail = over
      ? over
      : Ui.guards.error(ui)
        ? ui.detail
        : waiting
          ? ui.question
          : excerpt || "The Thread finished. Open it to review the result.";

    if (waiting) {
      save({ ...rule, next: null, revision: rule.revision + 1 });
      finish(receipt, status, detail, undefined, ui.call ? deskItemId(row.id, ui.call) : null);

      return;
    }

    const call = `automation:${rule.id}:${run.id}`;
    const label = failed ? "Failed" : "Finished";

    if (failed && rule.failures === 2 && rule.revision === run.revision) {
      finish(receipt, status, detail);

      return;
    }

    if (failed) {
      const posted = host.post(rule.target, call, {
        title: `${label} · ${rule.name}`.slice(0, 80),
        body: `[Open run Thread](/s/${row.id})`,
        tone: "risk",
      });

      finish(receipt, status, detail, undefined, posted ? deskItemId(rule.target, call) : null);

      return;
    }

    host.feed.post(rule, receipt, {
      kind: "task",
      fingerprint: run.id,
      title: `${label} · ${rule.name}`.slice(0, 80),
      detail,
      blocks: fallbackBlocks("task", detail),
      session: row.id,
      cta: "Open Thread",
    });
    finish(receipt, status, detail);
  };

  const watch = async (rule: Automation, run: Run, signal: AbortSignal) => {
    const source = rule.feed;

    if (!source || host.resting(rule.target)) {
      finish(run, "skipped", "Watch unavailable.");

      return;
    }

    const observed = await host.feed.observe(rule.id, source).catch(() => undefined);

    if (!current(run.id)) {
      return;
    }

    if (!observed || signal.aborted || !host.feed.valid(source)) {
      finish(
        run,
        "failed",
        "MCP read failed. Check the connection, tool access and 48,000 character limit.",
      );

      return;
    }

    const { fingerprint, original } = observed;

    if (
      sql.exec("SELECT checkpoint FROM automations WHERE id=?", rule.id).one().checkpoint ===
        fingerprint &&
      !(run.trigger === "manual" && host.feed.refreshable(rule.id))
    ) {
      finish(run, "quiet", "MCP source unchanged. No model called.");

      return;
    }

    if (!reserve(rule, run)) {
      return;
    }

    const answer = await host.evaluate(
      rule,
      JSON.stringify({ source: rule.target, original }),
      signal,
    );

    budget.spent(run.id, answer.spend);

    if (!current(run.id)) {
      return;
    }

    storage.transactionSync(() => {
      if (
        !host.feed.valid(source) ||
        read(rule.id)?.revision !== rule.revision ||
        host.resting(rule.target)
      ) {
        finish(run, "skipped", "Watch changed during preparation.", answer);

        return;
      }

      if (answer.status === "failed" || signal.aborted) {
        finish(run, "failed", answer.detail, answer);

        return;
      }

      if (answer.status === "posted" && answer.title) {
        host.feed.post(rule, run, {
          kind: "watch",
          source,
          original,
          fingerprint,
          title: answer.title,
          detail: answer.detail,
          blocks: answer.blocks,
          cta: answer.cta,
        });
      } else {
        host.feed.retire(rule.id, false);
      }

      finish(run, answer.status, answer.detail, answer);
      sql.exec("UPDATE automations SET checkpoint=? WHERE id=?", fingerprint, rule.id);
    });
  };

  const execute = async (rule: Automation, run: Run, control: AbortController) => {
    const timer = setTimeout(() => control.abort(), TIMEOUT - 5000);

    try {
      if (rule.when) {
        await follow.execute(rule, run, control);

        return;
      }

      if (rule.mode === "feed") {
        await watch(rule, run, control.signal);

        return;
      }

      const state = snapshot(rule, run);

      if (Schema.is(Schema.String)(state)) {
        finish(run, "skipped", state);

        return;
      }

      const fingerprint = await sha256(state.facts);

      if (!current(run.id)) {
        return;
      }

      const [stored] = sql.exec("SELECT checkpoint FROM automations WHERE id=?", rule.id).toArray();

      if (run.trigger === "scheduled" && stored?.checkpoint === fingerprint) {
        finish(run, "quiet", "No change since the last check.");

        return;
      }

      if (!reserve(rule, run)) {
        return;
      }

      const recent = findings(rule);

      const answer = await host.evaluate(
        rule,
        recent.length ? `${state.facts}\nRecent findings: ${JSON.stringify(recent)}` : state.facts,
        control.signal,
      );

      budget.spent(run.id, answer.spend);

      if (!current(run.id)) {
        return;
      }

      storage.transactionSync(() => {
        const latest = read(rule.id);
        const fresh = snapshot(rule, run);

        if (
          !latest ||
          latest.next === null ||
          Schema.is(Schema.String)(fresh) ||
          fresh.facts !== state.facts
        ) {
          finish(run, "skipped", "The target changed during the check.", answer);

          return;
        }

        if (answer.status === "failed") {
          finish(run, "failed", answer.detail, answer);

          return;
        }

        if (answer.status === "posted") {
          if (!answer.source || !state.included.has(answer.source) || !answer.title) {
            finish(run, "failed", "The brief cited an unknown session.", answer);

            return;
          }

          const [previous] = sql
            .exec(
              "SELECT data FROM automation_runs WHERE rule=? AND json_extract(data,'$.status')='posted' ORDER BY seq DESC LIMIT 1",
              rule.id,
            )
            .toArray();

          const prior = previous ? runOf(previous.data) : undefined;

          if (
            prior?.source === answer.source &&
            prior.detail === answer.title + "\n" + answer.detail &&
            host.feed.view().cards.some((card) => card.id === prior.id && card.status === "open")
          ) {
            finish({ ...run, source: answer.source }, "quiet", "Already covered on Desk.", answer);

            if (latest.revision === rule.revision) {
              sql.exec("UPDATE automations SET checkpoint=? WHERE id=?", fingerprint, rule.id);
            }

            return;
          }

          host.feed.post(rule, run, {
            kind: "check",
            fingerprint,
            title: answer.title,
            detail: answer.detail,
            blocks: answer.blocks?.length ? answer.blocks : fallbackBlocks("check", answer.detail),
            session: answer.source,
            cta: answer.cta ?? "Mark done",
          });

          finish(
            { ...run, source: answer.source },
            "posted",
            `${answer.title}\n${answer.detail}`,
            answer,
          );
        } else {
          finish(run, "quiet", answer.detail, answer);
        }

        if (latest.revision === rule.revision) {
          sql.exec("UPDATE automations SET checkpoint=? WHERE id=?", fingerprint, rule.id);
        }
      });
    } catch {
      if (current(run.id)) {
        finish(run, "failed", "The check failed or timed out. Verify the model connection.");
      }
    } finally {
      clearTimeout(timer);
      live.delete(run.id);
      host.changed();
    }
  };

  const occupied = (target: string) =>
    sql
      .exec(
        "SELECT id FROM automation_runs WHERE target=? AND (deadline IS NOT NULL OR id IN (SELECT id FROM automation_stops)) LIMIT 1",
        target,
      )
      .toArray().length > 0;

  const claim = (rule: Automation, now: number, slot: number | null, waited = false) => {
    const busy = occupied(rule.target);

    const run: Run = {
      id: crypto.randomUUID(),
      automation: rule.id,
      mode: rule.mode ?? "check",
      ...taskSettings(rule.gate),
      revision: rule.revision,
      prompt: rule.prompt,
      choice: rule.choice,
      trigger: slot === null ? "manual" : "scheduled",
      due: slot ?? now,
      started: now,
      finished: null,
      status: "running",
      detail: rule.feed
        ? "Reading MCP source…"
        : rule.gate && rule.gate !== "always"
          ? "Evaluating gate…"
          : rule.mode === "task"
            ? "Starting a new Thread…"
            : "Checking published activity…",
      actual: null,
      brief: null,
      spend: null,
    };

    const inserted = sql.exec(
      "INSERT OR IGNORE INTO automation_runs(id,rule,target,slot,deadline,started,data) VALUES(?,?,?,?,?,?,?)",
      run.id,
      rule.id,
      rule.target,
      slot,
      now + (rule.mode === "task" ? TASK_TIMEOUT : TIMEOUT),
      now,
      JSON.stringify(run),
    ).rowsWritten;

    if (!inserted) {
      return null;
    }

    const reason =
      slot !== null && now - slot > GRACE
        ? waited
          ? "Another automation kept this target busy for the ten-minute window."
          : "Missed the ten-minute window."
        : busy
          ? "Another automation is running for this target."
          : undefined;

    if (reason) {
      finish(run, "skipped", reason);

      return run.id;
    }

    return run.id;
  };

  const launch = (id: string) => {
    const run = current(id);
    const rule = run && read(run.automation);

    if (run && rule) {
      if (run.mode === "task") {
        host.later(startTask(rule, run).finally(host.changed));

        return;
      }

      const control = new AbortController();
      live.set(id, control);
      host.later(execute(rule, run, control));
    }
  };

  const command = (
    actor: string | null,
    args: AutomationArgs,
    key: string | null,
    body: string,
    origin?: string,
  ) => {
    const { action, id } = args;

    const member = actor === null ? undefined : host.row(actor);
    const delegated = member?.kind === "subagent";

    if (actor !== null && (!member || Ui.guards.deleted(member.ui))) {
      return denied;
    }

    if (action === "list") {
      return view(actor, null);
    }

    const old = id ? read(id) : undefined;

    if (old && !visible(actor, old)) {
      return denied;
    }

    if (action === "inspect") {
      return old ? view(actor, old.id, null, args.before, args.run) : denied;
    }

    if (action !== "preview" && !key) {
      return { error: "An Idempotency-Key is required." };
    }

    const request = JSON.stringify([actor, key]);
    const [prior] = sql.exec("SELECT * FROM automation_requests WHERE key=?", request).toArray();

    if (prior && action !== "preview") {
      if (prior.body !== body) {
        return { error: "Retry key already used for a different request." };
      }

      const saved = read(String(prior.rule));

      if (saved && !visible(actor, saved)) {
        return denied;
      }

      return {
        ...view(actor, saved?.id ?? null, prior.run ? String(prior.run) : null),
        replay: true,
      };
    }

    if (action !== "create" && action !== "preview" && !old) {
      return denied;
    }

    if ((action === "create" || action === "preview") && id) {
      return { error: "Omit id when creating." };
    }

    if (old && args.revision !== old.revision) {
      return { error: "Refresh the rule and use its current revision." };
    }

    const target = old?.target ?? args.target ?? (delegated ? member.parent : actor);

    if ((delegated || (actor !== null && old?.feed)) && (args.mode ?? old?.mode) !== "feed") {
      return denied;
    }

    if (
      !target ||
      !canManage(actor, target, old ? old.creator : actor, delegated) ||
      (args.target && target !== args.target)
    ) {
      return denied;
    }

    if (actor !== null && (args.private !== undefined || action === "delete")) {
      return { error: "Only the owner can change access or delete." };
    }

    if (action !== "pause" && action !== "delete" && action !== "cancel" && host.resting(target)) {
      return { error: "Unsettle the target first." };
    }

    const now = Date.now();
    let selected = old?.id ?? null;
    let receipt: string | null = null;

    if (
      old?.when &&
      (action === "run" ||
        action === "edit" ||
        (action === "resume" &&
          (old.ended ||
            old.next !== null ||
            (actor !== null && (old.feed || old.then === "resume")))))
    ) {
      return {
        error:
          "Follow-ups run on their trigger. Only the owner can enable external sources or continuations. Replace a completed rule to run it again.",
      };
    }

    if (
      actor !== null &&
      old?.feed &&
      action === "edit" &&
      args.feed &&
      !sameSource(args.feed, old.feed)
    ) {
      return { error: "Only the owner can change the source or destination." };
    }

    if (action === "preview" || action === "create" || action === "edit") {
      if (
        !old &&
        Number(
          sql
            .exec(
              "SELECT count(*) AS n FROM automations WHERE coalesce(json_extract(data,'$.ended'),0)=0",
            )
            .one().n,
        ) >= MAX_ACTIVE
      ) {
        return { error: "Automation limit reached." };
      }

      const rule = prepare(args, old, target, actor, host.models(), now, delegated);

      if (Schema.is(Schema.String)(rule)) {
        return { error: rule };
      }

      if (rule.feed && !host.feed.valid(rule.feed)) {
        return {
          error:
            "Select an available read-only MCP tool and valid JSON arguments. Reopen the editor if permissions changed.",
        };
      }

      if (rule.gate === "commits" && !host.row(target)?.repo) {
        return { error: "The new commits gate requires a project." };
      }

      const invalid = follow.start(rule, origin, action === "preview");

      if (invalid) {
        return { error: invalid };
      }

      if (action === "preview") {
        const w = rule.when;

        const evidence =
          w?.require === "each"
            ? "Requires complete occurrence history with stable IDs. Verified on first read."
            : w?.require === "absence"
              ? "Requires complete history through the deadline. Unknown coverage blocks delivery."
              : w?.condition === "unchanged"
                ? "Snapshot equality only. Intermediate changes may be missed."
                : w?.crew
                  ? w.reports
                    ? "Accepted assignment reports"
                    : "Published terminal states only"
                  : w?.call
                    ? "Exact unanswered question"
                    : rule.feed
                      ? "Current snapshot only"
                      : "Clock";

        return {
          entries: [],
          selected: null,
          runs: [],
          before: null,
          receipt: null,
          preview: {
            rule,
            evidence,
            approval: rule.next === null,
            cost: rule.then
              ? { notify: "No model", resume: "Current chat model", draft: rule.choice.model }[
                  rule.then
                ]
              : rule.choice.model,
            delivery:
              [
                w?.event?.delivery,
                w?.intervalMinutes && "Snapshot every " + w.intervalMinutes + " minutes",
              ]
                .filter(Boolean)
                .join(" + ") || (w?.crew ? "Crew publication" : "Scheduled"),
          },
        } satisfies AutomationView;
      }

      if (old) {
        retireWatch(old);
      }

      if (
        old &&
        (old.feed ||
          rule.prompt !== old.prompt ||
          rule.private !== old.private ||
          rule.mode !== old.mode ||
          rule.gate !== old.gate ||
          rule.gateCode !== old.gateCode)
      ) {
        stop(old);
      }

      const restricted =
        old &&
        (old.private ||
          old.feed?.revision !== rule.feed?.revision ||
          old.feed?.server !== rule.feed?.server ||
          old.feed?.action?.revision !== rule.feed?.action?.revision);

      const sharedFrom = restricted ? rule.revision : old?.sharedFrom;

      save(sharedFrom ? { ...rule, sharedFrom } : rule);

      if (rule.when && rule.next === null) {
        host.post(rule.target, "automation:" + rule.id, {
          title: "Review automation",
          body:
            rule.name +
            " · Review the saved trigger and action before enabling." +
            (rule.feed?.ignore
              ? " Changes to these source fields are ignored: " + rule.feed.ignore.join(", ")
              : ""),
          tone: "review",
        });
      }

      selected = rule.id;
      sql.exec("UPDATE automations SET checkpoint=NULL WHERE id=?", rule.id);
    } else if (old?.when && (action === "pause" || action === "resume" || action === "cancel")) {
      const resume = action === "resume";

      const next = resume
        ? old.feed || old.when.crew
          ? now
          : Math.max(now, Date.parse(old.when.at ?? ""))
        : null;

      const updated = {
        ...old,
        next,
        revision: old.revision + 1,
        editor: actor,
        failures: 0,
        coverage: resume ? "Scheduled" : action === "cancel" ? "Cancelled" : "Paused",
        ended: old.ended || action === "cancel",
      };

      if (resume) {
        if (old.feed && !host.feed.valid(old.feed)) {
          return { error: "Source access changed." };
        }

        const invalid = follow.start(updated, origin);

        if (invalid) {
          return { error: invalid };
        }
      } else {
        stop(old);
        follow.stop(old, false, action === "pause");
        host.feed.retire(old.id, false);
      }

      save(updated);
    } else if (old) {
      switch (action) {
        case "pause":
        case "resume": {
          if (action === "resume" && old.next !== null && old.feed) {
            return { error: "This watch is already active." };
          }

          const next = action === "pause" ? null : nextCheck(old, now);

          if (action === "pause") {
            stop(old);

            retireWatch(old);
          } else {
            const blocked = enabled(old, host.models());

            if (blocked) {
              return { error: blocked };
            }
          }

          save({ ...old, editor: actor, revision: old.revision + 1, next, failures: 0 });
          break;
        }

        case "run":
          if (old.next === null) {
            return { error: "Resume the automation first." };
          }

          receipt = claim(old, now, null);
          break;
        case "cancel":
          if (!args.run || current(args.run)?.automation !== old.id) {
            return { error: "Run is no longer active." };
          }

          cancel(args.run, "Cancelled by request.");
          break;
        case "delete":
          stop(old);
          follow.stop(old, true);
          host.feed.retire(old.id, true);
          sql.exec("DELETE FROM automation_runs WHERE rule=?", old.id);
          sql.exec("DELETE FROM automations WHERE id=?", old.id);
          selected = null;
          break;
      }
    }

    if (old?.when && old.next === null) {
      host.dismiss?.(deskItemId(old.target, "automation:" + old.id));
    }

    sql.exec(
      "INSERT INTO automation_requests(key,body,rule,run) VALUES(?,?,?,?)",
      request,
      body,
      selected ?? id,
      receipt,
    );

    return view(actor, selected, receipt);
  };

  return {
    signal: follow.signal,
    published: follow.published,
    currentFollow: follow.admitted,
    command: async (
      actor: string | null,
      args: AutomationArgs,
      key: string | null,
      origin?: string,
    ) => {
      const body =
        args.action === "inspect" || args.action === "list"
          ? ""
          : await sha256(JSON.stringify(args));

      const result = storage.transactionSync(() => command(actor, args, key, body, origin));

      if (!("error" in result) && result.receipt && !("replay" in result)) {
        launch(result.receipt);
      }

      if (args.action !== "preview") {
        flushStops();
      }

      return result;
    },
    enabled: (id: string, revision: number) => {
      const rule = read(id);

      return (
        !!rule?.feed &&
        rule.revision === revision &&
        (rule.next !== null ||
          (rule.ended === true && rule.then === "draft" && rule.coverage !== "Cancelled")) &&
        !host.resting(rule.target)
      );
    },
    active: (id: string) => current(id)?.mode === "task",
    stopped: (id: string) => {
      const run = current(id);

      if (run?.mode === "task") {
        finish(run, "cancelled", "Stopped in the run Thread.");
        host.changed();
      }
    },
    progress: (row: Row, excerpt?: string, model?: string) => {
      const run = current(row.id);

      if (run?.mode === "task" && run.source === row.id) {
        storage.transactionSync(() => progress(run, row, excerpt, model));
        flushStops();
        host.changed();
      }
    },
    retire,
    next: () => {
      const row = sql
        .exec(
          "SELECT min(at) AS at FROM (SELECT min(due) AS at FROM automations UNION ALL SELECT min(deadline) FROM automation_runs UNION ALL SELECT min(retry) FROM automation_stops)",
        )
        .one();

      const at = Math.min(row.at === null ? Infinity : Number(row.at), follow.nextSource());

      return Number.isFinite(at) ? at : undefined;
    },
    tick: (now: number) => {
      let expired = false;

      const ids = storage.transactionSync(() => {
        for (const row of sql
          .exec("SELECT data FROM automation_runs WHERE deadline<=?", now)
          .toArray()) {
          const run = runOf(row.data);
          expired = true;
          requestStop(run);
          live.get(run.id)?.abort();
          finish(run, "unknown", "Interrupted without a result. Check before retrying.");
        }

        return sql
          .exec("SELECT due,data FROM automations WHERE due<=? ORDER BY due LIMIT 8", now)
          .toArray()
          .flatMap((row) => {
            const rule = ruleOf(row.data);

            if (rule.when) {
              const claimed = follow.claim(rule, now);

              return claimed ? [claimed] : [];
            }

            const recent = nextCheck(rule, now - GRACE - 1);
            const slot = recent !== null && recent <= now ? recent : rule.next;

            if (slot !== null && now - slot <= GRACE && occupied(rule.target)) {
              save({ ...rule, next: slot });
              sql.exec("UPDATE automations SET due=? WHERE id=?", now + RETRY, rule.id);

              return [];
            }

            save({ ...rule, next: nextCheck(rule, now) });
            const id = claim(rule, now, slot, row.due !== rule.next);

            return id ? [id] : [];
          });
      });

      flushStops();

      for (const id of ids) {
        launch(id);
      }

      follow.refreshDue(now);

      if (expired || ids.length) {
        host.changed();
      }
    },
  };
};
