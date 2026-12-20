import { Option, Schema } from "effect";
import type { Automation } from "../protocol/automation.ts";
import { SessionId } from "../protocol/home.ts";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";

type Readiness = "ready" | "waiting" | "invalid";

const Creation = Schema.Struct({ key: Schema.String, body: Schema.String });

type Creation = typeof Creation.Type;

const Member = Schema.Struct({
  id: SessionId,
  creation: Schema.NullOr(Creation),
  rev: Schema.Number,
  terminal: Schema.Boolean,
  operation: Schema.optionalKey(Schema.String),
});

type Member = typeof Member.Type;

const membersOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Member)));
const validId = Schema.is(SessionId);

const publishedTerminal = (ui: Ui) => Ui.guards.settled(ui) || Ui.guards.pr_open(ui);

const available = (row: Row | undefined): row is Row =>
  row !== undefined && !Ui.guards.deleted(row.ui);

const sameCreation = (prior: Creation | null, now: Creation | undefined) =>
  prior === null ? now === undefined : prior.key === now?.key && prior.body === now.body;

export const openCrewTrigger = (sql: SqlStorage, row: (id: string) => Row | undefined) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS automation_crew (id TEXT PRIMARY KEY, target TEXT NOT NULL, members TEXT NOT NULL, invalid INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS crew_evidence (child TEXT PRIMARY KEY, parent TEXT, operation TEXT, accepted INTEGER)",
  );

  const frozen = (id: string) =>
    sql
      .exec<{ target: string; members: string; invalid: number }>(
        "SELECT target, members, invalid FROM automation_crew WHERE id = ?",
        id,
      )
      .toArray()[0];

  const registrations = (ids: ReadonlyArray<string>) =>
    new Map(
      sql
        .exec<{ id: string; key: string; body: string }>(
          "SELECT id, key, body FROM creates WHERE id IN (SELECT value FROM json_each(?))",
          JSON.stringify(ids),
        )
        .toArray()
        .map(({ id, key, body }) => [id, { key, body }] as const),
    );

  const evidence = (child: string) =>
    sql
      .exec<{
        parent: string | null;
        operation: string | null;
        accepted: number | null;
      }>("SELECT parent, operation, accepted FROM crew_evidence WHERE child = ?", child)
      .toArray()[0];

  const child = (target: string, id: string) => {
    const current = row(id);

    return id !== target && available(current) && current.id === id && current.parent === target
      ? current
      : undefined;
  };

  const invalidate = (id: string) => {
    sql.exec("UPDATE automation_crew SET invalid = 1 WHERE id = ?", id);

    return "invalid" as const;
  };

  const evaluate: (rule: Automation, write: boolean) => Readiness = (rule, write) => {
    const ids = rule.when?.crew;

    if (ids === undefined) {
      return "ready";
    }

    const saved = frozen(rule.id);

    if (saved === undefined || saved.target !== rule.target || saved.invalid !== 0) {
      return "invalid";
    }

    const prior = Option.getOrUndefined(membersOf(saved.members));
    const selected = new Set(ids);

    if (
      prior === undefined ||
      prior.length !== ids.length ||
      selected.size !== ids.length ||
      !prior.every(({ id }) => selected.has(id))
    ) {
      return "invalid";
    }

    if (!available(row(rule.target))) {
      return write ? invalidate(rule.id) : "invalid";
    }

    const reports = rule.when?.reports === true;
    const keys = registrations(ids);
    const next: Array<Member> = [];
    let changed = false;
    let ready = true;

    for (const member of prior) {
      const current = child(rule.target, member.id);
      const creation = keys.get(member.id);

      if (
        current === undefined ||
        !sameCreation(member.creation, creation) ||
        current.rev < member.rev
      ) {
        return write ? invalidate(rule.id) : "invalid";
      }

      if (reports) {
        const operation = member.operation ?? member.creation?.key;
        const found = evidence(member.id);

        if (
          !operation?.trim() ||
          !creation ||
          (found && (found.parent !== rule.target || found.operation !== operation))
        ) {
          return write ? invalidate(rule.id) : "invalid";
        }

        changed ||= current.rev !== member.rev;
        ready &&= Number(found?.accepted) > 0;
        next.push({ ...member, rev: current.rev });
        continue;
      }

      const ended = publishedTerminal(current.ui);

      if (member.terminal && !ended) {
        return write ? invalidate(rule.id) : "invalid";
      }

      changed ||= ended !== member.terminal || current.rev !== member.rev;
      ready &&= ended;
      next.push({ ...member, rev: current.rev, terminal: ended });
    }

    if (write && changed) {
      sql.exec(
        "UPDATE automation_crew SET members = ? WHERE id = ?",
        JSON.stringify(next),
        rule.id,
      );
    }

    return ready ? "ready" : "waiting";
  };

  const check = (rule: Automation) => evaluate(rule, true);

  const membersFor = (rule: Automation, ids: ReadonlyArray<string>) => {
    const keys = registrations(ids);
    const members: Array<Member> = [];

    for (const id of ids) {
      const current = child(rule.target, id);
      const creation = keys.get(id);
      const assignment = rule.when?.reports ? evidence(id) : undefined;
      const operation = assignment?.operation ?? creation?.key;

      if (
        current === undefined ||
        (rule.when?.reports === true &&
          (!creation ||
            !creation.key.trim() ||
            !operation?.trim() ||
            (assignment && assignment.parent !== rule.target)))
      ) {
        return undefined;
      }

      members.push({
        id,
        creation: creation ?? null,
        rev: current.rev,
        terminal: publishedTerminal(current.ui),
        ...(rule.when?.reports && operation && { operation }),
      });
    }

    return members;
  };

  return {
    capture: (rule: Automation, preview = false) => {
      const ids = rule.when?.crew;

      if (ids === undefined) {
        return true;
      }

      if (
        ids.length === 0 ||
        ids.length > 32 ||
        new Set(ids).size !== ids.length ||
        !ids.every(validId) ||
        !available(row(rule.target))
      ) {
        return false;
      }

      if (frozen(rule.id) !== undefined) {
        return evaluate(rule, !preview) !== "invalid";
      }

      const members = membersFor(rule, ids);

      if (members === undefined) {
        return false;
      }

      if (preview) {
        return true;
      }

      sql.exec(
        "INSERT INTO automation_crew (id, target, members) VALUES (?, ?, ?)",
        rule.id,
        rule.target,
        JSON.stringify(members),
      );

      return true;
    },
    check,
    drop: (id: string) => {
      sql.exec("DELETE FROM automation_crew WHERE id = ?", id);
    },
  };
};
