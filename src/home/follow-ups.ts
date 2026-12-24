import { Predicate } from "effect";
import type { Automation, Run } from "../protocol/automation.ts";
import { fallbackBlocks } from "../protocol/feed.ts";
import { deskItemId } from "../protocol/desk.ts";
import { Ui } from "../session/state.ts";
import { collectionChanges } from "./collection.ts";
import { openFollowDecisions } from "./follow-decisions.ts";
import type { Signal } from "./follow-sources.ts";
import { maintainSource } from "./follow-sources.ts";
import { openCrewTrigger } from "./crew-trigger.ts";
import { sha256 } from "../core/sha256.ts";
import { conditionOf, historyOf } from "./source-condition.ts";
import type { AutomationHost } from "./automations.ts";
import type { Finding } from "./check.ts";

const minute = 60_000;
const day = 1440 * minute;

type Hooks = {
  modelReady: (rule: Automation) => boolean;
  read: (id: string) => Automation | undefined;
  save: (rule: Automation) => void;
  finish: (
    run: Run,
    status: Run["status"],
    detail: string,
    answer?: Finding,
    brief?: string | null,
  ) => void;
  current: (id: string) => Run | undefined;
};

export const openFollowUps = (
  storage: DurableObjectStorage,
  host: AutomationHost,
  hooks: Hooks,
) => {
  const { sql } = storage;
  const { read, save, finish, current } = hooks;
  const decisions = openFollowDecisions(sql);
  const crew = openCrewTrigger(sql, host.row);
  sql.exec(
    "CREATE TABLE IF NOT EXISTS follow_state(rule TEXT PRIMARY KEY, revision INTEGER, url TEXT, cursor TEXT, refresh INTEGER, gap INTEGER, operation TEXT, through_seq INTEGER, run TEXT, retry INTEGER)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS follow_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,rule TEXT,revision INTEGER,event TEXT,at INTEGER,handled INTEGER, UNIQUE(rule,revision,event))",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS follow_pending ON follow_events(rule,revision,handled,seq)");

  sql.exec(
    "CREATE TABLE IF NOT EXISTS follow_descriptors(rule TEXT PRIMARY KEY, digest TEXT NOT NULL)",
  );

  const state = (id: string) =>
    sql.exec("SELECT * FROM follow_state WHERE rule=?", id).toArray()[0];

  const active = (rule: Automation) =>
    read(rule.id)?.revision === rule.revision &&
    !host.resting(rule.target) &&
    (!rule.feed || host.feed.valid(rule.feed));

  const validAsk = (rule: Automation) => {
    const ui = host.row(rule.target)?.ui;

    return (
      ui &&
      Ui.guards.waiting(ui) &&
      ui.call === rule.when?.call &&
      !sql
        .exec(
          "SELECT 1 FROM desk_events WHERE session=? AND call=? AND kind IN ('answered','withdrawn') LIMIT 1",
          rule.target,
          ui.call ?? "",
        )
        .toArray().length
    );
  };

  const start = (rule: Automation, origin?: string, preview = false) => {
    const when = rule.when;

    if (!when) {
      return;
    }

    if (when.call && !validAsk(rule)) {
      return "Choose the current unanswered call in that chat.";
    }

    if (
      when.event?.delivery === "webhook" &&
      rule.next !== null &&
      (!origin ||
        (!/^https:\/\//u.test(origin) &&
          !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/u.test(origin)))
    ) {
      return "Webhook subscriptions need an owner-approved callback origin.";
    }

    if (preview) {
      if (when.crew && !crew.capture(rule, true)) {
        return "Choose current direct assignments.";
      }

      return;
    }

    if (when.crew && (rule.revision === 1 ? !crew.capture(rule) : crew.check(rule) === "invalid")) {
      return "Choose current direct assignments.";
    }

    const url =
      when.event?.delivery === "webhook" && origin
        ? origin + "/hooks/events/" + rule.id + "/" + rule.revision
        : null;

    sql.exec(
      "INSERT INTO follow_state(rule,revision,url,refresh,gap,retry) VALUES(?,?,?,0,0,0) ON CONFLICT(rule) DO UPDATE SET revision=excluded.revision,url=excluded.url,refresh=0,run=NULL,retry=0",
      rule.id,
      rule.revision,
      url,
    );

    if (
      rule.revision > 1 &&
      when.event &&
      rule.next !== null &&
      read(rule.id)?.coverage !== "Awaiting owner approval"
    ) {
      const prior = sql.exec("SELECT checkpoint FROM automations WHERE id=?", rule.id).toArray()[0];

      if (Predicate.isString(prior?.checkpoint) && !Predicate.isString(state(rule.id)?.cursor)) {
        enqueue(rule, { kind: "gap", id: crypto.randomUUID() });
      }
    }
  };

  const stop = (rule: Automation, remove = false, preserve = false) => {
    if (!rule.when) {
      return;
    }

    const url = state(rule.id)?.url;

    if (Predicate.isString(url) && host.events && rule.next !== null) {
      host.receiver?.drop(rule.id, rule.revision);
      const events = host.events;
      host.later(
        Promise.resolve()
          .then(() => events.unsubscribe(rule, url))
          .catch(() => undefined),
      );
    }

    if (preserve) {
      return;
    }

    decisions.drop(rule.id);
    sql.exec("DELETE FROM follow_descriptors WHERE rule=?", rule.id);
    sql.exec("DELETE FROM follow_state WHERE rule=?", rule.id);
    sql.exec("DELETE FROM follow_events WHERE rule=?", rule.id);

    if (remove) {
      crew.drop(rule.id);
    }
  };

  const enqueue = (rule: Automation, event: Signal) => {
    if (
      !event.id ||
      event.id.length > 512 ||
      (event.kind === "event" && event.name !== rule.when?.event?.name)
    ) {
      return false;
    }

    const now = Date.now();

    if (
      sql.exec("SELECT 1 FROM follow_events WHERE rule=? AND event=?", rule.id, event.id).toArray()
        .length
    ) {
      return true;
    }

    if (
      Number(
        sql
          .exec("SELECT count(*) AS n FROM follow_events WHERE rule=? AND handled IS NULL", rule.id)
          .one().n,
      ) >= 1024
    ) {
      return false;
    }

    sql.exec(
      "INSERT INTO follow_events(rule,revision,event,at) VALUES(?,?,?,?)",
      rule.id,
      rule.revision,
      event.id,
      now,
    );

    if (event.cursor !== undefined) {
      sql.exec("UPDATE follow_state SET cursor=? WHERE rule=?", event.cursor, rule.id);
    }

    if (event.kind !== "event") {
      sql.exec("UPDATE follow_state SET gap=1 WHERE rule=?", rule.id);
    }

    if (event.kind === "terminated") {
      sql.exec("UPDATE follow_state SET refresh=0 WHERE rule=?", rule.id);
    }

    return true;
  };

  const signal = (id: string, revision: number, event: Signal) => {
    const rule = read(id);

    if (
      !rule ||
      rule.revision !== revision ||
      rule.next === null ||
      rule.when?.event?.delivery !== "webhook" ||
      !active(rule)
    ) {
      return false;
    }

    const before = sql
      .exec("SELECT max(seq) AS last FROM follow_events WHERE rule=?", id)
      .one().last;

    if (!enqueue(rule, event)) {
      return false;
    }

    const row = state(id);

    if (
      row &&
      !row.run &&
      before !== sql.exec("SELECT max(seq) AS last FROM follow_events WHERE rule=?", id).one().last
    ) {
      save({ ...rule, next: Math.min(rule.next, Date.now()) });
    }

    return true;
  };

  const published = (id: string) => {
    let changed = false;

    for (const item of sql
      .exec(
        "SELECT id FROM automations WHERE due IS NOT NULL AND (EXISTS (SELECT 1 FROM json_each(data,'$.when.crew') WHERE value=?) OR (target=? AND json_extract(data,'$.when.call') IS NOT NULL))",
        id,
        id,
      )
      .toArray()) {
      const rule = read(String(item.id));

      if (rule?.when?.crew?.includes(id)) {
        crew.check(rule);
      }

      if (rule && (rule.when?.crew?.includes(id) || rule.when?.call) && !state(rule.id)?.run) {
        save({ ...rule, next: Date.now() });
        changed = true;
      }
    }

    return changed;
  };

  const refreshing = new Map<string, Promise<void>>();

  const maintain = (rule: Automation) => {
    const key = rule.id + ":" + rule.revision;
    const previous = refreshing.get(key);

    if (previous) {
      return previous;
    }

    const live = () => read(rule.id)?.next !== null && active(rule);

    if (!live()) {
      return Promise.reject(new Error("Inactive event source."));
    }

    const task = maintainSource(storage, host, rule, live, (event) => enqueue(rule, event)).finally(
      () => {
        refreshing.delete(key);
      },
    );

    refreshing.set(key, task);

    return task;
  };

  const sources = () =>
    sql
      .exec(
        "SELECT s.rule,s.revision,s.refresh FROM follow_state s JOIN automations a ON a.id=s.rule WHERE a.due IS NOT NULL AND json_extract(a.data,'$.when.event') IS NOT NULL AND s.refresh<a.due ORDER BY s.refresh",
      )
      .toArray();

  const nextSource = () => {
    const row = sources().find((entry) => !refreshing.has(entry.rule + ":" + entry.revision));

    return row ? Math.max(Date.now(), Number(row.refresh)) : Infinity;
  };

  const refreshDue = (now: number) => {
    for (const entry of sources()
      .filter(
        (item) => Number(item.refresh) <= now && !refreshing.has(item.rule + ":" + item.revision),
      )
      .slice(0, 8)) {
      const rule = read(String(entry.rule));

      if (!rule || rule.revision !== entry.revision) {
        continue;
      }

      host.later(
        maintain(rule)
          .catch(() => {
            sql.exec(
              "UPDATE follow_state SET refresh=?,gap=1 WHERE rule=? AND revision=?",
              Date.now() + minute,
              rule.id,
              rule.revision,
            );
          })
          .finally(host.changed),
      );
    }
  };

  const authorized = (run: string) => current(run)?.admitted === true;

  const admitted = (
    target: string,
    id: string,
    revision: number,
    operation: string,
    prompt: string,
  ) => {
    const rule = read(id);
    const row = state(id);

    const decision = decisions.get(id);

    const valid =
      decision?.outcome === "resume" &&
      decision.target === target &&
      decision.revision === revision &&
      decision.operation === operation &&
      !!rule &&
      !!row &&
      rule.prompt === prompt &&
      rule.then === "resume" &&
      rule.target === target &&
      rule.revision === revision &&
      rule.next !== null &&
      row.operation === operation &&
      !!row.run &&
      !!current(String(row.run)) &&
      active(rule) &&
      (!rule.when?.crew || crew.check(rule) === "ready");

    if (!valid) {
      return false;
    }

    sql.exec(
      "UPDATE automation_runs SET data=json_set(data,'$.admitted',json('true')) WHERE id=?",
      String(row.run),
    );

    return true;
  };

  const claim = (rule: Automation, now: number) => {
    const row = state(rule.id);

    if (!row || row.revision !== rule.revision) {
      save({ ...rule, next: null, coverage: "Missing trigger state. Replace the automation." });

      return;
    }

    if (row.run && current(String(row.run))) {
      return;
    }

    if (
      rule.then !== "notify" &&
      sql
        .exec(
          "SELECT 1 FROM automation_runs WHERE target=? AND (deadline IS NOT NULL OR id IN (SELECT id FROM automation_stops)) LIMIT 1",
          rule.target,
        )
        .toArray().length
    ) {
      save({ ...rule, next: now + 15_000, coverage: "Waiting for another run" });

      return;
    }

    const id = crypto.randomUUID();

    const run: Run = {
      id,
      automation: rule.id,
      revision: rule.revision,
      choice: rule.choice,
      trigger: "scheduled",
      due: rule.next ?? now,
      started: now,
      finished: null,
      status: "running",
      detail: "Checking follow-up…",
      actual: null,
      brief: null,
      spend: null,
      prompt: rule.prompt,
      mode: rule.mode ?? "check",
    };

    const expires = now + 180_000;
    sql.exec(
      "INSERT INTO automation_runs(id,rule,target,deadline,started,data) VALUES(?,?,?,?,?,?)",
      id,
      rule.id,
      rule.target,
      expires,
      now,
      JSON.stringify(run),
    );
    sql.exec(
      "UPDATE follow_state SET run=?,operation=coalesce(operation,?) WHERE rule=?",
      id,
      id,
      rule.id,
    );
    save({ ...rule, next: expires });

    return id;
  };

  const execute = async (rule: Automation, run: Run, control: AbortController) => {
    const { when, feed } = rule;
    const id = rule.id;
    const operation = String(state(id)?.operation);
    const live = () => !!current(run.id) && state(id)?.run === run.id;
    const at = when?.at ? Date.parse(when.at) : undefined;

    const complete = (
      status: Run["status"],
      detail: string,
      options: {
        end?: boolean;
        retry?: number;
        checkpoint?: string;
        brief?: string;
        answer?: Finding;
      } = {},
    ) => {
      if (!live()) {
        return;
      }

      storage.transactionSync(() => {
        const row = state(id);
        const now = Date.now();
        const retries = options.retry && status === "failed" ? Number(row?.retry) + 1 : 0;
        const blocked = !!options.retry && status === "failed" && retries >= 3;

        if (!options.retry) {
          decisions.clear(id, operation);
          sql.exec(
            "UPDATE follow_events SET handled=? WHERE rule=? AND seq<=? AND handled IS NULL",
            now,
            id,
            Number(row?.through_seq ?? 0),
          );
          sql.exec("DELETE FROM follow_events WHERE rule=? AND handled<?", id, now - 7 * day);
          sql.exec("UPDATE follow_state SET through_seq=NULL,operation=NULL WHERE rule=?", id);

          if (options.checkpoint) {
            sql.exec("UPDATE automations SET checkpoint=? WHERE id=?", options.checkpoint, id);
          }
        }

        sql.exec("UPDATE follow_state SET run=NULL,retry=? WHERE rule=?", retries, id);

        const pending = sql
          .exec("SELECT 1 FROM follow_events WHERE rule=? AND handled IS NULL LIMIT 1", id)
          .toArray().length;

        const interval = (when?.intervalMinutes ?? 15) * minute;

        const next =
          options.end || blocked
            ? null
            : options.retry
              ? Math.min(
                  now + options.retry,
                  when?.event?.delivery === "webhook" && Number(row?.refresh) > now
                    ? Number(row?.refresh)
                    : Infinity,
                )
              : pending
                ? now
                : Math.min(
                    at ?? Infinity,
                    now + interval,
                    when?.event ? Number(row?.refresh ?? Infinity) : Infinity,
                  );

        const coverage = blocked
          ? "Paused after repeated failures. Check source access."
          : options.retry || options.end
            ? detail
            : row?.gap
              ? when?.require === "each" || when?.require === "absence"
                ? "Delivery gap · verified against source history"
                : "Delivery gap · checking current state only"
              : when?.event
                ? "Events · " + when.event.delivery
                : feed
                  ? "Snapshot every " + interval / minute + " min"
                  : "Waiting";

        if (options.end || blocked) {
          stop(rule, false, blocked);
        }

        save({
          ...rule,
          next,
          ended: !!options.end,
          coverage,
          failures: status === "failed" ? retries : 0,
        });

        if (blocked) {
          host.post(rule.target, "follow-error:" + run.id, {
            title: "Follow-up needs attention",
            body:
              rule.name +
              " · Paused after three failures. Check source access and resume to retry.",
            tone: "risk",
          });
        }

        finish(run, status, detail, options.answer, options.brief ?? null);
        sql.exec(
          "DELETE FROM automation_runs WHERE rule=? AND deadline IS NULL AND seq NOT IN (SELECT seq FROM automation_runs WHERE rule=? ORDER BY seq DESC LIMIT 100)",
          id,
          id,
        );
      });
    };

    const fail = () =>
      complete("failed", "Could not verify the current source or delivery. Retrying.", {
        retry: minute,
      });

    const postItems = (
      changes: ReadonlyArray<{ key: string; title: string }>,
      checkpoint: string,
      initial: boolean,
    ) =>
      storage.transactionSync(() => {
        for (const item of changes) {
          const detail = (item.title + "\n\n" + rule.prompt).slice(0, 4000);

          host.feed.post(rule, run, {
            kind: "reminder",
            id: "reminder:item:" + id + ":" + item.key,
            fingerprint: item.key,
            title: rule.name,
            detail,
            blocks: fallbackBlocks("reminder", detail),
            session: rule.target,
            cta: "Mark done",
          });
        }

        return complete(
          changes.length ? "posted" : "quiet",
          changes.length
            ? changes.length + " new or changed items."
            : initial
              ? "Established collection baseline."
              : "No changed items.",
          { checkpoint },
        );
      });

    try {
      if (!when || !active(rule)) {
        return fail();
      }

      if (when.call) {
        if (!validAsk(rule)) {
          return complete("quiet", "Question answered or replaced.", { end: true });
        }

        if (at && at > Date.now()) {
          save({ ...rule, next: at });
          sql.exec("UPDATE follow_state SET run=NULL,operation=NULL WHERE rule=?", id);
          finish(run, "quiet", "Question still open.");

          return;
        }

        const brief = deskItemId(rule.target, when.call);
        host.resurface?.(brief);

        return complete("posted", "Question brought back to Desk.", { end: true, brief });
      }

      const frozen = decisions.get(id);

      if (frozen) {
        if (
          frozen.operation !== operation ||
          frozen.target !== rule.target ||
          frozen.outcome !== rule.then ||
          frozen.revision > rule.revision ||
          frozen.through !== Number(state(id)?.through_seq)
        ) {
          return fail();
        }

        if (frozen.outcome === "draft") {
          host.post(rule.target, "follow-error:" + operation, {
            title: "Draft interrupted",
            body: rule.name + " · Check usage before replacing this rule.",
            tone: "risk",
          });

          return complete("unknown", "Draft result unavailable. No automatic retry.", {
            end: true,
          });
        }

        const result = await host.lookup?.(rule, operation);

        if (!live() || !active(rule)) {
          return fail();
        }

        if (result === "accepted") {
          return complete("completed", "Recovered the chat's prior admission.", {
            end: !!(at || when.crew),
            ...(frozen.checkpoint !== null && { checkpoint: frozen.checkpoint }),
          });
        }

        if (result === "invalid") {
          return complete("unknown", "Could not confirm the original chat admission.", {
            end: true,
          });
        }

        if (result !== "absent") {
          return fail();
        }

        storage.transactionSync(() => {
          decisions.clear(id, operation);
          sql.exec("DELETE FROM automation_calls WHERE id=?", id + ":" + operation);
        });
      }

      if (
        rule.then !== "notify" &&
        sql.exec("SELECT 1 FROM automation_calls WHERE id=?", id + ":" + operation).toArray().length
      ) {
        host.post(rule.target, "follow-error:" + operation, {
          title: "Interrupted follow-up",
          body:
            rule.name +
            " · Prior attempt has no saved evidence. Check the chat and usage before replacing this rule.",
          tone: "risk",
        });

        return complete("unknown", "Missing prior decision. No automatic retry.", { end: true });
      }

      if (when.crew) {
        const result = crew.check(rule);

        if (result === "invalid") {
          return complete("cancelled", "Assignments changed.", { end: true });
        }

        if (result === "waiting") {
          return complete("quiet", "Waiting for crew.", { retry: 15 * minute });
        }
      }

      if (feed) {
        try {
          await maintain(rule);
        } catch {
          if (!live()) {
            return;
          }

          if (!when.intervalMinutes) {
            sql.exec(
              "UPDATE follow_state SET gap=1,refresh=? WHERE rule=?",
              Date.now() + minute,
              id,
            );

            return fail();
          }

          sql.exec(
            "UPDATE follow_state SET gap=1,refresh=? WHERE rule=?",
            Date.now() + Math.min(when.intervalMinutes, 5) * minute,
            id,
          );
        }
      }

      if (!live() || !active(rule)) {
        return fail();
      }

      sql.exec(
        "UPDATE follow_state SET through_seq=coalesce(through_seq,(SELECT coalesce(max(seq),0) FROM follow_events WHERE rule=?)) WHERE rule=?",
        id,
        id,
      );

      const baseline = sql
        .exec("SELECT checkpoint FROM automations WHERE id=?", id)
        .one().checkpoint;

      const pending = sql
        .exec(
          "SELECT 1 FROM follow_events WHERE rule=? AND handled IS NULL AND seq<=(SELECT through_seq FROM follow_state WHERE rule=?) LIMIT 1",
          id,
          id,
        )
        .toArray().length;

      const eventOnly = when.event && !when.intervalMinutes && !at;

      if (eventOnly && !pending && (baseline !== null || when.condition === "matches")) {
        return complete("quiet", "Waiting for a source event.");
      }

      if (feed && when.collection) {
        const result = await collectionChanges(
          feed,
          Predicate.isString(baseline) ? baseline : null,
          async (source) => {
            if (!live() || !active(rule)) {
              throw new Error("Watch changed.");
            }

            return host.feed.observe(id, source, () => live() && active(rule));
          },
        );

        if (!live() || !active(rule)) {
          return fail();
        }

        return postItems(result.changes, result.checkpoint, baseline === null);
      }

      const observed = feed
        ? await host.feed.observe(id, feed, () => live() && active(rule))
        : undefined;

      if (!live() || !active(rule)) {
        return fail();
      }

      const prior = Predicate.isString(baseline) ? baseline : null;

      const history =
        observed && (when.require === "each" || when.require === "absence")
          ? historyOf(rule, observed.original, prior, Date.now())
          : undefined;

      const checkpoint = observed
        ? { checkpoint: history?.checkpoint ?? observed.fingerprint }
        : {};

      if (observed) {
        const verdict = history?.verdict ?? conditionOf(rule, observed, prior, Date.now());

        if (history && (verdict === "unknown" || (verdict === "quiet" && at && at <= Date.now()))) {
          return complete(
            "failed",
            "Missing complete history for the requested interval. Retrying.",
            { retry: minute },
          );
        }

        if (history && when.require === "each" && verdict === "deliver") {
          const changes = await Promise.all(
            history.items.map(async (item) => ({
              key: await sha256(item.id),
              title: item.title,
            })),
          );

          if (!live() || !active(rule)) {
            return fail();
          }

          return postItems(changes, history.checkpoint, false);
        }

        if (verdict === "unknown" || (verdict === "baseline" && at && at <= Date.now())) {
          return fail();
        }

        if (verdict === "disarm") {
          return complete("quiet", "Condition no longer holds.", { end: true });
        }

        if (verdict !== "deliver") {
          return complete(
            "quiet",
            verdict === "baseline" ? "Established source baseline." : "No matching change.",
            checkpoint,
          );
        }
      }

      const end = !!(at || when.crew);

      if (rule.then === "resume" || rule.then === "draft") {
        if (rule.then === "draft" && !hooks.modelReady(rule)) {
          return fail();
        }

        const now = Date.now();
        sql.exec("DELETE FROM automation_calls WHERE at<=?", now - day);
        const charge = id + ":" + operation;

        if (
          Number(sql.exec("SELECT count(*) AS n FROM automation_calls").one().n) >= 100 ||
          Number(
            sql
              .exec("SELECT count(*) AS n FROM automation_calls WHERE substr(id,1,37)=?", id + ":")
              .one().n,
          ) >= 12
        ) {
          return complete("skipped", "Daily budget reached. Waiting for capacity.", {
            retry: 15 * minute,
          });
        }

        sql.exec("INSERT INTO automation_calls(id,at) VALUES(?,?)", charge, now);

        if (
          !decisions.freeze({
            rule: id,
            revision: rule.revision,
            operation,
            target: rule.target,
            through: Number(state(id)?.through_seq),
            checkpoint: checkpoint.checkpoint ?? null,
            outcome: rule.then,
          })
        ) {
          return fail();
        }

        await storage.sync();

        if (!live() || !active(rule)) {
          return fail();
        }

        if (rule.then === "resume") {
          if (!host.follow) {
            return fail();
          }

          const result = await host.follow(rule, operation);

          if (!live()) {
            return;
          }

          if (result === "busy") {
            decisions.clear(id, operation);

            sql.exec("DELETE FROM automation_calls WHERE id=?", charge);

            return complete("skipped", "Thread busy. Follow-up queued.", {
              retry: feed ? 2 * minute : 30_000,
            });
          }

          if (result === "invalid") {
            sql.exec("DELETE FROM automation_calls WHERE id=?", charge);

            return complete("cancelled", "Thread or authorization changed.", { end: true });
          }

          return complete("completed", "Follow-up accepted by the chat.", { end, ...checkpoint });
        }

        if (!feed || !observed || !hooks.modelReady(rule)) {
          return fail();
        }

        const answer = await host.evaluate(
          rule,
          JSON.stringify({ source: rule.target, original: observed.original }),
          control.signal,
        );

        if (!live() || !active(rule) || answer.status === "failed" || control.signal.aborted) {
          return fail();
        }

        return storage.transactionSync(() => {
          if (answer.status === "posted" && answer.title) {
            host.feed.post(rule, run, {
              kind: "watch",
              source: feed,
              original: observed.original,
              fingerprint: observed.fingerprint,
              title: answer.title,
              detail: answer.detail,
              blocks: answer.blocks,
              cta: answer.cta,
            });
          }

          return complete(answer.status, answer.detail, { end, ...checkpoint, answer });
        });
      }

      host.feed.post(rule, run, {
        kind: "reminder",
        fingerprint: observed?.fingerprint ?? run.id,
        title: rule.name,
        detail: rule.prompt,
        blocks: fallbackBlocks("reminder", rule.prompt),
        session: rule.target,
        cta: "Mark done",
      });

      return complete(
        "posted",
        at && Date.now() > at + minute ? "Delivered late." : "Reminder delivered.",
        { end, ...checkpoint },
      );
    } catch {
      fail();
    }
  };

  return {
    start,
    stop,
    signal,
    published,
    admitted,
    authorized,
    claim,
    execute,
    nextSource,
    refreshDue,
  };
};
